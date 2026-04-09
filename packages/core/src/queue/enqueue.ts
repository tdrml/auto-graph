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

export async function enqueue(
  queueUrl: string,
  workItem: WorkItem,
  options?: EnqueueOptions,
  sqsClient?: SQSClient,
): Promise<void> {
  const client = sqsClient ?? new SQSClient({});

  const projectId = getProjectId(workItem);
  // Include the work item type in the group ID so different handler types
  // can be processed concurrently within a single FIFO queue — matching the
  // behaviour of the original per-handler queue design.
  const defaultGroupId = projectId ? `${projectId}-${workItem.type}` : 'global';
  const messageGroupId = options?.messageGroupId ?? defaultGroupId;
  const deduplicationId =
    options?.deduplicationId ??
    `${workItem.type}-${projectId ?? 'global'}-${Date.now()}`;

  const command = new SendMessageCommand({
    QueueUrl: queueUrl,
    MessageBody: JSON.stringify(workItem),
    MessageGroupId: messageGroupId,
    MessageDeduplicationId: deduplicationId,
  });

  await client.send(command);
}
