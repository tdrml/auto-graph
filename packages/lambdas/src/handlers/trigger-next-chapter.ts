import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  enqueue,
} from '@auto-graph/core';
import type { TaskNodeStatus } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';

const ACTIVE_STATUSES = new Set<TaskNodeStatus>(['WRITING', 'REVIEWING', 'REVISING']);

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'TRIGGER_NEXT_CHAPTER') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
  }

  const { projectId } = workItem;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const taskGraph = await taskGraphService.getLatest(projectId);
  if (!taskGraph) {
    throw new Error(`Task graph not found for project: ${projectId}`);
  }

  const activeCount = taskGraph.nodes.filter((n) => ACTIVE_STATUSES.has(n.status)).length;

  const readyNodes = await taskGraphService.getReadyNodes(projectId);

  const concurrencyLimit = project.config.concurrencyLimit ?? 3;
  const availableSlots = Math.max(0, concurrencyLimit - activeCount);
  const toTrigger = readyNodes.slice(0, availableSlots);

  if (toTrigger.length > 0) {
    for (const node of toTrigger) {
      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'TRIGGER_CHAPTER',
        projectId,
        nodeId: node.nodeId,
        chapterNumber: node.chapterNumber,
      });

      logger.info('Enqueued TRIGGER_CHAPTER', {
        nodeId: node.nodeId,
        chapterNumber: node.chapterNumber,
      });
    }
  } else if (readyNodes.length === 0 && activeCount === 0) {
    await enqueue(config.SQS_QUEUE_URL_PREFIX, {
      type: 'FINAL_REVIEW',
      projectId,
    });

    logger.info('All chapters complete, enqueued FINAL_REVIEW', { projectId });
  } else {
    logger.info('No available slots for new chapters', {
      projectId,
      activeCount,
      concurrencyLimit,
      readyCount: readyNodes.length,
    });
  }

  logger.info('Trigger next chapter complete', {
    projectId,
    activeCount,
    availableSlots,
    triggered: toTrigger.length,
  });
});
