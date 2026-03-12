import {
  createDynamoClient,
  loadEnvironmentConfig,
  createLogger,
  RateLimitService,
  AgentRunService,
  TaskGraphService,
  ProjectService,
  createGitHubClient,
  enqueue,
} from '@auto-graph/core';
import type { AgentRunItem } from '@auto-graph/core';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

interface RecoveryInput {
  backoffUntil: string;
}

/**
 * Invoked by the rate-limit-waiter Step Functions state machine after the
 * backoff Wait state expires.
 *
 * 1. If the backoff window was extended while we slept, start a new SFN
 *    execution with the updated timestamp and return.
 * 2. Otherwise, find all RATE_LIMITED agent runs, re-enqueue the appropriate
 *    work items, mark the runs as FAILED, and reset the circuit breaker.
 */
export const handler = async (_event: RecoveryInput): Promise<{ status: string }> => {
  const config = loadEnvironmentConfig();
  const logger = createLogger('rate-limit-recovery');

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const rateLimitService = new RateLimitService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const backoff = await rateLimitService.getBackoff();

  // -------------------------------------------------------------------------
  // If backoff was extended while we were waiting, re-schedule
  // -------------------------------------------------------------------------
  if (backoff && new Date(backoff.backoffUntil) > new Date()) {
    const waiterArn = process.env['RATE_LIMIT_WAITER_ARN'];
    if (waiterArn) {
      const sfnClient = new SFNClient({ region: config.AWS_REGION });
      await sfnClient.send(
        new StartExecutionCommand({
          stateMachineArn: waiterArn,
          name: `rate-limit-${Date.now()}`,
          input: JSON.stringify({ backoffUntil: backoff.backoffUntil }),
        }),
      );
      logger.info('Backoff extended — started new waiter SFN execution', {
        backoffUntil: backoff.backoffUntil,
      });
    }
    return { status: 'RESCHEDULED' };
  }

  // -------------------------------------------------------------------------
  // Backoff expired — re-enqueue all rate-limited work
  // -------------------------------------------------------------------------
  const agentRunsTable = `${config.DYNAMODB_TABLE_PREFIX}-agent-runs`;
  const rateLimitedRuns = await rateLimitService.listRateLimitedRuns(agentRunsTable);

  logger.info('Recovery: found rate-limited runs', { count: rateLimitedRuns.length });

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);

  let recoveredCount = 0;
  let failedCount = 0;

  for (const run of rateLimitedRuns) {
    try {
      await reEnqueueWork(run, config, taskGraphService, projectService, github, logger);

      // Mark as FAILED so it won't be picked up again
      await agentRunService.updateStatus(run.runId, 'FAILED', {
        errorMessage: 'Rate limit recovered — work re-enqueued',
      });
      recoveredCount++;
    } catch (err) {
      failedCount++;
      logger.error('Failed to re-enqueue work for rate-limited run', {
        runId: run.runId,
        projectId: run.projectId,
        workerType: run.workerType,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Only reset the breaker if every run was successfully re-enqueued.
  // Otherwise leave it active so the next waiter cycle picks up the
  // orphaned RATE_LIMITED runs.
  if (failedCount === 0) {
    await rateLimitService.resetBackoff();
  } else {
    logger.warn('Partial recovery — breaker NOT reset', { recoveredCount, failedCount });

    // Re-schedule the waiter so the remaining runs get another attempt
    const waiterArn = process.env['RATE_LIMIT_WAITER_ARN'];
    const backoff = await rateLimitService.getBackoff();
    if (waiterArn && backoff) {
      const sfnClient = new SFNClient({ region: config.AWS_REGION });
      await sfnClient.send(
        new StartExecutionCommand({
          stateMachineArn: waiterArn,
          name: `rate-limit-retry-${Date.now()}`,
          input: JSON.stringify({ backoffUntil: backoff.backoffUntil }),
        }),
      );
    }
  }

  // Notify recovery
  const alertsTopicArn = process.env['ALERTS_TOPIC_ARN'];
  if (alertsTopicArn && rateLimitedRuns.length > 0) {
    const snsClient = new SNSClient({ region: config.AWS_REGION });
    await snsClient.send(
      new PublishCommand({
        TopicArn: alertsTopicArn,
        Subject: failedCount > 0
          ? 'auto-graph: Rate limit recovery PARTIAL — some runs failed'
          : 'auto-graph: Rate limit circuit breaker recovered',
        Message: [
          failedCount > 0
            ? `Recovery partially failed: ${recoveredCount} re-enqueued, ${failedCount} failed. Breaker remains active.`
            : 'The rate limit backoff has expired. The pipeline is resuming.',
          '',
          `Re-enqueued ${recoveredCount} of ${rateLimitedRuns.length} blocked task(s).`,
          '',
          'Worker types affected:',
          ...rateLimitedRuns.map((r) => `  - ${r.workerType} (project: ${r.projectId})`),
        ].join('\n'),
      }),
    );
  }

  logger.info('Recovery complete', { recoveredCount, failedCount });
  return { status: failedCount > 0 ? 'PARTIAL' : 'RECOVERED' };
};

// ---------------------------------------------------------------------------
// Re-enqueue logic per worker type
// ---------------------------------------------------------------------------

async function reEnqueueWork(
  run: AgentRunItem,
  config: ReturnType<typeof loadEnvironmentConfig>,
  taskGraphService: TaskGraphService,
  projectService: ProjectService,
  github: ReturnType<typeof createGitHubClient>,
  logger: ReturnType<typeof createLogger>,
): Promise<void> {
  const { projectId, workerType, nodeId } = run;

  switch (workerType) {
    case 'outliner': {
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'GENERATE_OUTLINE',
        projectId,
      });
      break;
    }

    case 'planner': {
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'PLAN_CHAPTERS',
        projectId,
      });
      break;
    }

    case 'writer': {
      if (!nodeId) throw new Error(`Writer run ${run.runId} missing nodeId`);
      const node = await getNode(taskGraphService, projectId, nodeId);
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'TRIGGER_CHAPTER',
        projectId,
        nodeId,
        chapterNumber: node.chapterNumber,
      });
      break;
    }

    case 'editor': {
      if (!nodeId) throw new Error(`Editor run ${run.runId} missing nodeId`);
      const node = await getNode(taskGraphService, projectId, nodeId);
      const prNumber = await lookupPrNumber(projectService, github, config, projectId, node.chapterNumber);
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'REVIEW_CHAPTER',
        projectId,
        nodeId,
        prNumber,
      });
      break;
    }

    case 'reviser': {
      if (!nodeId) throw new Error(`Reviser run ${run.runId} missing nodeId`);
      const node = await getNode(taskGraphService, projectId, nodeId);
      const prNumber = await lookupPrNumber(projectService, github, config, projectId, node.chapterNumber);
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'REVISE_CHAPTER',
        projectId,
        nodeId,
        prNumber,
        reviewComments: 'Retrying after rate limit pause. Please review the PR review comments for revision guidance.',
        revisionRound: node.revisionRound,
      });
      break;
    }

    case 'continuity-checker': {
      if (!nodeId) throw new Error(`Continuity-checker run ${run.runId} missing nodeId`);
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'CONTINUITY_CHECK',
        projectId,
        nodeId,
      });
      break;
    }

    case 'auditor': {
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'CONTINUITY_AUDIT',
        projectId,
      });
      break;
    }

    default:
      throw new Error(`Unknown worker type for re-enqueue: ${workerType} (run ${run.runId})`);
  }

  logger.info('Re-enqueued work for rate-limited run', {
    runId: run.runId,
    projectId,
    workerType,
    nodeId,
  });
}

async function getNode(
  taskGraphService: TaskGraphService,
  projectId: string,
  nodeId: string,
) {
  const graph = await taskGraphService.getLatest(projectId);
  if (!graph) throw new Error(`Task graph not found for project: ${projectId}`);
  const node = graph.nodes.find((n) => n.nodeId === nodeId);
  if (!node) throw new Error(`Node not found: ${nodeId}`);
  return node;
}

async function lookupPrNumber(
  projectService: ProjectService,
  github: ReturnType<typeof createGitHubClient>,
  config: ReturnType<typeof loadEnvironmentConfig>,
  projectId: string,
  chapterNumber: number,
): Promise<number> {
  const project = await projectService.get(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);

  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };
  const paddedChapter = String(chapterNumber).padStart(2, '0');
  const branchName = `chapter-${paddedChapter}`;

  const prs = await github.listPullRequests(repo, branchName);
  if (prs.length === 0) throw new Error(`No open PR found for branch: ${branchName}`);
  return prs[0]!.number;
}
