import type { SQSEvent, SQSBatchResponse } from 'aws-lambda';
import type { WorkItem } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';
import { handle as handleBootstrapProject } from './bootstrap-project.js';
import { handle as handleBootstrapRepo } from './bootstrap-repo.js';
import { handle as handleGenerateOutline } from './generate-outline.js';
import { handle as handlePlanChapters } from './plan-chapters.js';
import { handle as handleCreateIssues } from './create-issues.js';
import { handle as handleTriggerChapter } from './trigger-chapter.js';
import { handle as handleTriggerNextChapter } from './trigger-next-chapter.js';
import { handle as handleReconcile, handleStepFunctions } from './reconcile.js';
import { handle as handleReviewChapter } from './review-chapter.js';
import { handle as handleReviseChapter } from './revise-chapter.js';
import { handle as handleMergeChapter } from './merge-chapter.js';
import { handle as handleContinuityCheck } from './continuity-check.js';
import { handle as handleContinuityAudit } from './continuity-audit.js';
import { handle as handleContinuityFix } from './continuity-fixer.js';
import { handle as handleFinalReview } from './final-review.js';

type HandlerFn = (workItem: WorkItem, context: HandlerContext) => Promise<void>;

const handlers: Record<string, HandlerFn> = {
  BOOTSTRAP_PROJECT: handleBootstrapProject,
  BOOTSTRAP_REPO: handleBootstrapRepo,
  GENERATE_OUTLINE: handleGenerateOutline,
  PLAN_CHAPTERS: handlePlanChapters,
  CREATE_ISSUES: handleCreateIssues,
  TRIGGER_CHAPTER: handleTriggerChapter,
  TRIGGER_NEXT_CHAPTER: handleTriggerNextChapter,
  RECONCILE: handleReconcile,
  REVIEW_CHAPTER: handleReviewChapter,
  REVISE_CHAPTER: handleReviseChapter,
  MERGE_CHAPTER: handleMergeChapter,
  CONTINUITY_CHECK: handleContinuityCheck,
  CONTINUITY_AUDIT: handleContinuityAudit,
  CONTINUITY_FIX: handleContinuityFix,
  FINAL_REVIEW: handleFinalReview,
};

const sqsHandler = withSQSHandler(async (workItem, context) => {
  const fn = handlers[workItem.type];
  if (!fn) {
    throw new Error(`Unknown work item type: ${workItem.type}`);
  }
  await fn(workItem, context);
});

// ---------------------------------------------------------------------------
// Dual handler: detect SQS vs Step Functions invocation.
// Step Functions invokes this Lambda directly (not via SQS) for ECS task
// polling — route those events to the reconcile Step Functions handler.
// ---------------------------------------------------------------------------

interface StepFunctionsInput {
  runId: string;
  taskArn: string;
  projectId: string;
}

export const handler = async (
  event: SQSEvent | StepFunctionsInput,
): Promise<SQSBatchResponse | { status: string } | void> => {
  if ('Records' in event && Array.isArray(event.Records)) {
    return sqsHandler(event, {} as never, () => {});
  }
  return handleStepFunctions(event as StepFunctionsInput);
};
