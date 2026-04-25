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
  //
  // For RECONCILE specifically, also include the runId so each agent run
  // gets its own message group. Without this, a single phantom in-flight
  // RECONCILE (an AWS ESM/FIFO quirk we've hit twice in practice) locks
  // the entire ${projectId}-RECONCILE group and stalls the whole pipeline
  // until manual recovery. Per-runId scope means a stuck phantom only
  // blocks reconciliation for that one agent run, not all of them.
  const defaultGroupId = ((): string => {
    if (!projectId) return 'global';
    if (workItem.type === 'RECONCILE') {
      return `${projectId}-RECONCILE-${workItem.runId}`;
    }
    return `${projectId}-${workItem.type}`;
  })();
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
