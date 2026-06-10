import { ulid } from 'ulid';
import {
  createDynamoClient,
  createLogger,
  loadEnvironmentConfig,
  ProjectService,
  TaskGraphService,
  AgentRunService,
  RepoLockService,
  RateLimitService,
  TaskOutputService,
  RATE_LIMIT_EXIT_CODE,
  createGitHubClient,
  enqueue,
  validateWordCount,
} from '@auto-graph/core';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import type { TaskNode, TaskGraphEdge, RepoRef, GitHubClient, Logger, WorkItem } from '@auto-graph/core';
import type { SQSEvent, SQSBatchResponse } from 'aws-lambda';
import { withSQSHandler, getECSTaskStatus } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

// Wrap enqueue with a deterministic dedup ID keyed on the source agent run.
// Reconcile may be invoked multiple times for the same runId (Step Functions
// polling, the scheduled safety-net enqueuer, or SQS retries after a crashed
// handler), and every invocation reaches the same branch. Without dedup,
// each one enqueues another downstream message and we launch duplicate ECS
// tasks. The type+runId key collapses bursts within SQS FIFO's 5-min window.
async function enqueueReaction<T extends WorkItem>(
  queueUrl: string,
  item: T,
  sourceRunId: string,
): Promise<void> {
  await enqueue(queueUrl, item, {
    deduplicationId: `${item.type}-${sourceRunId}`,
  });
}

// ---------------------------------------------------------------------------
// Parser for notes/task-graph.json produced by the planner ECS task
// ---------------------------------------------------------------------------

interface TaskGraphChapterNode {
  chapterId: string;
  chapterNumber: number;
  title: string;
  dependencies: string[]; // chapterId references
}

interface TaskGraphJson {
  nodes: TaskGraphChapterNode[];
}

