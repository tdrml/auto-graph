import type { SQSHandler } from 'aws-lambda';
import { createLogger, parseWorkItem, loadEnvironmentConfig } from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import type { HandlerContext } from './types.js';

export function withSQSHandler(
  handler: (workItem: WorkItem, context: HandlerContext) => Promise<void>,
): SQSHandler {
  return async (event) => {
    const config = loadEnvironmentConfig();
    const baseLogger = createLogger('sqs-handler');

    for (const record of event.Records) {
      const correlationId =
        record.messageAttributes?.['correlationId']?.stringValue ?? record.messageId;

      const logger = baseLogger.withCorrelationId(correlationId);

      let workItem: WorkItem;
      try {
        workItem = parseWorkItem(record.body);
      } catch (err) {
        logger.error('Failed to parse SQS record body', {
          error: err instanceof Error ? err : new Error(String(err)),
          messageId: record.messageId,
        });
        continue;
      }

      try {
        await handler(workItem, { logger, correlationId, config });
      } catch (err) {
        logger.error('Handler failed for SQS record', {
          error: err instanceof Error ? err : new Error(String(err)),
          messageId: record.messageId,
          workItemType: workItem.type,
        });
        // Do not re-throw: let the message proceed to the DLQ rather than retrying the batch
      }
    }
  };
}
