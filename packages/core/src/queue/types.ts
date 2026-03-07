import type { z } from 'zod';
import type {
  BootstrapProjectSchema,
  BootstrapRepoSchema,
  GenerateOutlineSchema,
  PlanChaptersSchema,
  CreateIssuesSchema,
  TriggerChapterSchema,
  ReconcileSchema,
  ReviewChapterSchema,
  ReviseChapterSchema,
  MergeChapterSchema,
  ContinuityCheckSchema,
  TriggerNextChapterSchema,
  ReconcileSweepSchema,
  FinalReviewSchema,
  RefineIssueSchema,
  EditIssueSchema,
  ReviewEditSchema,
  ReviseEditSchema,
  MergeEditSchema,
  WorkItemSchema,
} from './schemas.js';

export type BootstrapProjectItem = z.infer<typeof BootstrapProjectSchema>;
export type BootstrapRepoItem = z.infer<typeof BootstrapRepoSchema>;
export type GenerateOutlineItem = z.infer<typeof GenerateOutlineSchema>;
export type PlanChaptersItem = z.infer<typeof PlanChaptersSchema>;
export type CreateIssuesItem = z.infer<typeof CreateIssuesSchema>;
export type TriggerChapterItem = z.infer<typeof TriggerChapterSchema>;
export type ReconcileItem = z.infer<typeof ReconcileSchema>;
export type ReviewChapterItem = z.infer<typeof ReviewChapterSchema>;
export type ReviseChapterItem = z.infer<typeof ReviseChapterSchema>;
export type MergeChapterItem = z.infer<typeof MergeChapterSchema>;
export type ContinuityCheckItem = z.infer<typeof ContinuityCheckSchema>;
export type TriggerNextChapterItem = z.infer<typeof TriggerNextChapterSchema>;
export type ReconcileSweepItem = z.infer<typeof ReconcileSweepSchema>;
export type FinalReviewItem = z.infer<typeof FinalReviewSchema>;
export type RefineIssueItem = z.infer<typeof RefineIssueSchema>;
export type EditIssueItem = z.infer<typeof EditIssueSchema>;
export type ReviewEditItem = z.infer<typeof ReviewEditSchema>;
export type ReviseEditItem = z.infer<typeof ReviseEditSchema>;
export type MergeEditItem = z.infer<typeof MergeEditSchema>;

export type WorkItem = z.infer<typeof WorkItemSchema>;
