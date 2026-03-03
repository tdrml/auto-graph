import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import type { WorkItem } from './types.js';

export interface EnqueueOptions {
  deduplicationId?: string;
  messageGroupId?: string;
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
  const messageGroupId = options?.messageGroupId ?? projectId ?? 'global';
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
