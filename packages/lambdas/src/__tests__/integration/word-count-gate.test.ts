/**
 * Integration test: Word count gate.
 *
 * Verifies that chapters with invalid word counts are rejected by the reconcile
 * handler and re-triggered for rewrite rather than proceeding to review.
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  const mockAws = await import('./helpers/mock-aws.js');
  const { mockGitHub } = await import('./helpers/mock-github.js');
  const { addToQueue } = await import('./helpers/queue.js');
  const { TEST_PROJECT_CONFIG, PROJECT_ID } = await import('./helpers/test-data.js');

  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: mockAws.MockProjectService,
    TaskGraphService: mockAws.MockTaskGraphService,
    AgentRunService: mockAws.MockAgentRunService,
    RepoLockService: mockAws.MockRepoLockService,
    TaskOutputService: mockAws.MockTaskOutputService,
    RateLimitService: mockAws.MockRateLimitService,
    createGitHubClient: vi.fn().mockReturnValue(mockGitHub),
    enqueue: vi.fn().mockImplementation(async (_url: string, item: unknown) => {
      addToQueue(item);
    }),
    validateProjectConfig: vi.fn().mockImplementation((data: Record<string, unknown>) => ({
      ...TEST_PROJECT_CONFIG,
      projectId: (data['projectId'] as string | undefined) ?? PROJECT_ID,
    })),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    launchECSTask: vi.fn().mockResolvedValue(
      'arn:aws:ecs:us-east-1:123456789:task/inttest/mock-task-id',
    ),
    getECSTaskStatus: vi.fn().mockResolvedValue({ status: 'STOPPED', exitCode: 0 }),
  };
});

import { store, resetStore } from './helpers/store.js';
import { resetQueue, pendingQueue } from './helpers/queue.js';
import { mockGitHub, resetMockGitHub, fileContents } from './helpers/mock-github.js';
import {
  PROJECT_ID,
  MOCK_SHORT_CHAPTER_CONTENT,
  MOCK_CHAPTER_CONTENT,
  BASE_ENV,
  makeProjectItem,
  makeTaskGraphItem,
  makeChapterNode,
} from './helpers/test-data.js';
import { dispatch } from './helpers/pipeline-runner.js';

const NODE_ID = 'node-chapter-1';

beforeAll(() => {
  for (const [key, value] of Object.entries(BASE_ENV)) {
    process.env[key] = value;
  }
});

beforeEach(() => {
  resetStore();
  resetQueue();
  resetMockGitHub();

  // Seed store
  store.projects.set(PROJECT_ID, makeProjectItem({ status: 'WRITING' }));
  const node = makeChapterNode(NODE_ID, 1);
  const graph = makeTaskGraphItem([node], { version: 2 });
  store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, graph]]));
  store.taskGraphLatestVersion.set(PROJECT_ID, 2);
});

describe('Word count gate', () => {
  it('re-enqueues TRIGGER_CHAPTER when word count is below minimum', async () => {
    // Set short chapter content (100 words, below reconcile's 270-word minimum)
    fileContents.set('manuscript/chapter-01.md', MOCK_SHORT_CHAPTER_CONTENT);

    // Trigger chapter: acquires lock, launches writer ECS, enqueues RECONCILE
    await dispatch({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    expect(pendingQueue).toHaveLength(1);
    const reconcileItem = pendingQueue[0] as { type: string };
    expect(reconcileItem.type).toBe('RECONCILE');

    // Reconcile: ECS stopped/0, but word count is invalid → re-enqueue TRIGGER_CHAPTER
    const reconcileWorkItem = pendingQueue.shift() as { type: string; projectId: string; runId: string };
    await dispatch(reconcileWorkItem as Parameters<typeof dispatch>[0]);

    expect(pendingQueue).toHaveLength(1);
    const retriggeredItem = pendingQueue[0] as { type: string };
    expect(retriggeredItem.type).toBe('TRIGGER_CHAPTER');
  });

  it('does NOT enqueue REVIEW_CHAPTER when word count fails', async () => {
    fileContents.set('manuscript/chapter-01.md', MOCK_SHORT_CHAPTER_CONTENT);

    await dispatch({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    const reconcileWorkItem = pendingQueue.shift() as Parameters<typeof dispatch>[0];
    await dispatch(reconcileWorkItem);

    const { enqueue } = await import('@auto-graph/core');
    const types = vi.mocked(enqueue).mock.calls.map(([, item]) => (item as { type: string }).type);
    expect(types).not.toContain('REVIEW_CHAPTER');
  });

  it('proceeds to REVIEW_CHAPTER when word count is valid', async () => {
    // Use valid chapter content (300 words)
    fileContents.set('manuscript/chapter-01.md', MOCK_CHAPTER_CONTENT);

    await dispatch({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    const reconcileWorkItem = pendingQueue.shift() as Parameters<typeof dispatch>[0];
    await dispatch(reconcileWorkItem);

    expect(pendingQueue).toHaveLength(1);
    const nextItem = pendingQueue[0] as { type: string };
    expect(nextItem.type).toBe('REVIEW_CHAPTER');
  });

  it('preserves the node ID in the re-triggered TRIGGER_CHAPTER work item', async () => {
    fileContents.set('manuscript/chapter-01.md', MOCK_SHORT_CHAPTER_CONTENT);

    await dispatch({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    const reconcileWorkItem = pendingQueue.shift() as Parameters<typeof dispatch>[0];
    await dispatch(reconcileWorkItem);

    const retriggered = pendingQueue[0] as { type: string; nodeId: string; chapterNumber: number };
    expect(retriggered.nodeId).toBe(NODE_ID);
    expect(retriggered.chapterNumber).toBe(1);
  });

  it('merge-chapter rejects under-count chapters with blocking comment', async () => {
    // For this test: simulate a MERGE_CHAPTER attempt with under-count content.
    // merge-chapter uses 20% tolerance: min=240, max=360 for target=300.
    // 100-word content still fails the 20% check (100 < 240).
    fileContents.set('manuscript/chapter-01.md', MOCK_SHORT_CHAPTER_CONTENT);

    // Seed node with PR number (as if writer and editor steps already ran)
    const node = makeChapterNode(NODE_ID, 1, {
      status: 'REVIEWING',
      revisionRound: 0,
      issueNumber: 101,
    });
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, makeTaskGraphItem([node])]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    // listPRReviews returns APPROVED — so only word count should block
    mockGitHub.listPRReviews.mockResolvedValue([
      {
        id: 1,
        state: 'APPROVED',
        body: 'Looks good!',
        submitted_at: '2024-01-01T00:00:00Z',
        user: { login: 'editor-bot' },
      },
    ]);

    await dispatch({
      type: 'MERGE_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      prNumber: 7,
    });

    // Should NOT have merged
    expect(mockGitHub.mergePR).not.toHaveBeenCalled();

    // Should have added a blocking comment
    expect(mockGitHub.addPRComment).toHaveBeenCalledOnce();
    const [, , commentBody] = mockGitHub.addPRComment.mock.calls[0]!;
    expect(commentBody).toContain('not ready');
  });
});
