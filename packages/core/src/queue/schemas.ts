import { z } from 'zod';

export const BootstrapProjectSchema = z.object({
  type: z.literal('BOOTSTRAP_PROJECT'),
  projectId: z.string().min(1),
  issueNumber: z.number().int().positive(),
  issueBody: z.string(),
});

export const BootstrapRepoSchema = z.object({
  type: z.literal('BOOTSTRAP_REPO'),
  projectId: z.string().min(1),
});

export const GenerateOutlineSchema = z.object({
  type: z.literal('GENERATE_OUTLINE'),
  projectId: z.string().min(1),
});

export const PlanChaptersSchema = z.object({
  type: z.literal('PLAN_CHAPTERS'),
  projectId: z.string().min(1),
});

export const CreateIssuesSchema = z.object({
  type: z.literal('CREATE_ISSUES'),
  projectId: z.string().min(1),
});

export const TriggerChapterSchema = z.object({
  type: z.literal('TRIGGER_CHAPTER'),
  projectId: z.string().min(1),
  nodeId: z.string().min(1),
  chapterNumber: z.number().int().positive(),
});

export const ReconcileSchema = z.object({
  type: z.literal('RECONCILE'),
  projectId: z.string().min(1),
  runId: z.string().min(1),
});

export const ReviewChapterSchema = z.object({
  type: z.literal('REVIEW_CHAPTER'),
  projectId: z.string().min(1),
  nodeId: z.string().min(1),
  prNumber: z.number().int().positive(),
});

export const ReviseChapterSchema = z.object({
  type: z.literal('REVISE_CHAPTER'),
  projectId: z.string().min(1),
  nodeId: z.string().min(1),
  prNumber: z.number().int().positive(),
  reviewComments: z.string(),
  revisionRound: z.number().int().positive(),
});

export const MergeChapterSchema = z.object({
  type: z.literal('MERGE_CHAPTER'),
  projectId: z.string().min(1),
  nodeId: z.string().min(1),
  prNumber: z.number().int().positive(),
});

export const ContinuityCheckSchema = z.object({
  type: z.literal('CONTINUITY_CHECK'),
  projectId: z.string().min(1),
  nodeId: z.string().min(1),
});

export const TriggerNextChapterSchema = z.object({
  type: z.literal('TRIGGER_NEXT_CHAPTER'),
  projectId: z.string().min(1),
});

export const ReconcileSweepSchema = z.object({
  type: z.literal('RECONCILE_SWEEP'),
});

export const FinalReviewSchema = z.object({
  type: z.literal('FINAL_REVIEW'),
  projectId: z.string().min(1),
});

export const RefineIssueSchema = z.object({
  type: z.literal('REFINE_ISSUE'),
  repoOwner: z.string().min(1),
  repoName: z.string().min(1),
  issueNumber: z.number().int().positive(),
});

export const EditIssueSchema = z.object({
  type: z.literal('EDIT_ISSUE'),
  repoOwner: z.string().min(1),
  repoName: z.string().min(1),
  issueNumber: z.number().int().positive(),
});

export const ReviewEditSchema = z.object({
  type: z.literal('REVIEW_EDIT'),
  repoOwner: z.string().min(1),
  repoName: z.string().min(1),
  issueNumber: z.number().int().positive(),
  prNumber: z.number().int().positive(),
  branchName: z.string().min(1),
});

export const ReviseEditSchema = z.object({
  type: z.literal('REVISE_EDIT'),
  repoOwner: z.string().min(1),
  repoName: z.string().min(1),
  issueNumber: z.number().int().positive(),
  prNumber: z.number().int().positive(),
  branchName: z.string().min(1),
  reviewComments: z.string(),
  revisionRound: z.number().int().positive(),
});

export const MergeEditSchema = z.object({
  type: z.literal('MERGE_EDIT'),
  repoOwner: z.string().min(1),
  repoName: z.string().min(1),
  issueNumber: z.number().int().positive(),
  prNumber: z.number().int().positive(),
});

export const WorkItemSchema = z.discriminatedUnion('type', [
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
]);
