/**
 * Integration test: Escalation when maxRevisionRounds is exceeded.
 *
 * Verifies that when a chapter exceeds the configured maxRevisionRounds limit,
 * the revise-chapter handler escalates the chapter by marking it as FAILED and
 * posting a comment on the PR.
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
} from './helpers/mock-github.js';
import {
  PROJECT_ID,
  MOCK_CHAPTER_CONTENT,
  BASE_ENV,
  TEST_PROJECT_CONFIG,
  makeProjectItem,
  makeTaskGraphItem,
  makeChapterNode,
} from './helpers/test-data.js';
import { dispatch, runAll } from './helpers/pipeline-runner.js';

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
  fileContents.set('manuscript/chapter-01.md', MOCK_CHAPTER_CONTENT);
});

describe('Escalation (maxRevisionRounds exceeded)', () => {
  it('escalates when revisionRound exceeds maxRevisionRounds', async () => {
    // maxRevisionRounds = 1, attempt round 2 → escalate
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, maxRevisionRounds: 1 },
      }),
    );

    const node = makeChapterNode(NODE_ID, 1, {
      status: 'REVISING',
      revisionRound: 1, // current revision round in node
    });
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, makeTaskGraphItem([node])]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    // Dispatch REVISE_CHAPTER with revisionRound=2 (exceeds maxRevisionRounds=1)
    await dispatch({
      type: 'REVISE_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      prNumber: 7,
      reviewComments: 'Still needs work.',
      revisionRound: 2,
    });

    // Should NOT have launched an ECS task
    const { launchECSTask } = await import('../../shared/index.js');
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();

    // Should NOT enqueue anything further
    expect(pendingQueue).toHaveLength(0);

    // Should have added a comment on the PR
    expect(mockGitHub.addPRComment).toHaveBeenCalledOnce();
    const [, , comment] = mockGitHub.addPRComment.mock.calls[0]!;
    expect(comment).toContain('exceeded the maximum revision rounds');

    // Node should be marked FAILED
    const graph = store.taskGraphsByProjectVersion.get(PROJECT_ID)?.get(2);
    const updatedNode = graph!.nodes.find((n) => n.nodeId === NODE_ID)!;
    expect(updatedNode.status).toBe('FAILED');

    // Project should be marked FAILED
    const project = store.projects.get(PROJECT_ID)!;
    expect(project.status).toBe('FAILED');
  });

  it('does NOT escalate when revisionRound equals maxRevisionRounds (inclusive)', async () => {
    // maxRevisionRounds = 2, attempt round 2 → allowed
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, maxRevisionRounds: 2 },
      }),
    );

    const node = makeChapterNode(NODE_ID, 1, {
      status: 'REVISING',
      revisionRound: 1,
    });
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, makeTaskGraphItem([node])]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({
      type: 'REVISE_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      prNumber: 7,
      reviewComments: 'Improve the pacing.',
      revisionRound: 2, // exactly at max → not exceeded
    });

    // Should have launched a reviser ECS task
    const { launchECSTask } = await import('../../shared/index.js');
    expect(vi.mocked(launchECSTask)).toHaveBeenCalledOnce();

    // Should NOT have added an escalation comment
    expect(mockGitHub.addPRComment).not.toHaveBeenCalled();

    // Should enqueue RECONCILE for the reviser
    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('RECONCILE');
  });

  it('triggers escalation via the full pipeline when all reviews reject', async () => {
    // Use maxRevisionRounds=1 so after 2 rejections, escalation occurs
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, maxRevisionRounds: 1 },
      }),
    );
    const node = makeChapterNode(NODE_ID, 1);
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, makeTaskGraphItem([node])]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    // Both reviews return CHANGES_REQUESTED
    mockGitHub.listPRReviews.mockResolvedValue([CHANGES_REQUESTED_REVIEW]);

    pendingQueue.push({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      chapterNumber: 1,
    });

    // Run pipeline — it should escalate and stop (no more items enqueued)
    await runAll();

    // Verify escalation happened
    expect(mockGitHub.addPRComment).toHaveBeenCalledWith(
      expect.anything(),
      7,
      expect.stringContaining('exceeded the maximum revision rounds'),
    );

    // Project should be in FAILED state
    const project = store.projects.get(PROJECT_ID)!;
    expect(project.status).toBe('FAILED');

    // Node should be FAILED
    const latestVersion = store.taskGraphLatestVersion.get(PROJECT_ID)!;
    const graph = store.taskGraphsByProjectVersion.get(PROJECT_ID)?.get(latestVersion);
    const failedNode = graph!.nodes.find((n) => n.nodeId === NODE_ID);
    expect(failedNode?.status).toBe('FAILED');
  });

  it('adds the chapter number to the escalation comment', async () => {
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, maxRevisionRounds: 0 },
      }),
    );

    const node = makeChapterNode(NODE_ID, 5, { status: 'REVISING' }); // chapter 5
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, makeTaskGraphItem([node])]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    await dispatch({
      type: 'REVISE_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: NODE_ID,
      prNumber: 11,
      reviewComments: 'Not good enough.',
      revisionRound: 1,
    });

    const [, , comment] = mockGitHub.addPRComment.mock.calls[0]!;
    expect(comment).toContain('Chapter 5');
  });
});
