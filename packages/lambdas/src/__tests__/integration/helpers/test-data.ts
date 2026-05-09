import type { ProjectItem, ProjectType, TaskGraphItem, TaskNode } from '@auto-graph/core';

export const PROJECT_ID = 'proj-integration-test-01';
export const REPO_NAME = 'the-test-novel';
export const REPO_URL = 'https://github.com/test-org/the-test-novel';

/**
 * Small word count so test content is manageable.
 * reconcile writer: min = floor(300 * 0.9) = 270, max = ceil(300 * 1.1) = 330
 * merge-chapter:    min = floor(300 * 0.8) = 240, max = floor(300 * 1.2) = 360
 */
export const TARGET_WORD_COUNT = 300;
export const CHAPTER_COUNT = 1;

export const TEST_PROJECT_CONFIG = {
  projectId: PROJECT_ID,
  projectType: 'NOVEL' as ProjectType,
  title: 'The Test Novel',
  author: 'Quinn Halbrook',
  premise: 'A hero embarks on a journey to save the world from ancient darkness.',
  genre: 'Fantasy',
  targetWordCount: TARGET_WORD_COUNT,
  chapterCount: CHAPTER_COUNT,
  style: {
    voice: 'literary and evocative',
    tense: 'past' as const,
    pov: 'third-limited' as const,
  },
  maxRevisionRounds: 3,
  concurrencyLimit: 2,
};

/** 300-word chapter content that passes both reconcile (10%) and merge-chapter (20%) tolerances. */
export const MOCK_CHAPTER_CONTENT = Array(300).fill('word').join(' ');

/** Under-word-count content: 100 words — fails reconcile's 270-word minimum. */
export const MOCK_SHORT_CHAPTER_CONTENT = Array(100).fill('word').join(' ');

/** Continuity state returned by the continuity-checker ECS task. */
export const MOCK_CONTINUITY_STATE = JSON.stringify({
  characters: [
    {
      name: 'Roland',
      aliases: ['The Gunslinger'],
      currentLocation: 'The Tower',
      status: 'alive',
      lastAppearanceChapter: 1,
      relationships: [],
    },
  ],
  timeline: [{ chapter: 1, event: 'Roland enters the desert' }],
  plotThreads: [{ name: 'The Dark Tower quest', status: 'ongoing' }],
  worldState: { weather: 'harsh desert', population: 'sparse' },
});

/** Valid YAML issue body that bootstrap-project can parse. */
export const MOCK_ISSUE_BODY = `title: The Test Novel
premise: A hero embarks on a journey to save the world from ancient darkness.
genre: Fantasy
projectType: NOVEL
targetWordCount: 300
chapterCount: 1
maxRevisionRounds: 3
concurrencyLimit: 2
style:
  voice: literary and evocative
  tense: past
  pov: third-limited`;

/** Task-graph JSON for a 1-chapter project (produced by planner ECS task). */
export const SINGLE_CHAPTER_TASK_GRAPH_JSON = JSON.stringify({
  chapterCount: 1,
  nodes: [{ chapterId: 'chapter-01', chapterNumber: 1, title: 'The Beginning', estimatedWordCount: 5000, dependencies: [], batchId: 'batch-1' }],
  batches: [{ batchId: 'batch-1', chapterIds: ['chapter-01'], prerequisiteBatches: [] }],
});

/** Task-graph JSON for a 3-chapter sequential project. */
export const THREE_CHAPTER_TASK_GRAPH_JSON = JSON.stringify({
  chapterCount: 3,
  nodes: [
    { chapterId: 'chapter-01', chapterNumber: 1, title: 'The Beginning', estimatedWordCount: 5000, dependencies: [], batchId: 'batch-1' },
    { chapterId: 'chapter-02', chapterNumber: 2, title: 'The Rising Action', estimatedWordCount: 5000, dependencies: ['chapter-01'], batchId: 'batch-2' },
    { chapterId: 'chapter-03', chapterNumber: 3, title: 'The Climax', estimatedWordCount: 5000, dependencies: ['chapter-02'], batchId: 'batch-3' },
  ],
  batches: [
    { batchId: 'batch-1', chapterIds: ['chapter-01'], prerequisiteBatches: [] },
    { batchId: 'batch-2', chapterIds: ['chapter-02'], prerequisiteBatches: ['batch-1'] },
    { batchId: 'batch-3', chapterIds: ['chapter-03'], prerequisiteBatches: ['batch-2'] },
  ],
});

