/**
 * Integration test: Concurrency limit.
 *
 * Verifies that trigger-next-chapter respects concurrencyLimit and only
 * launches up to the configured number of simultaneous chapter writers.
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
import { resetMockGitHub } from './helpers/mock-github.js';
import {
  PROJECT_ID,
  BASE_ENV,
  TEST_PROJECT_CONFIG,
  makeProjectItem,
  makeTaskGraphItem,
  makeChapterNode,
} from './helpers/test-data.js';
import { dispatch } from './helpers/pipeline-runner.js';

beforeAll(() => {
  for (const [key, value] of Object.entries(BASE_ENV)) {
    process.env[key] = value;
  }
});

beforeEach(() => {
  resetStore();
  resetQueue();
  resetMockGitHub();
});

describe('Concurrency limit (trigger-next-chapter)', () => {
  it('triggers exactly concurrencyLimit chapters when all chapters are ready', async () => {
    // 3 independent chapters (no dependencies) — all immediately ready
    const nodes = [
      makeChapterNode('node-1', 1),
      makeChapterNode('node-2', 2),
      makeChapterNode('node-3', 3),
    ];

    // concurrencyLimit = 2 (from TEST_PROJECT_CONFIG)
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, concurrencyLimit: 2, chapterCount: 3 },
      }),
    );
    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[2, makeTaskGraphItem(nodes, { version: 2 })]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({ type: 'TRIGGER_NEXT_CHAPTER', projectId: PROJECT_ID });

    // Only 2 of the 3 chapters should be triggered
    const triggered = pendingQueue.filter(
      (item) => (item as { type: string }).type === 'TRIGGER_CHAPTER',
    );
    expect(triggered).toHaveLength(2);
  });

  it('triggers all available chapters when active count is below the limit', async () => {
    const nodes = [
      makeChapterNode('node-1', 1, { status: 'MERGED' }),  // already done
      makeChapterNode('node-2', 2, { status: 'WRITING' }), // 1 active slot consumed
      makeChapterNode('node-3', 3),                         // ready (no deps)
      makeChapterNode('node-4', 4),                         // ready (no deps)
    ];

    // concurrencyLimit=2, activeCount=1 → availableSlots=1
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, concurrencyLimit: 2, chapterCount: 4 },
      }),
    );
    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[2, makeTaskGraphItem(nodes, { version: 2 })]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({ type: 'TRIGGER_NEXT_CHAPTER', projectId: PROJECT_ID });

    const triggered = pendingQueue.filter(
      (item) => (item as { type: string }).type === 'TRIGGER_CHAPTER',
    );
    expect(triggered).toHaveLength(1);
  });

  it('does NOT trigger any chapters when the concurrency limit is saturated', async () => {
    // All slots taken: WRITING count equals concurrencyLimit
    const nodes = [
      makeChapterNode('node-1', 1, { status: 'WRITING' }),
      makeChapterNode('node-2', 2, { status: 'WRITING' }),
      makeChapterNode('node-3', 3),
    ];

    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, concurrencyLimit: 2, chapterCount: 3 },
      }),
    );
    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[2, makeTaskGraphItem(nodes, { version: 2 })]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({ type: 'TRIGGER_NEXT_CHAPTER', projectId: PROJECT_ID });

    const triggered = pendingQueue.filter(
      (item) => (item as { type: string }).type === 'TRIGGER_CHAPTER',
    );
    expect(triggered).toHaveLength(0);

    // No CONTINUITY_AUDIT either (there are still active chapters)
    const continuityAudit = pendingQueue.filter(
      (item) => (item as { type: string }).type === 'CONTINUITY_AUDIT',
    );
    expect(continuityAudit).toHaveLength(0);
  });

  it('enqueues CONTINUITY_AUDIT when no chapters are active and none are ready', async () => {
    // All chapters MERGED — pipeline is complete
    const nodes = [
      makeChapterNode('node-1', 1, { status: 'MERGED' }),
      makeChapterNode('node-2', 2, { status: 'MERGED', dependencies: ['node-1'] }),
    ];

    store.projects.set(PROJECT_ID, makeProjectItem({ config: { ...TEST_PROJECT_CONFIG, chapterCount: 2 } }));
    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[2, makeTaskGraphItem(nodes, { version: 2 })]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({ type: 'TRIGGER_NEXT_CHAPTER', projectId: PROJECT_ID });

    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('CONTINUITY_AUDIT');
  });

  it('only triggers ready chapters (those whose dependencies are MERGED)', async () => {
    // Chapter 2 depends on chapter 1, which is not yet MERGED
    const nodes = [
      makeChapterNode('node-1', 1, { status: 'WRITING' }), // active, not MERGED
      makeChapterNode('node-2', 2, { dependencies: ['node-1'] }),
      makeChapterNode('node-3', 3), // independent — ready
    ];

    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, concurrencyLimit: 3, chapterCount: 3 },
      }),
    );
    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[2, makeTaskGraphItem(nodes, { version: 2 })]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({ type: 'TRIGGER_NEXT_CHAPTER', projectId: PROJECT_ID });

    const triggered = pendingQueue.filter(
      (item) => (item as { type: string }).type === 'TRIGGER_CHAPTER',
    ) as Array<{ type: string; nodeId: string }>;

    // Only node-3 should be triggered (node-2 depends on unfinished node-1)
    expect(triggered).toHaveLength(1);
    expect(triggered[0]!.nodeId).toBe('node-3');
  });

  it('create-issues respects concurrencyLimit for the initial batch', async () => {
    // Simulate CREATE_ISSUES step with 3 independent chapters and concurrencyLimit=2
    const taskGraph = makeTaskGraphItem([
      makeChapterNode('node-1', 1),
      makeChapterNode('node-2', 2),
      makeChapterNode('node-3', 3),
    ]);
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, concurrencyLimit: 2, chapterCount: 3 },
        status: 'PLANNING',
      }),
    );
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, taskGraph]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({ type: 'CREATE_ISSUES', projectId: PROJECT_ID });

    const triggered = pendingQueue.filter(
      (item) => (item as { type: string }).type === 'TRIGGER_CHAPTER',
    );

    // All 3 chapters are ready (no deps), but concurrencyLimit=2 caps the first batch
    expect(triggered).toHaveLength(2);
  });
});
