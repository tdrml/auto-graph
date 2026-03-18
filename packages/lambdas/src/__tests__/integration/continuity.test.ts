/**
 * Integration test: Continuity state propagation.
 *
 * Verifies that:
 * 1. The continuity-checker's output is stored in the task graph node after
 *    reconcile processes a continuity-checker run.
 * 2. When the next chapter is triggered, the continuity state from the
 *    previously merged chapter is available in the task graph.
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
  APPROVED_REVIEW,
} from './helpers/mock-github.js';
import {
  PROJECT_ID,
  MOCK_CHAPTER_CONTENT,
  MOCK_CONTINUITY_STATE,
  BASE_ENV,
  TEST_PROJECT_CONFIG,
  makeProjectItem,
  makeTaskGraphItem,
  makeChapterNode,
  MOCK_TASK_ARN,
} from './helpers/test-data.js';
import { dispatch } from './helpers/pipeline-runner.js';
import { getECSTaskStatus } from '../../shared/index.js';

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
  fileContents.set('manuscript/chapter-02.md', MOCK_CHAPTER_CONTENT);
  fileContents.set('notes/continuity-state.json', MOCK_CONTINUITY_STATE);
});

describe('Continuity state propagation', () => {
  it('enqueues TRIGGER_NEXT_CHAPTER after continuity-checker reconcile (state stays in repo)', async () => {
    // Set up: chapter 1 node with MERGED status, an agent run for the continuity checker
    const node1 = makeChapterNode('node-1', 1, { status: 'MERGED', wordCount: 300 });
    const graph = makeTaskGraphItem([node1], { version: 2 });
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, graph]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);
    store.projects.set(PROJECT_ID, makeProjectItem({ status: 'WRITING' }));

    // Seed the agent run that the continuity-check handler created
    const runId = 'run-continuity-checker-1';
    store.agentRuns.set(runId, {
      runId,
      projectId: PROJECT_ID,
      taskArn: MOCK_TASK_ARN,
      workerType: 'continuity-checker',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    });

    // Process the RECONCILE work item for the continuity-checker run
    await dispatch({ type: 'RECONCILE', projectId: PROJECT_ID, runId });

    // Continuity state is NOT stored in the node — it stays in the repo.
    // Verify TRIGGER_NEXT_CHAPTER was enqueued.
    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('TRIGGER_NEXT_CHAPTER');

    // Node should NOT have continuityState set (it's in the repo now)
    const updatedGraph = store.taskGraphsByProjectVersion.get(PROJECT_ID)?.get(2);
    const updatedNode = updatedGraph?.nodes.find((n) => n.nodeId === 'node-1');
    expect(updatedNode).toBeDefined();
    expect(updatedNode!.continuityState).toBeUndefined();
  });

  it('does not store continuity state in the node (state lives in repo)', async () => {
    const node1 = makeChapterNode('node-1', 1, { status: 'MERGED' });
    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[2, makeTaskGraphItem([node1])]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);
    store.projects.set(PROJECT_ID, makeProjectItem());

    const runId = 'run-cc-2';
    store.agentRuns.set(runId, {
      runId,
      projectId: PROJECT_ID,
      taskArn: MOCK_TASK_ARN,
      workerType: 'continuity-checker',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    });

    await dispatch({ type: 'RECONCILE', projectId: PROJECT_ID, runId });

    const graph = store.taskGraphsByProjectVersion.get(PROJECT_ID)?.get(2);
    const node = graph!.nodes.find((n) => n.nodeId === 'node-1')!;

    // Continuity state should NOT be stored in the node — it stays in the repo
    expect(node.continuityState).toBeUndefined();
  });

  it('trigger-chapter reads continuity state from repo for chapter 2', async () => {
    // Set up a 2-chapter project where chapter 2 depends on chapter 1
    // Continuity state is in the repo file notes/continuity-state.json (already seeded in beforeEach)

    const node1 = makeChapterNode('node-1', 1, {
      status: 'MERGED',
    });
    const node2 = makeChapterNode('node-2', 2, {
      status: 'PENDING',
      dependencies: ['node-1'],
    });

    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[
        2,
        makeTaskGraphItem([node1, node2], {
          version: 2,
        }),
      ]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, chapterCount: 2, targetWordCount: 600 },
      }),
    );

    // Trigger chapter 2 — it should read continuity state from notes/continuity-state.json
    await dispatch({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: 'node-2',
      chapterNumber: 2,
    });

    // Chapter 2 should have been triggered (RECONCILE enqueued)
    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('RECONCILE');

    // Verify getFileContent was called for notes/continuity-state.json
    const fileContentCalls = mockGitHub.getFileContent.mock.calls;
    const continuityStateCalls = fileContentCalls.filter((args: unknown[]) => args[1] === 'notes/continuity-state.json');
    expect(continuityStateCalls).toHaveLength(1);

    // Node 2 should be in WRITING status (the writer was launched)
    const graph = store.taskGraphsByProjectVersion.get(PROJECT_ID)?.get(2);
    const updatedNode2 = graph!.nodes.find((n) => n.nodeId === 'node-2')!;
    expect(updatedNode2.status).toBe('WRITING');
  });

  it('passes empty continuity state for chapter 1 (no previous chapters)', async () => {
    const node1 = makeChapterNode('node-1', 1);
    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[2, makeTaskGraphItem([node1])]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);
    store.projects.set(PROJECT_ID, makeProjectItem());

    // Trigger chapter 1 — previous chapter does not exist
    await dispatch({
      type: 'TRIGGER_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: 'node-1',
      chapterNumber: 1,
    });

    // Should proceed without error; RECONCILE enqueued
    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('RECONCILE');
  });

  it('review-chapter reads continuity state from repo for the editor prompt', async () => {
    // Continuity state is in the repo file notes/continuity-state.json (already seeded in beforeEach)

    // Chapter 1 is MERGED; chapter 2 is in REVIEWING
    const node1 = makeChapterNode('node-1', 1, {
      status: 'MERGED',
    });
    const node2 = makeChapterNode('node-2', 2, {
      status: 'REVIEWING',
      dependencies: ['node-1'],
      assignedRunId: 'run-editor-ch2',
    });

    store.taskGraphsByProjectVersion.set(
      PROJECT_ID,
      new Map([[
        2,
        makeTaskGraphItem([node1, node2], { version: 2 }),
      ]]),
    );
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);
    store.projects.set(
      PROJECT_ID,
      makeProjectItem({
        config: { ...TEST_PROJECT_CONFIG, chapterCount: 2, targetWordCount: 600 },
      }),
    );

    // Seed mock GitHub for chapter 2 content
    fileContents.set('manuscript/chapter-02.md', MOCK_CHAPTER_CONTENT);
    mockGitHub.listPullRequests.mockResolvedValue([
      {
        number: 8,
        title: 'Chapter 02',
        body: null,
        state: 'open',
        html_url: 'https://github.com/test-org/the-test-novel/pull/8',
        head: { ref: 'chapter-02', sha: 'head-sha' },
        base: { ref: 'main', sha: 'base-sha' },
        merged: false,
        merged_at: null,
      },
    ]);
    mockGitHub.listPRReviews.mockResolvedValue([APPROVED_REVIEW]);

    // Trigger REVIEW_CHAPTER for chapter 2
    await dispatch({
      type: 'REVIEW_CHAPTER',
      projectId: PROJECT_ID,
      nodeId: 'node-2',
      prNumber: 8,
    });

    // Review chapter should launch an editor ECS task (RECONCILE enqueued)
    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('RECONCILE');

    // Verify that getFileContent was called for continuity state (chapter > 1)
    const fileContentCalls = mockGitHub.getFileContent.mock.calls;
    const stateCalls = fileContentCalls.filter(([, path]) => path === 'notes/continuity-state.json');
    expect(stateCalls).toHaveLength(1);
  });

  it('enqueues TRIGGER_NEXT_CHAPTER after continuity-checker completes', async () => {
    const node1 = makeChapterNode('node-1', 1, { status: 'MERGED' });
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, makeTaskGraphItem([node1])]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);
    store.projects.set(PROJECT_ID, makeProjectItem());

    const runId = 'run-cc-next';
    store.agentRuns.set(runId, {
      runId,
      projectId: PROJECT_ID,
      taskArn: MOCK_TASK_ARN,
      workerType: 'continuity-checker',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    });

    await dispatch({ type: 'RECONCILE', projectId: PROJECT_ID, runId });

    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('TRIGGER_NEXT_CHAPTER');
  });
});

describe('Auditor failure creates GitHub issue', () => {
  it('creates a GitHub issue and enqueues FINAL_REVIEW when auditor ECS task fails', async () => {
    // Override getECSTaskStatus to return a failure for this test
    vi.mocked(getECSTaskStatus).mockResolvedValueOnce({ status: 'STOPPED', exitCode: 1 });

    store.projects.set(PROJECT_ID, makeProjectItem({ status: 'WRITING' }));
    const node1 = makeChapterNode('node-1', 1, { status: 'MERGED' });
    store.taskGraphsByProjectVersion.set(PROJECT_ID, new Map([[2, makeTaskGraphItem([node1])]]));
    store.taskGraphLatestVersion.set(PROJECT_ID, 2);

    const runId = 'run-auditor-fail';
    store.agentRuns.set(runId, {
      runId,
      projectId: PROJECT_ID,
      taskArn: MOCK_TASK_ARN,
      workerType: 'auditor',
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    });

    await dispatch({ type: 'RECONCILE', projectId: PROJECT_ID, runId });

    // Should have created a GitHub issue for the failure
    expect(mockGitHub.createIssue).toHaveBeenCalledOnce();
    const [repo, title, body, labels] = mockGitHub.createIssue.mock.calls[0]!;
    expect(repo).toEqual({ owner: 'test-org', repo: 'the-test-novel' });
    expect(title).toContain('Continuity audit failed');
    expect(title).toContain(runId);
    expect(body).toContain('exit code `1`');
    expect(body).toContain(PROJECT_ID);
    expect(labels).toContain('audit-failure');
    expect(labels).toContain(`project:${PROJECT_ID}`);

    // Should still enqueue FINAL_REVIEW (feed-forward)
    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('FINAL_REVIEW');

    // Agent run should be marked FAILED
    const agentRun = store.agentRuns.get(runId)!;
    expect(agentRun.status).toBe('FAILED');
  });
});
