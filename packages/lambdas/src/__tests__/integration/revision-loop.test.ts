/**
 * Integration test: Revision loop.
 *
 * Verifies that editorial rejection triggers REVISE_CHAPTER and that
 * subsequent approval leads to MERGE_CHAPTER.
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
import {
  mockGitHub,
  resetMockGitHub,
  fileContents,
  CHANGES_REQUESTED_REVIEW,
  APPROVED_REVIEW,
} from './helpers/mock-github.js';
import {
  PROJECT_ID,
  MOCK_CHAPTER_CONTENT,
  BASE_ENV,
  makeProjectItem,
  makeTaskGraphItem,
  makeChapterNode,
} from './helpers/test-data.js';
import { runAll } from './helpers/pipeline-runner.js';

const NODE_ID = 'node-chapter-1';

beforeAll(() => {
  for (const [key, value] of Object.entries(BASE_ENV)) {
    process.env[key] = value;
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  resetQueue();
  resetMockGitHub();

  fileContents.set('manuscript/chapter-01.md', MOCK_CHAPTER_CONTENT);

  // Seed store: project + task graph with one PENDING chapter
  store.projects.set(PROJECT_ID, makeProjectItem({ status: 'WRITING' }));
  const node = makeChapterNode(NODE_ID, 1);
  const graph = makeTaskGraphItem([node], { version: 2 });
  store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, graph]]));
  store.taskGraphLatestVersion.set(PROJECT_ID, 2);
});

describe('Revision loop', () => {
  it('triggers REVISE_CHAPTER when editor requests changes', async () => {
    // First editor review → CHANGES_REQUESTED; second → APPROVED
    mockGitHub.listPRReviews
      .mockResolvedValueOnce([CHANGES_REQUESTED_REVIEW])
      .mockResolvedValueOnce([APPROVED_REVIEW]);

    pendingQueue.push({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    await runAll();

    const { enqueue } = await import('@auto-graph/core');
    const types = vi.mocked(enqueue).mock.calls.map(([, item]) => (item as { type: string }).type);

    // Verify revision loop sequence
    expect(types).toContain('REVISE_CHAPTER');
    expect(types).toContain('MERGE_CHAPTER');

    // REVISE_CHAPTER should appear before MERGE_CHAPTER
    const reviseIdx = types.indexOf('REVISE_CHAPTER');
    const mergeIdx = types.indexOf('MERGE_CHAPTER');
    expect(reviseIdx).toBeLessThan(mergeIdx);
  });

  it('enqueues REVISE_CHAPTER with revisionRound=1 on first rejection', async () => {
    mockGitHub.listPRReviews
      .mockResolvedValueOnce([CHANGES_REQUESTED_REVIEW])
      .mockResolvedValueOnce([APPROVED_REVIEW]);

    pendingQueue.push({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    await runAll();

    const { enqueue } = await import('@auto-graph/core');
    const reviseCall = vi.mocked(enqueue).mock.calls.find(
      ([, item]) => (item as { type: string }).type === 'REVISE_CHAPTER',
    );
    expect(reviseCall).toBeDefined();
    const reviseItem = reviseCall![1] as { type: string; revisionRound: number; reviewComments: string };
    expect(reviseItem.revisionRound).toBe(1);
    expect(reviseItem.reviewComments).toBe(CHANGES_REQUESTED_REVIEW.body);
  });

  it('updates node revisionRound after reviser launches', async () => {
    mockGitHub.listPRReviews
      .mockResolvedValueOnce([CHANGES_REQUESTED_REVIEW])
      .mockResolvedValueOnce([APPROVED_REVIEW]);

    pendingQueue.push({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    await runAll();

    const graph = store.taskGraphsByProjectVersion.get(PROJECT_ID)?.get(2);
    const node = graph?.nodes.find((n) => n.nodeId === NODE_ID);
    expect(node).toBeDefined();
    // After merge, node status is MERGED and revisionRound reflects the revision
    expect(node!.status).toBe('MERGED');
    expect(node!.revisionRound).toBeGreaterThanOrEqual(1);
  });

  it('enqueues REVIEW_CHAPTER after revision completes', async () => {
    mockGitHub.listPRReviews
      .mockResolvedValueOnce([CHANGES_REQUESTED_REVIEW])
      .mockResolvedValueOnce([APPROVED_REVIEW]);

    pendingQueue.push({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    await runAll();

    const { enqueue } = await import('@auto-graph/core');
    const types = vi.mocked(enqueue).mock.calls.map(([, item]) => (item as { type: string }).type);

    // REVIEW_CHAPTER should appear twice: initial review + after revision
    const reviewCount = types.filter((t) => t === 'REVIEW_CHAPTER').length;
    expect(reviewCount).toBe(2);
  });

  it('supports two rejection rounds before final approval', async () => {
    mockGitHub.listPRReviews
      .mockResolvedValueOnce([CHANGES_REQUESTED_REVIEW])
      .mockResolvedValueOnce([CHANGES_REQUESTED_REVIEW])
      .mockResolvedValueOnce([APPROVED_REVIEW]);

    pendingQueue.push({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    await runAll();

    const { enqueue } = await import('@auto-graph/core');
    const types = vi.mocked(enqueue).mock.calls.map(([, item]) => (item as { type: string }).type);

    const reviseCalls = types.filter((t) => t === 'REVISE_CHAPTER');
    expect(reviseCalls).toHaveLength(2);

    // Should still end with MERGE
    expect(types).toContain('MERGE_CHAPTER');
  });
});
