import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import type { WorkItem } from './types.js';

export interface EnqueueOptions {
  deduplicationId?: string;
  messageGroupId?: string;
  /**
   * Delay in seconds before the message becomes visible to consumers.
   * NOTE: SQS FIFO queues do not support per-message DelaySeconds — this
   * option only takes effect when the target queue is a standard (non-FIFO)
   * queue. For FIFO-based delayed re-enqueue, use a separate standard queue
   * or a visibility-timeout approach instead.
   */
  delaySeconds?: number;
}

function getProjectId(workItem: WorkItem): string | undefined {
  if ('projectId' in workItem) {
    return workItem.projectId;
  }
  return undefined;
}

/**
 * Derives the full FIFO queue URL from a prefix and work item type.
 *
 * Example:
 *   prefix = "https://sqs.us-east-1.amazonaws.com/123456789/auto-graph"
 *   type   = "BOOTSTRAP_PROJECT"
 *   result = "https://sqs.us-east-1.amazonaws.com/123456789/auto-graph-bootstrap-project.fifo"
 */
function deriveQueueUrl(queueUrlPrefix: string, type: string): string {
  const typeSuffix = type.toLowerCase().replace(/_/g, '-');
  return `${queueUrlPrefix}-${typeSuffix}.fifo`;
}

export async function enqueue(
  queueUrlPrefix: string,
  workItem: WorkItem,
  options?: EnqueueOptions,
  sqsClient?: SQSClient,
): Promise<void> {
  const client = sqsClient ?? new SQSClient({});

  const queueUrl = deriveQueueUrl(queueUrlPrefix, workItem.type);

  const projectId = getProjectId(workItem);
  const messageGroupId = options?.messageGroupId ?? projectId ?? 'global';
  const deduplicationId =
    options?.deduplicationId ??
    `${workItem.type}-${projectId ?? 'global'}-${Date.now()}`;

  // FIFO queues do not support per-message DelaySeconds — silently ignore it.
  const isFifo = queueUrl.endsWith('.fifo');

  const command = new SendMessageCommand({
    QueueUrl: queueUrl,
    MessageBody: JSON.stringify(workItem),
    MessageGroupId: messageGroupId,
    MessageDeduplicationId: deduplicationId,
    ...(!isFifo && options?.delaySeconds !== undefined && { DelaySeconds: options.delaySeconds }),
  });

  await client.send(command);
}
