import {
  createDynamoClient,
  loadEnvironmentConfig,
  createLogger,
  AgentRunService,
  ProjectService,
  TaskGraphService,
  RateLimitService,
  enqueue,
} from '@auto-graph/core';
import type { TaskNodeStatus } from '@auto-graph/core';
import { SQSClient, GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { CloudWatchClient, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';
import {
  LambdaClient,
  ListEventSourceMappingsCommand,
  UpdateEventSourceMappingCommand,
  GetEventSourceMappingCommand,
} from '@aws-sdk/client-lambda';

const ACTIVE_NODE_STATUSES: TaskNodeStatus[] = ['WRITING', 'REVIEWING', 'REVISING'];

/**
 * How long after an agent run completes before we consider the node stalled.
 * This gives the normal flow (RECONCILE → downstream handler) time to process
 * before the heartbeat kicks in.
 */
const NODE_STALL_THRESHOLD_MS = 15 * 60 * 1000;

/**
 * Time bucket size for dedup IDs. One re-enqueue per node per bucket window.
 * Matches the stall threshold so we don't flood SQS.
 */
const HEARTBEAT_BUCKET_MS = 15 * 60 * 1000;

/** Window over which we look for dispatcher Lambda invocations. */
const DISPATCHER_INVOCATION_WINDOW_MS = 10 * 60 * 1000;

/** Polling interval and timeout for waiting on ESM disable to take effect. */
const ESM_DISABLE_POLL_INTERVAL_MS = 3 * 1000;
const ESM_DISABLE_POLL_TIMEOUT_MS = 60 * 1000;

/**
 * Sweep 0 — detects and recovers from a known SQS+Lambda phantom-in-flight
 * stall: messages stuck in NotVisible state with the dispatcher Lambda
 * receiving zero invocations. Manual recovery is to disable and re-enable the
 * dispatcher's SQS Event Source Mapping. We automate that here.
 *
 * A stall is defined as `ApproximateNumberOfMessagesNotVisible >= 1` AND
 * Lambda Invocations Sum over the last 10 minutes == 0.
 */
async function sweepDispatcherStall(
  config: ReturnType<typeof loadEnvironmentConfig>,
  logger: ReturnType<typeof createLogger>,
): Promise<void> {
  const dispatcherFunctionName = process.env['DISPATCHER_FUNCTION_NAME'];
  if (!dispatcherFunctionName) {
    logger.warn('Sweep 0 skipped: DISPATCHER_FUNCTION_NAME not set');
    return;
  }

  const sqsClient = new SQSClient({ region: config.AWS_REGION });
  const cwClient = new CloudWatchClient({ region: config.AWS_REGION });
  const lambdaClient = new LambdaClient({ region: config.AWS_REGION });

  // 1. Read NotVisible count and queue ARN in one call.
  const attrs = await sqsClient.send(
    new GetQueueAttributesCommand({
      QueueUrl: config.SQS_QUEUE_URL,
      AttributeNames: ['ApproximateNumberOfMessagesNotVisible', 'QueueArn'],
    }),
  );

  const notVisible = Number(
    attrs.Attributes?.['ApproximateNumberOfMessagesNotVisible'] ?? '0',
  );
  const queueArn = attrs.Attributes?.['QueueArn'];

  if (notVisible === 0) {
    return;
  }

  // 2. Check dispatcher invocation count over the last 10 minutes.
  const now = new Date();
  const startTime = new Date(now.getTime() - DISPATCHER_INVOCATION_WINDOW_MS);

  const metric = await cwClient.send(
    new GetMetricStatisticsCommand({
      Namespace: 'AWS/Lambda',
      MetricName: 'Invocations',
      Dimensions: [{ Name: 'FunctionName', Value: dispatcherFunctionName }],
      StartTime: startTime,
      EndTime: now,
      Period: 600,
      Statistics: ['Sum'],
    }),
  );

  const invocationSum = (metric.Datapoints ?? []).reduce(
    (acc, dp) => acc + (dp.Sum ?? 0),
    0,
  );

  if (invocationSum > 0) {
    return;
  }

  if (!queueArn) {
    logger.warn(
      'Sweep 0 cannot proceed: queue ARN unavailable from GetQueueAttributes',
      { queueUrl: config.SQS_QUEUE_URL },
    );
    return;
  }

  logger.warn('Sweep 0: dispatcher stall detected, resetting ESM(s)', {
    notVisible,
    dispatcherFunctionName,
    queueUrl: config.SQS_QUEUE_URL,
    queueArn,
  });

  // 3. List ESMs for this queue + dispatcher.
  const listResult = await lambdaClient.send(
    new ListEventSourceMappingsCommand({
      FunctionName: dispatcherFunctionName,
      EventSourceArn: queueArn,
    }),
  );

  const mappings = listResult.EventSourceMappings ?? [];

  for (const esm of mappings) {
    if (!esm.UUID) continue;
    const uuid = esm.UUID;

    // 4. Disable ESM.
    await lambdaClient.send(
      new UpdateEventSourceMappingCommand({ UUID: uuid, Enabled: false }),
    );

    // Poll until State === 'Disabled' (or timeout).
    const pollDeadline = Date.now() + ESM_DISABLE_POLL_TIMEOUT_MS;
    let disabled = false;
    while (Date.now() < pollDeadline) {
      await new Promise((resolve) => setTimeout(resolve, ESM_DISABLE_POLL_INTERVAL_MS));
      const status = await lambdaClient.send(
        new GetEventSourceMappingCommand({ UUID: uuid }),
      );
      if (status.State === 'Disabled') {
        disabled = true;
        break;
      }
    }

    if (!disabled) {
      logger.warn('Sweep 0: ESM did not reach Disabled state in time, re-enabling anyway', {
        uuid,
        dispatcherFunctionName,
      });
    }

    // 5. Re-enable ESM (don't wait for State === Enabled — let AWS finish async).
    await lambdaClient.send(
      new UpdateEventSourceMappingCommand({ UUID: uuid, Enabled: true }),
    );

    logger.info('Sweep 0: ESM reset complete', {
      notVisible,
      dispatcherFunctionName,
      uuid,
      queueUrl: config.SQS_QUEUE_URL,
    });
  }
}

/**
 * Triggered by EventBridge schedule (every 5 minutes).
 *
 * Four sweeps:
 * 0. Dispatcher stall recovery — detects messages stuck NotVisible with zero
 *    dispatcher invocations and resets the SQS Event Source Mapping. Runs
 *    first because subsequent sweeps enqueue assuming the dispatcher works.
 * 1. Stalled runs — agent runs stuck in RUNNING for >10 minutes (existing).
 * 2. Stalled nodes — task graph nodes stuck in an active status whose assigned
 *    agent run has already completed. This catches messages lost to the DLQ
 *    by re-enqueuing RECONCILE so the next action is re-derived.
 * 3. Stalled projects — active projects with no in-progress work and no
 *    rate-limit backoff. This catches TRIGGER_NEXT_CHAPTER messages lost to
 *    the DLQ by re-enqueuing a fresh trigger.
 */
export const handler = async (_event: unknown): Promise<void> => {
  const config = loadEnvironmentConfig();
  const logger = createLogger('reconcile-enqueuer');

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const rateLimitService = new RateLimitService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  // -------------------------------------------------------------------------
  // Sweep 0: Dispatcher SQS+Lambda stall recovery
  // -------------------------------------------------------------------------

  try {
    await sweepDispatcherStall(config, logger);
  } catch (err) {
    // Don't let a stall-recovery failure block the rest of the sweeps.
    logger.warn('Sweep 0 failed; continuing with subsequent sweeps', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // -------------------------------------------------------------------------
  // Sweep 1: Stalled agent runs (RUNNING > 10 min)
  // -------------------------------------------------------------------------

  const stalledRuns = await agentRunService.listStalled();

  logger.info('Sweep 1: stalled runs', { count: stalledRuns.length });

  for (const run of stalledRuns) {
    await enqueue(config.SQS_QUEUE_URL, {
      type: 'RECONCILE',
      projectId: run.projectId,
      runId: run.runId,
    });

    logger.info('Enqueued RECONCILE for stalled run', {
      runId: run.runId,
      projectId: run.projectId,
      workerType: run.workerType,
      startedAt: run.startedAt,
    });
  }

  // -------------------------------------------------------------------------
  // Sweep 2: Stalled nodes — completed agent run but node hasn't progressed
  // -------------------------------------------------------------------------

  const activeProjects = await projectService.listActive();

  let stalledNodeCount = 0;

  for (const project of activeProjects) {
    const taskGraph = await taskGraphService.getLatest(project.projectId);
    if (!taskGraph) continue;

    const activeNodes = taskGraph.nodes.filter((n) =>
      ACTIVE_NODE_STATUSES.includes(n.status),
    );

    for (const node of activeNodes) {
      if (!node.assignedRunId) {
        logger.warn('Node in active status without assignedRunId', {
          projectId: project.projectId,
          nodeId: node.nodeId,
          nodeStatus: node.status,
        });
        continue;
      }

      const agentRun = await agentRunService.get(node.assignedRunId);
      if (!agentRun) {
        logger.warn('Node references non-existent agent run', {
          projectId: project.projectId,
          nodeId: node.nodeId,
          assignedRunId: node.assignedRunId,
        });
        continue;
      }

      // Run still active — normal flow will handle it
      if (agentRun.status === 'RUNNING' || agentRun.status === 'PENDING') {
        continue;
      }

      // Rate-limited — the recovery Lambda will re-enqueue when backoff expires
      if (agentRun.status === 'RATE_LIMITED') {
        continue;
      }

      // Run completed recently — give normal flow time to process
      const completedAt = agentRun.completedAt
        ? new Date(agentRun.completedAt).getTime()
        : 0;
      if (Date.now() - completedAt < NODE_STALL_THRESHOLD_MS) {
        continue;
      }

      // Node is stalled: agent run completed >15 min ago but node hasn't
      // progressed. Re-enqueue RECONCILE so reconcile re-derives the next
      // action (idempotent — it will re-check ECS status, update agent run
      // status, and enqueue the appropriate downstream message).
      const timeBucket = Math.floor(Date.now() / HEARTBEAT_BUCKET_MS);
      await enqueue(
        config.SQS_QUEUE_URL,
        {
          type: 'RECONCILE',
          projectId: project.projectId,
          runId: node.assignedRunId,
        },
        { deduplicationId: `heartbeat-${node.nodeId}-${timeBucket}` },
      );

      stalledNodeCount++;
      logger.info('Heartbeat: re-enqueued RECONCILE for stalled node', {
        projectId: project.projectId,
        nodeId: node.nodeId,
        nodeStatus: node.status,
        assignedRunId: node.assignedRunId,
        agentRunStatus: agentRun.status,
        completedAt: agentRun.completedAt,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Sweep 3: Stalled projects — no active work and no rate-limit backoff
  // -------------------------------------------------------------------------

  let stalledProjectCount = 0;

  const rateLimitActive = await rateLimitService.isActive();

  if (!rateLimitActive) {
    for (const project of activeProjects) {
      const runs = await agentRunService.listByProject(project.projectId);

      // Skip if any run is still active
      if (runs.some((r) => r.status === 'RUNNING' || r.status === 'PENDING')) continue;

      // Skip if any run is rate-limited (recovery Lambda will handle it)
      if (runs.some((r) => r.status === 'RATE_LIMITED')) continue;

      // Find most recent completion time
      const completedTimes = runs
        .filter((r) => r.completedAt)
        .map((r) => new Date(r.completedAt!).getTime());

      if (completedTimes.length === 0) continue;

      const mostRecentCompletion = Math.max(...completedTimes);
      if (Date.now() - mostRecentCompletion < NODE_STALL_THRESHOLD_MS) continue;

      // Project is stalled — re-enqueue TRIGGER_NEXT_CHAPTER
      const timeBucket = Math.floor(Date.now() / HEARTBEAT_BUCKET_MS);
      await enqueue(
        config.SQS_QUEUE_URL,
        { type: 'TRIGGER_NEXT_CHAPTER', projectId: project.projectId },
        { deduplicationId: `stalled-project-${project.projectId}-${timeBucket}` },
      );

      stalledProjectCount++;
      logger.info('Sweep 3: re-enqueued TRIGGER_NEXT_CHAPTER for stalled project', {
        projectId: project.projectId,
        lastCompletedAt: new Date(mostRecentCompletion).toISOString(),
      });
    }
  }

  logger.info('Reconcile enqueuer complete', {
    stalledRunCount: stalledRuns.length,
    stalledNodeCount,
    stalledProjectCount,
    activeProjectCount: activeProjects.length,
  });
};
