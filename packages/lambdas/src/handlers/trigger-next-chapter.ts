import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  enqueue,
} from '@auto-graph/core';
import type { TaskNodeStatus, WorkItem } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

const ACTIVE_STATUSES = new Set<TaskNodeStatus>(['WRITING', 'REVIEWING', 'REVISING']);

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'TRIGGER_NEXT_CHAPTER') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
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

  const concurrencyLimit = project.config.concurrencyLimit ?? 1;
  const availableSlots = Math.max(0, concurrencyLimit - activeCount);
  const toTrigger = readyNodes.slice(0, availableSlots);

  if (toTrigger.length > 0) {
    for (const node of toTrigger) {
      await enqueue(config.SQS_QUEUE_URL, {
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
    // No ready and no active nodes is necessary but not sufficient for
    // completion: a FAILED node leaves its successors PENDING-but-blocked,
    // which would otherwise launch the audit on a partial book.
    const allMerged = taskGraph.nodes.every((n) => n.status === 'MERGED');

    if (allMerged) {
      await enqueue(config.SQS_QUEUE_URL, {
        type: 'CONTINUITY_AUDIT',
        projectId,
      });

      logger.info('All chapters complete, enqueued CONTINUITY_AUDIT', { projectId });
    } else {
      logger.warn('Pipeline stalled: no ready or active chapters but graph is not fully merged', {
        projectId,
        failedNodes: taskGraph.nodes
          .filter((n) => n.status === 'FAILED')
          .map((n) => n.chapterNumber),
      });
    }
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
}

export const handler = withSQSHandler(handle);
