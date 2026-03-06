import type { SQSHandler, SQSBatchResponse } from 'aws-lambda';
import { createLogger, parseWorkItem, loadEnvironmentConfig } from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import type { HandlerContext } from './types.js';

export class UnhandledWorkItemError extends Error {
  constructor(type: string) {
    super(`Unhandled work item type: ${type}`);
    this.name = 'UnhandledWorkItemError';
  }
}

export function withSQSHandler(
  handler: (workItem: WorkItem, context: HandlerContext) => Promise<void>,
): SQSHandler {
  return async (event): Promise<SQSBatchResponse | void> => {
    const config = loadEnvironmentConfig();
    const baseLogger = createLogger('sqs-handler');
    const failedMessageIds: string[] = [];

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
        failedMessageIds.push(record.messageId);
        continue;
      }

      try {
        await handler(workItem, { logger, correlationId, config });
      } catch (err) {
        if (err instanceof UnhandledWorkItemError) {
          logger.debug('Skipping unhandled work item type', {
            messageId: record.messageId,
            workItemType: workItem.type,
          });
        } else {
          logger.error('Handler failed for SQS record', {
            error: err instanceof Error ? err : new Error(String(err)),
            messageId: record.messageId,
            workItemType: workItem.type,
          });
        }
        failedMessageIds.push(record.messageId);
      }
    }

    if (failedMessageIds.length > 0) {
      return { batchItemFailures: failedMessageIds.map((id) => ({ itemIdentifier: id })) };
    }
  };
}
