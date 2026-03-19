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

/**
 * Triggered by EventBridge schedule (every 5 minutes).
 *
 * Three sweeps:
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
  // Sweep 1: Stalled agent runs (RUNNING > 10 min)
  // -------------------------------------------------------------------------

  const stalledRuns = await agentRunService.listStalled();

  logger.info('Sweep 1: stalled runs', { count: stalledRuns.length });

  for (const run of stalledRuns) {
    await enqueue(config.SQS_QUEUE_URL_PREFIX, {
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
        config.SQS_QUEUE_URL_PREFIX,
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
        config.SQS_QUEUE_URL_PREFIX,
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
