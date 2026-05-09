/**
 * Integration test: Full pipeline flow from BOOTSTRAP_PROJECT to FINAL_REVIEW.
 *
 * This test simulates a complete 1-chapter pipeline run using in-memory mocks
 * for DynamoDB, SQS, ECS, and the GitHub API.
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mock @auto-graph/core with stateful in-memory implementations
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Mock ECS launcher — launchECSTask returns a fake ARN; getECSTaskStatus
// returns STOPPED/0 to simulate immediate successful task completion
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// After mocks are registered, import stateful helpers and pipeline runner
// ---------------------------------------------------------------------------
import { store, resetStore } from './helpers/store.js';
import { resetQueue, pendingQueue } from './helpers/queue.js';
import { mockGitHub, resetMockGitHub, fileContents } from './helpers/mock-github.js';
import {
  PROJECT_ID,
  MOCK_CHAPTER_CONTENT,
  SINGLE_CHAPTER_TASK_GRAPH_JSON,
  MOCK_CONTINUITY_STATE,
  BASE_ENV,
} from './helpers/test-data.js';
import { runAll, dispatch } from './helpers/pipeline-runner.js';

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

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

  // Seed GitHub file contents used by reconcile/handlers
  fileContents.set('notes/task-graph.json', SINGLE_CHAPTER_TASK_GRAPH_JSON);
  fileContents.set('manuscript/chapter-01.md', MOCK_CHAPTER_CONTENT);
  fileContents.set('notes/continuity-state.json', MOCK_CONTINUITY_STATE);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Full pipeline flow (1-chapter project)', () => {
  it('progresses from BOOTSTRAP_PROJECT to BOOTSTRAP_REPO', async () => {
    await dispatch({
      type: 'BOOTSTRAP_PROJECT',
      projectId: PROJECT_ID,
      issueNumber: 42,
      issueBody: 'title: The Test Novel\ngenre: Fantasy\nprojectType: NOVEL\ntargetWordCount: 300\nchapterCount: 1',
    });

    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('BOOTSTRAP_REPO');

    const project = store.projects.get(PROJECT_ID);
    expect(project).toBeDefined();
    expect(project!.repoName).toBe('the-test-novel');
  });

  it('progresses from BOOTSTRAP_REPO to GENERATE_OUTLINE', async () => {
    // Seed the project (as if BOOTSTRAP_PROJECT already ran)
    store.projects.set(PROJECT_ID, {
      projectId: PROJECT_ID,
      status: 'BOOTSTRAPPING',
      config: (await import('./helpers/test-data.js')).TEST_PROJECT_CONFIG,
      repoName: 'the-test-novel',
      repoUrl: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await dispatch({ type: 'BOOTSTRAP_REPO', projectId: PROJECT_ID, issueNumber: 1 });

    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { type: string }).type).toBe('GENERATE_OUTLINE');

    const project = store.projects.get(PROJECT_ID);
    expect(project!.repoUrl).toBe('https://github.com/test-org/the-test-novel');
  });

  it('runs the full pipeline end-to-end through CONTINUITY_AUDIT to FINAL_REVIEW', async () => {
    // Kick off from BOOTSTRAP_PROJECT
    pendingQueue.push({
      type: 'BOOTSTRAP_PROJECT',
      projectId: PROJECT_ID,
      issueNumber: 42,
      issueBody: 'title: The Test Novel\ngenre: Fantasy\nprojectType: NOVEL\ntargetWordCount: 300\nchapterCount: 1',
    });

    await runAll();

    // Verify final pipeline output
    expect(pendingQueue).toHaveLength(0);

    // Check that both CONTINUITY_AUDIT and FINAL_REVIEW were processed
    const { enqueue } = await import('@auto-graph/core');
    const allEnqueued = vi.mocked(enqueue).mock.calls.map(([, item]) => item);
    expect(allEnqueued.some((item: unknown) => (item as { type: string }).type === 'CONTINUITY_AUDIT')).toBe(true);
    expect(allEnqueued.some((item: unknown) => (item as { type: string }).type === 'FINAL_REVIEW')).toBe(true);

    // Verify DynamoDB state: project created
    const project = store.projects.get(PROJECT_ID);
    expect(project).toBeDefined();
    expect(project!.status).toBe('COMPLETE');

    // Task graph should have chapter 1 with MERGED status
    const latestVersion = store.taskGraphLatestVersion.get(PROJECT_ID);
    expect(latestVersion).toBeGreaterThanOrEqual(2); // version 1 = outliner placeholder, version 2+ = planner output

    const taskGraph = store.taskGraphsByProjectVersion.get(PROJECT_ID)?.get(latestVersion!);
    expect(taskGraph).toBeDefined();
    expect(taskGraph!.nodes).toHaveLength(1);

    const node = taskGraph!.nodes[0]!;
    expect(node.status).toBe('MERGED');
    expect(node.wordCount).toBe(300);
  });

  it('records the correct pipeline step sequence', async () => {
    pendingQueue.push({
      type: 'BOOTSTRAP_PROJECT',
      projectId: PROJECT_ID,
      issueNumber: 42,
      issueBody: 'title: The Test Novel\ngenre: Fantasy\nprojectType: NOVEL\ntargetWordCount: 300\nchapterCount: 1',
    });

    await runAll();

    const { enqueue } = await import('@auto-graph/core');
    const types = vi.mocked(enqueue).mock.calls.map(([, item]) => (item as { type: string }).type);

    // Verify the expected sequence of enqueued work items
    const expectedSequence = [
      'BOOTSTRAP_REPO',
      'GENERATE_OUTLINE',
      'RECONCILE', // outliner
      'PLAN_CHAPTERS',
      'RECONCILE', // planner
      'CREATE_ISSUES',
      'TRIGGER_CHAPTER',
      'RECONCILE', // writer
      'REVIEW_CHAPTER',
      'RECONCILE', // editor
      'MERGE_CHAPTER',
      'CONTINUITY_CHECK',
      'RECONCILE', // continuity-checker
      'TRIGGER_NEXT_CHAPTER',
      'CONTINUITY_AUDIT',
      'RECONCILE', // auditor
      'CONTINUITY_FIX',
      'RECONCILE', // fixer
      'FINAL_REVIEW',
    ];

    expect(types).toEqual(expectedSequence);
  });

  it('creates a GitHub repo during BOOTSTRAP_REPO', async () => {
    pendingQueue.push({
      type: 'BOOTSTRAP_PROJECT',
      projectId: PROJECT_ID,
      issueNumber: 42,
      issueBody: 'title: The Test Novel\ngenre: Fantasy\nprojectType: NOVEL\ntargetWordCount: 300\nchapterCount: 1',
    });

    await runAll();

    expect(mockGitHub.createRepo).toHaveBeenCalledOnce();
    expect(mockGitHub.createScaffold).toHaveBeenCalledOnce();
  });

  it('creates GitHub issues for each chapter during CREATE_ISSUES', async () => {
    pendingQueue.push({
      type: 'BOOTSTRAP_PROJECT',
      projectId: PROJECT_ID,
      issueNumber: 42,
      issueBody: 'title: The Test Novel\ngenre: Fantasy\nprojectType: NOVEL\ntargetWordCount: 300\nchapterCount: 1',
    });

    await runAll();

    expect(mockGitHub.createIssue).toHaveBeenCalledOnce();
    const [, title] = mockGitHub.createIssue.mock.calls[0]!;
    expect(title).toContain('Chapter 1');
  });

  it('merges the PR during MERGE_CHAPTER', async () => {
    pendingQueue.push({
      type: 'BOOTSTRAP_PROJECT',
      projectId: PROJECT_ID,
      issueNumber: 42,
      issueBody: 'title: The Test Novel\ngenre: Fantasy\nprojectType: NOVEL\ntargetWordCount: 300\nchapterCount: 1',
    });

    await runAll();

    expect(mockGitHub.mergePR).toHaveBeenCalledOnce();
    const [, prNumber, mergeMethod] = mockGitHub.mergePR.mock.calls[0]!;
    expect(prNumber).toBe(7);
    expect(mergeMethod).toBe('squash');
  });

  it('closes the chapter issue after merge', async () => {
    pendingQueue.push({
      type: 'BOOTSTRAP_PROJECT',
      projectId: PROJECT_ID,
      issueNumber: 42,
      issueBody: 'title: The Test Novel\ngenre: Fantasy\nprojectType: NOVEL\ntargetWordCount: 300\nchapterCount: 1',
    });

    await runAll();

    expect(mockGitHub.closeIssue).toHaveBeenCalledOnce();
  });
});
