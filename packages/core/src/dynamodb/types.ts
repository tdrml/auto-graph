import type { ProjectConfig } from '../config/index.js';

// ---------------------------------------------------------------------------
// Projects table
// ---------------------------------------------------------------------------

export type ProjectStatus =
  | 'BOOTSTRAPPING'
  | 'OUTLINING'
  | 'PLANNING'
  | 'WRITING'
  | 'REVIEWING'
  | 'COMPLETE'
  | 'FAILED';

export interface ProjectItem {
  projectId: string;
  status: ProjectStatus;
  config: ProjectConfig;
  repoName: string;
  repoUrl: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  totalWordCount?: number;
  chapterCount?: number;
}

// ---------------------------------------------------------------------------
// TaskGraphs table
// ---------------------------------------------------------------------------

export type TaskNodeStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'WRITING'
  | 'REVIEWING'
  | 'REVISING'
  | 'MERGED'
  | 'FAILED';

export interface TaskNode {
  nodeId: string;
  chapterNumber: number;
  title: string;
  status: TaskNodeStatus;
  assignedRunId?: string;
  issueNumber?: number;
  wordCount?: number;
  continuityState?: string;
  dependencies: string[];
  revisionRound: number;
}

export interface TaskGraphEdge {
  from: string;
  to: string;
}

export interface TaskGraphItem {
  projectId: string;
  version: number;
  nodes: TaskNode[];
  edges: TaskGraphEdge[];
  createdAt: string;
}

// ---------------------------------------------------------------------------
// AgentRuns table
// ---------------------------------------------------------------------------

export type WorkerType =
  | 'outliner'
  | 'planner'
  | 'writer'
  | 'editor'
  | 'reviser'
  | 'continuity-checker'
  | 'refiner'
  | 'issue-editor'
  | 'edit-reviewer'
  | 'edit-reviser';

export type AgentRunStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'TIMED_OUT';

export interface AgentRunItem {
  runId: string;
  projectId: string;
  taskArn: string;
  workerType: WorkerType;
  nodeId?: string;
  status: AgentRunStatus;
  startedAt: string;
  completedAt?: string;
  exitCode?: number;
  errorMessage?: string;
}

// ---------------------------------------------------------------------------
// TaskOutputs table
// ---------------------------------------------------------------------------

export type OutputType = 'input' | 'output' | 'system-prompt';

export interface TaskOutputItem {
  runId: string;
  outputType: OutputType;
  projectId: string;
  content: string;
  contentLength: number;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// RepoLocks table
// ---------------------------------------------------------------------------

export interface RepoLockItem {
  repoName: string;
  lockHolder: string;
  acquiredAt: string;
  ttl: number;
}
