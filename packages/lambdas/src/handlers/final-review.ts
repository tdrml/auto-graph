import { withSQSHandler } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger } = context;

  if (workItem.type !== 'FINAL_REVIEW') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  logger.info('Final review complete — pipeline finished', { projectId: workItem.projectId });
});