/** Task-graph JSON for a 3-chapter project where all chapters are independent. */
export const THREE_INDEPENDENT_CHAPTERS_TASK_GRAPH_JSON = JSON.stringify({
  chapterCount: 3,
  nodes: [
    { chapterId: 'chapter-01', chapterNumber: 1, title: 'Part One', estimatedWordCount: 5000, dependencies: [], batchId: 'batch-1' },
    { chapterId: 'chapter-02', chapterNumber: 2, title: 'Part Two', estimatedWordCount: 5000, dependencies: [], batchId: 'batch-1' },
    { chapterId: 'chapter-03', chapterNumber: 3, title: 'Part Three', estimatedWordCount: 5000, dependencies: [], batchId: 'batch-1' },
  ],
  batches: [{ batchId: 'batch-1', chapterIds: ['chapter-01', 'chapter-02', 'chapter-03'], prerequisiteBatches: [] }],
});

/** Base environment variables required by all Lambda handlers. */
export const BASE_ENV: Record<string, string> = {
  AWS_REGION: 'us-east-1',
  DYNAMODB_TABLE_PREFIX: 'inttest',
  SQS_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/123456789/inttest',
  ECS_CLUSTER_ARN: 'arn:aws:ecs:us-east-1:123456789:cluster/inttest',
  ECS_SUBNETS: 'subnet-abc123',
  ECS_SECURITY_GROUPS: 'sg-abc123',
  GITHUB_TOKEN: 'ghp_test_token_integration',
  GITHUB_ORG: 'test-org',
  ORCHESTRATION_REPO: 'auto-graph-orchestration',
  LOG_LEVEL: 'error',
  OUTLINER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123456789:task-definition/outliner:1',
  PLANNER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123456789:task-definition/planner:1',
  WRITER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123456789:task-definition/writer:1',
  EDITOR_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123456789:task-definition/editor:1',
  REVISER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123456789:task-definition/reviser:1',
  CONTINUITY_CHECKER_TASK_DEF_ARN:
    'arn:aws:ecs:us-east-1:123456789:task-definition/continuity-checker:1',
  AUDITOR_TASK_DEF_ARN:
    'arn:aws:ecs:us-east-1:123456789:task-definition/auditor:1',
  FIXER_TASK_DEF_ARN:
    'arn:aws:ecs:us-east-1:123456789:task-definition/fixer:1',
};

/** Fake ECS task ARN returned by the mocked launchECSTask. */
export const MOCK_TASK_ARN = 'arn:aws:ecs:us-east-1:123456789:task/inttest/mock-task-id';

/** Build a seeded ProjectItem for the store. */
export function makeProjectItem(
  overrides: Partial<ProjectItem> = {},
): ProjectItem {
  const now = new Date().toISOString();
  return {
    projectId: PROJECT_ID,
    status: 'WRITING',
    config: TEST_PROJECT_CONFIG,
    repoName: REPO_NAME,
    repoUrl: REPO_URL,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** Build a seeded TaskGraphItem with chapter nodes for the store. */
export function makeTaskGraphItem(
  nodes: TaskNode[],
  overrides: Partial<TaskGraphItem> = {},
): TaskGraphItem {
  return {
    projectId: PROJECT_ID,
    version: 2,
    nodes,
    edges: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

/** Build a single chapter TaskNode. */
export function makeChapterNode(
  nodeId: string,
  chapterNumber: number,
  overrides: Partial<TaskNode> = {},
): TaskNode {
  return {
    nodeId,
    chapterNumber,
    title: `Chapter ${chapterNumber}`,
    status: 'PENDING',
    dependencies: [],
    revisionRound: 0,
    ...overrides,
  };
}
