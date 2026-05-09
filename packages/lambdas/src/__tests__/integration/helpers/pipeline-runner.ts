import type { SQSEvent, SQSRecord } from 'aws-lambda';
import type { WorkItem } from '@auto-graph/core';
import { pendingQueue, shiftNextItem } from './queue.js';

// Import all handlers — these will use the mocked @auto-graph/core
import { handler as bootstrapProjectHandler } from '../../../handlers/bootstrap-project.js';
import { handler as bootstrapRepoHandler } from '../../../handlers/bootstrap-repo.js';
import { handler as generateOutlineHandler } from '../../../handlers/generate-outline.js';
import { handler as planChaptersHandler } from '../../../handlers/plan-chapters.js';
import { handler as createIssuesHandler } from '../../../handlers/create-issues.js';
import { handler as triggerChapterHandler } from '../../../handlers/trigger-chapter.js';
import { handler as triggerNextChapterHandler } from '../../../handlers/trigger-next-chapter.js';
import { handler as reconcileHandler } from '../../../handlers/reconcile.js';
import { handler as reviewChapterHandler } from '../../../handlers/review-chapter.js';
import { handler as reviseChapterHandler } from '../../../handlers/revise-chapter.js';
import { handler as mergeChapterHandler } from '../../../handlers/merge-chapter.js';
import { handler as continuityCheckHandler } from '../../../handlers/continuity-check.js';
import { handler as continuityAuditHandler } from '../../../handlers/continuity-audit.js';
import { handler as continuityFixerHandler } from '../../../handlers/continuity-fixer.js';
import { handler as finalReviewHandler } from '../../../handlers/final-review.js';
import { handler as reconcileEnqueuerHandler } from '../../../handlers/reconcile-enqueuer.js';

type SQSHandlerFn = (event: SQSEvent, context: never, callback: () => void) => void | Promise<unknown>;

const HANDLER_MAP: Record<string, SQSHandlerFn> = {
  BOOTSTRAP_PROJECT: bootstrapProjectHandler,
  BOOTSTRAP_REPO: bootstrapRepoHandler,
  GENERATE_OUTLINE: generateOutlineHandler,
  PLAN_CHAPTERS: planChaptersHandler,
  CREATE_ISSUES: createIssuesHandler,
  TRIGGER_CHAPTER: triggerChapterHandler,
  TRIGGER_NEXT_CHAPTER: triggerNextChapterHandler,
  RECONCILE: reconcileHandler,
  REVIEW_CHAPTER: reviewChapterHandler,
  REVISE_CHAPTER: reviseChapterHandler,
  MERGE_CHAPTER: mergeChapterHandler,
  CONTINUITY_CHECK: continuityCheckHandler,
  CONTINUITY_AUDIT: continuityAuditHandler,
  CONTINUITY_FIX: continuityFixerHandler,
  FINAL_REVIEW: finalReviewHandler,
};

let _msgCounter = 0;

export function makeSQSRecord(workItem: WorkItem, messageId?: string): SQSRecord {
  return {
    messageId: messageId ?? `msg-${++_msgCounter}`,
    receiptHandle: 'receipt-handle',
    body: JSON.stringify(workItem),
    attributes: {
      ApproximateReceiveCount: '1',
      SentTimestamp: String(Date.now()),
      SenderId: 'test',
      ApproximateFirstReceiveTimestamp: String(Date.now()),
    },
    messageAttributes: {},
    md5OfBody: 'md5',
    eventSource: 'aws:sqs',
    eventSourceARN: 'arn:aws:sqs:us-east-1:123456789:inttest.fifo',
    awsRegion: 'us-east-1',
  };
}

export function makeSQSEvent(workItem: WorkItem): SQSEvent {
  return { Records: [makeSQSRecord(workItem)] };
}

/**
 * Invoke the appropriate handler for a given work item directly.
 */
export async function dispatch(workItem: WorkItem): Promise<void> {
  const handler = HANDLER_MAP[workItem.type];
  if (!handler) {
    throw new Error(`No handler registered for work item type: ${workItem.type}`);
  }
  await handler(makeSQSEvent(workItem), {} as never, () => {});
}

/**
 * Process all items currently in the pending queue, in FIFO order.
 * New items enqueued during processing are also processed (breadth-first).
 */
export async function runAll(maxSteps = 200): Promise<void> {
  let steps = 0;
  while (pendingQueue.length > 0 && steps < maxSteps) {
    const item = shiftNextItem() as WorkItem;
    if (!item) break;
    await dispatch(item);
    steps++;
  }
  if (pendingQueue.length > 0) {
    throw new Error(
      `Pipeline runner hit maxSteps=${maxSteps}. Remaining queue: ${JSON.stringify(pendingQueue.slice(0, 5))}`,
    );
  }
}

/**
 * Process items until the queue contains an item with the given type
 * (stops before processing that item, leaving it in the queue).
 */
export async function runUntilQueued(targetType: string, maxSteps = 100): Promise<void> {
  let steps = 0;
  while (steps < maxSteps) {
    if (pendingQueue.some((item) => (item as WorkItem).type === targetType)) return;
    if (pendingQueue.length === 0) {
      throw new Error(`Queue drained before finding ${targetType}`);
    }
    const item = shiftNextItem() as WorkItem;
    await dispatch(item);
    steps++;
  }
  throw new Error(`Max steps (${maxSteps}) reached before finding ${targetType}`);
}

export { pendingQueue, reconcileEnqueuerHandler };