function parseTaskGraphJson(content: string): { nodes: TaskNode[]; edges: TaskGraphEdge[] } {
  const raw = JSON.parse(content) as TaskGraphJson;

  if (!Array.isArray(raw.nodes)) {
    throw new Error('task-graph.json must have a "nodes" array');
  }

  // Map chapterId → generated nodeId
  const chapterIdToNodeId = new Map<string, string>();
  // Map chapterId → chapterNumber for building edges
  const chapterIdToNumber = new Map<string, number>();

  for (const chapter of raw.nodes) {
    chapterIdToNodeId.set(chapter.chapterId, ulid());
    chapterIdToNumber.set(chapter.chapterId, chapter.chapterNumber);
  }

  const nodes: TaskNode[] = raw.nodes.map((chapter) => ({
    nodeId: chapterIdToNodeId.get(chapter.chapterId)!,
    chapterNumber: chapter.chapterNumber,
    title: chapter.title,
    status: 'PENDING' as const,
    dependencies: (chapter.dependencies ?? []).map((depId) => {
      const depNodeId = chapterIdToNodeId.get(depId);
      if (depNodeId === undefined) {
        throw new Error(`Chapter ${chapter.chapterId} depends on unknown chapter ${depId}`);
      }
      return depNodeId;
    }),
    revisionRound: 0,
  }));

  const edges: TaskGraphEdge[] = [];
  for (const chapter of raw.nodes) {
    const toNodeId = chapterIdToNodeId.get(chapter.chapterId)!;
    for (const depId of chapter.dependencies ?? []) {
      const fromNodeId = chapterIdToNodeId.get(depId)!;
      edges.push({ from: fromNodeId, to: toNodeId });
    }
  }

  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// Re-enqueue helper for transient failure retries
// ---------------------------------------------------------------------------

async function reEnqueueForRetry(
  queueUrlPrefix: string,
  workerType: string,
  projectId: string,
  nodeId: string,
  node: TaskNode,
  github: GitHubClient,
  repo: RepoRef,
  logger: Logger,
  sourceRunId: string,
): Promise<boolean> {
  const paddedChapter = String(node.chapterNumber).padStart(2, '0');
  const branchName = `chapter-${paddedChapter}`;

  switch (workerType) {
    case 'writer': {
      await enqueueReaction(
        queueUrlPrefix,
        { type: 'TRIGGER_CHAPTER', projectId, nodeId, chapterNumber: node.chapterNumber },
        sourceRunId,
      );
      return true;
    }
    case 'editor': {
      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) {
        logger.warn('Cannot retry editor — no open PR found', { projectId, nodeId, branchName });
        return false;
      }
      await enqueueReaction(
        queueUrlPrefix,
        { type: 'REVIEW_CHAPTER', projectId, nodeId, prNumber: prs[0]!.number },
        sourceRunId,
      );
      return true;
    }
    case 'reviser': {
      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) {
        logger.warn('Cannot retry reviser — no open PR found', { projectId, nodeId, branchName });
        return false;
      }
      await enqueueReaction(
        queueUrlPrefix,
        {
          type: 'REVISE_CHAPTER',
          projectId,
          nodeId,
          prNumber: prs[0]!.number,
          reviewComments: 'Retrying after transient failure.',
          revisionRound: node.revisionRound,
        },
        sourceRunId,
      );
      return true;
    }
    case 'continuity-checker': {
      await enqueueReaction(
        queueUrlPrefix,
        { type: 'CONTINUITY_CHECK', projectId, nodeId },
        sourceRunId,
      );
      return true;
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Verdict extraction from PR comments (issue comments) — fallback when
// GitHub blocks formal self-approval and the editor posts via gh pr comment
// instead of gh pr review.
// ---------------------------------------------------------------------------

function extractVerdictFromComments(
  comments: Array<{ body: string }>,
): 'APPROVED' | 'CHANGES_REQUESTED' | undefined {
  // Check most recent comments first
  for (let i = comments.length - 1; i >= 0; i--) {
    const body = comments[i]!.body;
    if (body.includes('VERDICT: APPROVE')) return 'APPROVED';
    if (body.includes('VERDICT: REQUEST_CHANGES')) return 'CHANGES_REQUESTED';
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Step Functions direct invocation — runs the full reconcile in-process when
// the ECS task has stopped. Previously this enqueued a RECONCILE for the SQS
// dispatcher to pick up, but that hop intermittently triggered an SQS+Lambda
// ESM stuck state where ApproximateNumberOfMessagesNotVisible pinned at 1
// and the dispatcher stopped being invoked entirely (CloudWatch confirmed
// zero invocations, no errors, no throttles). Each stall required a manual
// purge to recover. Calling reconcile in-process eliminates the hop. The
// 5-minute heartbeat enqueuer remains the safety net for any reconcile that
// fails synchronously.
// ---------------------------------------------------------------------------

interface StepFunctionsInput {
  runId: string;
  taskArn: string;
  projectId: string;
}

export async function handleStepFunctions(
  event: StepFunctionsInput,
): Promise<{ status: string }> {
  const config = loadEnvironmentConfig();
  const taskStatus = await getECSTaskStatus(
    event.taskArn,
    config.ECS_CLUSTER_ARN,
    config,
  );

  if (taskStatus.status !== 'STOPPED') {
    return { status: 'RUNNING' };
  }

  const logger = createLogger('sfn-reconcile').withCorrelationId(event.runId);
  await runReconcile(event.projectId, event.runId, {
    logger,
    correlationId: event.runId,
    config,
  });

  return { status: taskStatus.exitCode === 0 ? 'SUCCEEDED' : 'FAILED' };
}

// ---------------------------------------------------------------------------
// SQS handler — delegates to the shared runReconcile so heartbeat-enqueued
// RECONCILEs and the SFN in-process path execute identical logic.
// ---------------------------------------------------------------------------

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  if (workItem.type !== 'RECONCILE') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }
  await runReconcile(workItem.projectId, workItem.runId, context);
}

async function runReconcile(
  projectId: string,
  runId: string,
  context: HandlerContext,
): Promise<void> {
  const { logger, config } = context;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const repoLockService = new RepoLockService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const agentRun = await agentRunService.get(runId);
  if (!agentRun) {
    throw new Error(`Agent run not found: ${runId}`);
  }

  const taskStatus = await getECSTaskStatus(agentRun.taskArn, config.ECS_CLUSTER_ARN, config);

  // Task is still running — the Step Functions state machine handles polling
  // with a proper 30-second wait. The reconcile-enqueuer (every 5 min) acts
  // as a safety net. We do NOT re-enqueue here because FIFO queues ignore
  // per-message DelaySeconds, which would create a hot polling loop.
  if (taskStatus.status !== 'STOPPED') {
    logger.info('Task still running, awaiting Step Functions poll', {
      projectId,
      runId,
      status: taskStatus.status,
    });
    return;
  }

  const now = new Date().toISOString();
  const exitCode = taskStatus.exitCode ?? -1;

  // ---------------------------------------------------------------------------
  // Rate-limit path — circuit breaker
  // ---------------------------------------------------------------------------
  if (exitCode === RATE_LIMIT_EXIT_CODE) {
    const rateLimitService = new RateLimitService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

    // Mark the agent run so the recovery Lambda can find it later
    await agentRunService.updateStatus(runId, 'RATE_LIMITED', {
      completedAt: now,
      exitCode,
      errorMessage: 'Rate/usage limit detected',
    });

    // Release repo lock so other (non-rate-limited) operations aren't blocked
    const project = await projectService.get(projectId);
    if (project) {
      await repoLockService.release(project.repoName);
    }

    // Node status intentionally left as-is (WRITING/REVIEWING/REVISING) so
    // trigger-next-chapter won't try to restart it and the recovery Lambda
    // knows which nodes to re-enqueue.

    // The worker saves the CLI-reported reset time ("resets 12:40pm (UTC)")
    // as a task output; when present, the breaker waits until then instead
    // of backing off exponentially.
    let resetHint: string | undefined;
    try {
      const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
      const outputs = await taskOutputService.getByRun(runId);
      resetHint = outputs.find((o) => o.outputType === 'rate-limit-reset')?.content;
    } catch (err) {
      logger.warn('Failed to read rate-limit reset hint, using exponential backoff', {
        runId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const trip = await rateLimitService.tripBreaker(now, resetHint);
    if (resetHint) {
      logger.info('Rate-limit backoff sized from CLI-reported reset time', {
        resetHint,
        backoffUntil: trip.backoffUntil,
      });
    }

    if (trip.exhausted) {
      // Max retries exceeded — fall through to normal failure path below
      logger.error('Rate limit circuit breaker exhausted after max retries', {
        projectId, runId, consecutiveFailures: trip.consecutiveFailures,
      });

      const alertsTopicArn = process.env['ALERTS_TOPIC_ARN'];
      if (alertsTopicArn) {
        const snsClient = new SNSClient({ region: config.AWS_REGION });
        await snsClient.send(
          new PublishCommand({
            TopicArn: alertsTopicArn,
            Subject: 'CRITICAL: auto-graph rate limit circuit breaker EXHAUSTED',
            Message: [
              'The rate limit circuit breaker has been exhausted after maximum retries.',
              'The pipeline is now failing tasks permanently.',
              '',
              `Worker type: ${agentRun.workerType}`,
              `Project: ${projectId}`,
              `Run: ${runId}`,
              `Consecutive failures: ${trip.consecutiveFailures}`,
              '',
              'Manual intervention required.',
            ].join('\n'),
          }),
        );
      }

      // Re-mark as FAILED so normal failure handling proceeds
      await agentRunService.updateStatus(runId, 'FAILED', {
        completedAt: now,
        exitCode,
        errorMessage: `Rate limit exhausted after ${trip.consecutiveFailures} consecutive failures`,
      });
      // Fall through to the normal failure path below
    } else {
      logger.info('Rate limit circuit breaker tripped', {
        projectId,
        runId,
        workerType: agentRun.workerType,
        consecutiveFailures: trip.consecutiveFailures,
        backoffUntil: trip.backoffUntil,
        isFirstTrip: trip.isFirstTrip,
      });

      // Start the waiter SFN and publish SNS alert on the first trip
      if (trip.isFirstTrip) {
        const waiterArn = process.env['RATE_LIMIT_WAITER_ARN'];
        if (waiterArn) {
          const sfnClient = new SFNClient({ region: config.AWS_REGION });
          await sfnClient.send(
            new StartExecutionCommand({
              stateMachineArn: waiterArn,
              name: `rate-limit-${Date.now()}`,
              input: JSON.stringify({ backoffUntil: trip.backoffUntil }),
            }),
          );
          logger.info('Started rate-limit-waiter SFN execution', {
            backoffUntil: trip.backoffUntil,
          });
        }

        const alertsTopicArn = process.env['ALERTS_TOPIC_ARN'];
        if (alertsTopicArn) {
          const snsClient = new SNSClient({ region: config.AWS_REGION });
          await snsClient.send(
            new PublishCommand({
              TopicArn: alertsTopicArn,
              Subject: 'auto-graph: Rate limit circuit breaker tripped',
              Message: [
                'The Claude Code rate/usage limit has been hit.',
                '',
                `Worker type: ${agentRun.workerType}`,
                `Project: ${projectId}`,
                `Run: ${runId}`,
                `Backoff until: ${trip.backoffUntil}`,
                `Consecutive failures: ${trip.consecutiveFailures}`,
                '',
                'The pipeline is paused. It will automatically retry when the backoff expires.',
              ].join('\n'),
            }),
          );
        }
      }

      return; // Do NOT fall through to normal failure path
    }
  }

  // ---------------------------------------------------------------------------
  // Failure path — with automatic retry for transient errors
  // ---------------------------------------------------------------------------
  const MAX_TRANSIENT_RETRIES = 3;

  if (exitCode !== 0) {
    const errorMessage = `ECS task exited with code ${exitCode}`;

    await agentRunService.updateStatus(runId, 'FAILED', {
      completedAt: now,
      exitCode,
      errorMessage,
    });

    const project = await projectService.get(projectId);
    if (project) {
      await repoLockService.release(project.repoName);
      const github = createGitHubClient(config.GITHUB_TOKEN, logger);
      const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

      // Auditor failure should not block the pipeline — create a GitHub issue
      // for visibility, then skip to FINAL_REVIEW (bypassing the fixer, since
      // there is no audit report for it to read).
      if (agentRun.workerType === 'auditor') {
        await github.createIssue(
          repo,
          `Continuity audit failed (run ${runId})`,
          [
            `The full-book continuity audit ECS task failed with exit code \`${exitCode}\`.`,
            '',
            '**Details:**',
            `- **Project:** \`${projectId}\``,
            `- **Run ID:** \`${runId}\``,
            `- **Exit code:** \`${exitCode}\``,
            '',
            'The pipeline has continued to final review. Check CloudWatch logs for the ECS task to diagnose the failure.',
            '',
            '_This issue was created automatically by auto-graph._',
          ].join('\n'),
          [`project:${projectId}`, 'audit-failure'],
        );
        logger.info('Created GitHub issue for auditor failure', { projectId, runId });

        await enqueueReaction(
          config.SQS_QUEUE_URL,
          { type: 'FINAL_REVIEW', projectId },
          runId,
        );
        logger.info('Enqueued FINAL_REVIEW despite auditor failure (feed-forward)', {
          projectId, runId,
        });
      } else if (agentRun.workerType === 'fixer') {
        // Fixer failure should not block the pipeline — create a GitHub issue
        // for visibility, then proceed to FINAL_REVIEW. Any auto-fixes the
        // fixer applied before failing are already on main; unfixed issues
        // surface to the human reviewer via the audit report.
        await github.createIssue(
          repo,
          `Continuity fixer failed (run ${runId})`,
          [
            `The continuity fixer ECS task failed with exit code \`${exitCode}\`.`,
            '',
            '**Details:**',
            `- **Project:** \`${projectId}\``,
            `- **Run ID:** \`${runId}\``,
            `- **Exit code:** \`${exitCode}\``,
            '',
            'The pipeline has continued to final review. Continuity issues flagged by the auditor may remain unfixed — see `notes/continuity-audit-report.md` and check CloudWatch logs for the ECS task.',
            '',
            '_This issue was created automatically by auto-graph._',
          ].join('\n'),
          [`project:${projectId}`, 'fixer-failure'],
        );
        logger.info('Created GitHub issue for fixer failure', { projectId, runId });

        await enqueueReaction(
          config.SQS_QUEUE_URL,
          { type: 'FINAL_REVIEW', projectId },
          runId,
        );
        logger.info('Enqueued FINAL_REVIEW despite fixer failure (feed-forward)', {
          projectId, runId,
        });
      } else if (agentRun.nodeId !== undefined) {
        const taskGraph = await taskGraphService.getLatest(projectId);
        if (taskGraph) {
          const node = taskGraph.nodes.find((n) => n.nodeId === agentRun.nodeId);

          // Feed-forward workers (continuity-checker) operate on already-MERGED
          // nodes. Their failure should not regress the node status — the chapter
          // content is already in main. Instead, skip ahead and trigger the next
          // chapter so the pipeline isn't blocked.
          if (node?.status === 'MERGED') {
            logger.info('Feed-forward worker failed on MERGED node, skipping node status update', {
              projectId, runId, nodeId: agentRun.nodeId, workerType: agentRun.workerType,
            });

            if (agentRun.workerType === 'continuity-checker') {
              await enqueueReaction(
                config.SQS_QUEUE_URL,
                { type: 'TRIGGER_NEXT_CHAPTER', projectId },
                runId,
              );
              logger.info('Enqueued TRIGGER_NEXT_CHAPTER despite CC failure (feed-forward)', {
                projectId, runId,
              });
            }
          } else {
            // Check if we can retry this transient failure instead of giving up
            const previousRuns = await agentRunService.listByNodeId(projectId, agentRun.nodeId);
            const failedAttempts = previousRuns.filter(
              (r) => r.workerType === agentRun.workerType && r.status === 'FAILED',
            ).length; // includes the run we just marked FAILED

            if (failedAttempts <= MAX_TRANSIENT_RETRIES && node) {
              // Re-enqueue the work item for retry — do NOT mark node as FAILED
              const retried = await reEnqueueForRetry(
                config.SQS_QUEUE_URL,
                agentRun.workerType,
                projectId,
                agentRun.nodeId,
                node,
                github,
                repo,
                logger,
                runId,
              );

              if (retried) {
                if (node.issueNumber !== undefined) {
                  const commentBody = [
                    `## Task Failed — Retrying`,
                    '',
                    `The \`${agentRun.workerType}\` agent run \`${runId}\` failed (exit code ${exitCode}).`,
                    `Attempt ${failedAttempts} of ${MAX_TRANSIENT_RETRIES} — automatically retrying.`,
                  ].join('\n');
                  await github.addPRComment(repo, node.issueNumber, commentBody);
                }

                logger.info('Transient failure, re-enqueued for retry', {
                  projectId, runId, nodeId: agentRun.nodeId,
                  workerType: agentRun.workerType, failedAttempts,
                });
                return;
              }
            }

            // Max retries exhausted or re-enqueue not possible — mark node FAILED
            await taskGraphService.updateNodeStatus(
              projectId,
              taskGraph.version,
              agentRun.nodeId,
              'FAILED',
            );
          }

          if (node?.issueNumber !== undefined) {
            const commentBody = [
              `## Task Failed`,
              '',
              `The \`${agentRun.workerType}\` agent run \`${runId}\` failed.`,
              '',
              `**Exit code**: ${exitCode}`,
              `**Error**: ${errorMessage}`,
              ...(node?.status === 'MERGED'
                ? ['', '_Node remains MERGED — pipeline continues._']
                : []),
            ].join('\n');
            await github.addPRComment(repo, node.issueNumber, commentBody);
          }
        }
      } else {
        // Workers without nodeId (outliner, planner) — retry transient failures
        const projectRuns = await agentRunService.listByProject(projectId);
        const failedAttempts = projectRuns.filter(
          (r) => r.workerType === agentRun.workerType && r.status === 'FAILED',
        ).length;

        if (failedAttempts <= MAX_TRANSIENT_RETRIES) {
          let reEnqueued = false;
          if (agentRun.workerType === 'outliner') {
            await enqueueReaction(
              config.SQS_QUEUE_URL,
              { type: 'GENERATE_OUTLINE', projectId },
              runId,
            );
            reEnqueued = true;
          } else if (agentRun.workerType === 'planner') {
            await enqueueReaction(
              config.SQS_QUEUE_URL,
              { type: 'PLAN_CHAPTERS', projectId },
              runId,
            );
            reEnqueued = true;
          }
          // Note: auditor and fixer failures are handled above with explicit
          // GitHub-issue creation and feed-forward to FINAL_REVIEW; they are
          // intentionally not retried here because their failures are reached
          // via the early `if (agentRun.workerType === 'auditor' | 'fixer')`
          // branches and never fall through to this block.
          if (reEnqueued) {
            logger.info('Transient failure (no nodeId), re-enqueued for retry', {
              projectId, runId, workerType: agentRun.workerType, failedAttempts,
            });
            return;
          }
        }
      }
    }

    logger.info('Agent run failed', { projectId, runId, exitCode, workerType: agentRun.workerType });
    return;
  }

  // ---------------------------------------------------------------------------
  // Success path
  // ---------------------------------------------------------------------------

  await agentRunService.updateStatus(runId, 'SUCCEEDED', {
    completedAt: now,
    exitCode: 0,
  });

  // Reset the rate-limit circuit breaker on any successful completion
  const rateLimitService = new RateLimitService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const backoff = await rateLimitService.getBackoff();
  if (backoff && backoff.consecutiveFailures > 0) {
    await rateLimitService.resetBackoff();
    logger.info('Rate limit circuit breaker reset after successful run', { projectId, runId });
  }

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  await repoLockService.release(project.repoName);

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

  switch (agentRun.workerType) {
    case 'outliner': {
      // Create an initial task graph placeholder so the system knows outlining is done
      await taskGraphService.create({
        projectId,
        version: 1,
        nodes: [],
        edges: [],
        createdAt: now,
      });

      await enqueueReaction(
        config.SQS_QUEUE_URL,
        { type: 'PLAN_CHAPTERS', projectId },
        runId,
      );

      logger.info('Outliner succeeded, enqueued PLAN_CHAPTERS', { projectId, runId });
      break;
    }

    case 'planner': {
      // Read notes/task-graph.json produced by the planner and create full task graph in DynamoDB
      const taskGraphFile = await github.getFileContent(
        repo,
        'notes/task-graph.json',
        'main',
      );
      const taskGraphContent = Buffer.from(taskGraphFile.content, 'base64').toString('utf-8');
      const { nodes, edges } = parseTaskGraphJson(taskGraphContent);

      const existingGraph = await taskGraphService.getLatest(projectId);
      const version = existingGraph !== undefined ? existingGraph.version + 1 : 1;

      await taskGraphService.create({
        projectId,
        version,
        nodes,
        edges,
        createdAt: now,
      });

      await enqueueReaction(
        config.SQS_QUEUE_URL,
        { type: 'CREATE_ISSUES', projectId },
        runId,
      );

      logger.info('Planner succeeded, enqueued CREATE_ISSUES', {
        projectId,
        runId,
        chapterCount: nodes.length,
      });
      break;
    }

    case 'writer': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Writer run ${runId} missing nodeId`);

      const taskGraph = await taskGraphService.getLatest(projectId);
      if (!taskGraph) throw new Error(`Task graph not found for project: ${projectId}`);

      const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);

      const paddedChapter = String(node.chapterNumber).padStart(2, '0');
      const branchName = `chapter-${paddedChapter}`;

      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) {
        // No open PR for this branch is treated as a stale RECONCILE — log and
        // skip rather than throw. Throwing poisons the FIFO queue: Lambda's
        // recursion-loop detector trips on the same correlationId cycling
        // through retries and drops invocations before maxReceiveCount lets
        // the message reach the DLQ, leaving the head of the FIFO group stuck
        // and stalling the whole pipeline. The PR may be missing because the
        // chapter merged outside MERGE_CHAPTER, the PR was closed manually,
        // or the node-status update for an earlier merge dropped — in all
        // cases the reconcile-enqueuer safety net + Step Functions polling
        // provide recovery, so dropping this reconcile is safe.
        logger.warn('Stale writer RECONCILE: no open PR for branch, skipping', {
          projectId, runId, nodeId, branchName, nodeStatus: node.status,
        });
        break;
      }
      const pr = prs[0]!;

      // Fetch chapter content from the branch
      const chapterFile = await github.getFileContent(
        repo,
        `manuscript/chapter-${paddedChapter}.md`,
        branchName,
      );
      const chapterText = Buffer.from(chapterFile.content, 'base64').toString('utf-8');

      const wordCountTarget = Math.floor(
        project.config.targetWordCount / project.config.chapterCount,
      );
      const tolerance = 0.1;
      const { valid, wordCount } = validateWordCount(chapterText, {
        min: Math.floor(wordCountTarget * (1 - tolerance)),
        max: Math.ceil(wordCountTarget * (1 + tolerance)),
      });

      const MAX_WORD_COUNT_RETRIES = 3;

      if (valid) {
        await enqueueReaction(
          config.SQS_QUEUE_URL,
          { type: 'REVIEW_CHAPTER', projectId, nodeId, prNumber: pr.number },
          runId,
        );
        logger.info('Writer succeeded, word count valid, enqueued REVIEW_CHAPTER', {
          projectId,
          runId,
          nodeId,
          wordCount,
          prNumber: pr.number,
        });
      } else {
        // Count previous writer attempts for this node to avoid infinite retries
        const writerRuns = await agentRunService.listByNodeId(projectId, nodeId);
        const writerAttempts = writerRuns.filter((r) => r.workerType === 'writer').length;

        if (writerAttempts >= MAX_WORD_COUNT_RETRIES) {
          // Accept the chapter despite word count — the editor will catch quality issues
          await enqueueReaction(
            config.SQS_QUEUE_URL,
            { type: 'REVIEW_CHAPTER', projectId, nodeId, prNumber: pr.number },
            runId,
          );
          logger.warn('Writer word count invalid but max retries reached, accepting chapter', {
            projectId,
            runId,
            nodeId,
            wordCount,
            wordCountTarget,
            writerAttempts,
            prNumber: pr.number,
          });
        } else {
          await enqueueReaction(
            config.SQS_QUEUE_URL,
            { type: 'TRIGGER_CHAPTER', projectId, nodeId, chapterNumber: node.chapterNumber },
            runId,
          );
          logger.info('Writer succeeded but word count invalid, re-enqueued TRIGGER_CHAPTER', {
            projectId,
            runId,
            nodeId,
            wordCount,
            wordCountTarget,
            writerAttempts,
          });
        }
      }
      break;
    }

    case 'editor': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Editor run ${runId} missing nodeId`);

      const taskGraph = await taskGraphService.getLatest(projectId);
      if (!taskGraph) throw new Error(`Task graph not found for project: ${projectId}`);

      const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);

      const paddedChapter = String(node.chapterNumber).padStart(2, '0');
      const branchName = `chapter-${paddedChapter}`;

      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) {
        // See writer case for rationale — soft no-op instead of throw to
        // avoid poisoning the FIFO queue via Lambda's recursion detector.
        logger.warn('Stale editor RECONCILE: no open PR for branch, skipping', {
          projectId, runId, nodeId, branchName, nodeStatus: node.status,
        });
        break;
      }
      const pr = prs[0]!;

      const reviews = await github.listPRReviews(repo, pr.number);
      // Find the most recent actionable review (formal approval/rejection)
      const actionableReviews = reviews.filter(
        (r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED',
      );
      const latestReview = actionableReviews[actionableReviews.length - 1];

      // GitHub blocks self-approval on PRs owned by the same account, so the
      // editor may fall back to a COMMENTED review with a text-based verdict.
      // Parse the most recent COMMENTED review body as a fallback.
      let effectiveVerdict: 'APPROVED' | 'CHANGES_REQUESTED' | undefined;
      if (latestReview) {
        effectiveVerdict = latestReview.state as 'APPROVED' | 'CHANGES_REQUESTED';
      } else {
        const commentedReviews = reviews
          .filter((r) => r.state === 'COMMENTED' && r.body)
          .reverse();
        for (const cr of commentedReviews) {
          if (cr.body.includes('VERDICT: APPROVE')) {
            effectiveVerdict = 'APPROVED';
            break;
          }
          if (cr.body.includes('VERDICT: REQUEST_CHANGES')) {
            effectiveVerdict = 'CHANGES_REQUESTED';
            break;
          }
        }
      }

      // Third fallback: check PR comments (issue comments). When GitHub blocks
      // self-approval, Claude Code may post the verdict via `gh pr comment`
      // instead of `gh pr review --comment`, which creates an issue comment
      // that doesn't appear in listPRReviews.
      if (!effectiveVerdict) {
        const prComments = await github.listPRComments(repo, pr.number);
        effectiveVerdict = extractVerdictFromComments(prComments);
        if (effectiveVerdict) {
          logger.info('Found verdict in PR issue comments (third fallback)', {
            projectId, runId, nodeId, effectiveVerdict,
          });
        }
      }

      if (effectiveVerdict === 'APPROVED') {
        await enqueueReaction(
          config.SQS_QUEUE_URL,
          { type: 'MERGE_CHAPTER', projectId, nodeId, prNumber: pr.number },
          runId,
        );
        logger.info('Editor approved, enqueued MERGE_CHAPTER', {
          projectId,
          runId,
          nodeId,
          prNumber: pr.number,
        });
      } else {
        // Use the body from either a formal review or the COMMENTED fallback
        const latestCommented = reviews
          .filter((r) => r.state === 'COMMENTED' && r.body && r.body.includes('VERDICT:'))
          .pop();
        const reviewBody = latestReview?.body ?? latestCommented?.body;
        const reviewComments =
          reviewBody && reviewBody.length > 0
            ? reviewBody
            : 'Changes requested by editor review.';
        const revisionRound = node.revisionRound + 1;

        await enqueueReaction(
          config.SQS_QUEUE_URL,
          {
            type: 'REVISE_CHAPTER',
            projectId,
            nodeId,
            prNumber: pr.number,
            reviewComments,
            revisionRound,
          },
          runId,
        );
        logger.info('Editor requested changes, enqueued REVISE_CHAPTER', {
          projectId,
          runId,
          nodeId,
          prNumber: pr.number,
          revisionRound,
        });
      }
      break;
    }

    case 'reviser': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Reviser run ${runId} missing nodeId`);

      const taskGraph = await taskGraphService.getLatest(projectId);
      if (!taskGraph) throw new Error(`Task graph not found for project: ${projectId}`);

      const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);

      const paddedChapter = String(node.chapterNumber).padStart(2, '0');
      const branchName = `chapter-${paddedChapter}`;

      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) {
        // See writer case for rationale — soft no-op instead of throw to
        // avoid poisoning the FIFO queue via Lambda's recursion detector.
        logger.warn('Stale reviser RECONCILE: no open PR for branch, skipping', {
          projectId, runId, nodeId, branchName, nodeStatus: node.status,
        });
        break;
      }
      const pr = prs[0]!;

      await enqueueReaction(
        config.SQS_QUEUE_URL,
        { type: 'REVIEW_CHAPTER', projectId, nodeId, prNumber: pr.number },
        runId,
      );
      logger.info('Reviser succeeded, enqueued REVIEW_CHAPTER', {
        projectId,
        runId,
        nodeId,
        prNumber: pr.number,
      });
      break;
    }

    case 'continuity-checker': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Continuity-checker run ${runId} missing nodeId`);

      // Continuity state is stored in the repo (notes/continuity-state.json) by the
      // continuity-checker worker. Consumers read it from the repo directly, avoiding
      // DynamoDB's 400KB item size limit on the task graph (which contains all nodes).

      await enqueueReaction(
        config.SQS_QUEUE_URL,
        { type: 'TRIGGER_NEXT_CHAPTER', projectId },
        runId,
      );

      logger.info('Continuity checker succeeded, enqueued TRIGGER_NEXT_CHAPTER', {
        projectId,
        runId,
        nodeId,
      });
      break;
    }

    case 'auditor': {
      // Auditor completed the full-book continuity audit — hand off to the
      // fixer. The fixer reads notes/audit-workspace/issues.json itself and
      // self-no-ops (clean exit, no commits) when the audit found nothing,
      // so we enqueue CONTINUITY_FIX unconditionally rather than reading
      // the report from GitHub here.
      await enqueueReaction(
        config.SQS_QUEUE_URL,
        { type: 'CONTINUITY_FIX', projectId },
        runId,
      );

      logger.info('Auditor succeeded, enqueued CONTINUITY_FIX', {
        projectId,
        runId,
      });
      break;
    }

    case 'fixer': {
      // Fixer completed (either applied fixes or no-opped on a clean audit).
      // Proceed to final review.
      await enqueueReaction(
        config.SQS_QUEUE_URL,
        { type: 'FINAL_REVIEW', projectId },
        runId,
      );

      logger.info('Fixer succeeded, enqueued FINAL_REVIEW', {
        projectId,
        runId,
      });
      break;
    }
  }

  logger.info('Reconcile complete', {
    projectId,
    runId,
    workerType: agentRun.workerType,
  });
}

const sqsHandler = withSQSHandler(handle);

// ---------------------------------------------------------------------------
// Dual handler: detect SQS vs Step Functions invocation
// ---------------------------------------------------------------------------

export const handler = async (
  event: SQSEvent | StepFunctionsInput,
): Promise<SQSBatchResponse | { status: string } | void> => {
  if ('Records' in event && Array.isArray(event.Records)) {
    return sqsHandler(event, {} as never, () => {});
  }
  return handleStepFunctions(event as StepFunctionsInput);
};
