import {
  createDynamoClient,
  loadEnvironmentConfig,
  createLogger,
  AgentRunService,
  enqueue,
} from '@auto-graph/core';

/**
 * Triggered by EventBridge schedule (every 5 minutes).
 * Sweeps for agent runs that have been RUNNING for > 30 minutes and
 * re-enqueues a RECONCILE work item for each one as a safety net.
 */
export const handler = async (_event: unknown): Promise<void> => {
  const config = loadEnvironmentConfig();
  const logger = createLogger('reconcile-enqueuer');

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const stalledRuns = await agentRunService.listStalled();

  logger.info('Found stalled runs', { count: stalledRuns.length });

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

  logger.info('Reconcile enqueuer complete', { enqueuedCount: stalledRuns.length });
};
