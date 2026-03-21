import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    AgentRunService: vi.fn(),
    ProjectService: vi.fn(),
    TaskGraphService: vi.fn(),
    RateLimitService: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import { AgentRunService, ProjectService, ProjectType, TaskGraphService, RateLimitService, enqueue } from '@auto-graph/core';
import type { AgentRunItem, ProjectItem, TaskGraphItem, TaskNode } from '@auto-graph/core';
import { handler } from '../reconcile-enqueuer.js';

const baseEnv = {
  AWS_REGION: 'us-east-1',
  DYNAMODB_TABLE_PREFIX: 'test',
  SQS_QUEUE_URL_PREFIX: 'https://sqs.us-east-1.amazonaws.com/123/test.fifo',
  ECS_CLUSTER_ARN: 'arn:aws:ecs:us-east-1:123:cluster/test',
  ECS_SUBNETS: 'subnet-abc',
  ECS_SECURITY_GROUPS: 'sg-abc',
  GITHUB_TOKEN: 'ghp_test',
  GITHUB_ORG: 'test-org',
  ORCHESTRATION_REPO: 'orchestration-repo',
  LOG_LEVEL: 'info',
};

function makeAgentRunItem(overrides: Partial<AgentRunItem> = {}): AgentRunItem {
  return {
    runId: 'run-stalled-1',
    projectId: 'proj-123',
    taskArn: 'arn:aws:ecs:us-east-1:123:task/test/stalled-task',
    workerType: 'writer',
    nodeId: 'node-1',
    status: 'RUNNING',
    startedAt: new Date(Date.now() - 35 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectItem> = {}): ProjectItem {
  return {
    projectId: 'proj-123',
    status: 'WRITING',
    config: {
      projectId: 'proj-123',
      projectType: ProjectType.NOVEL,
      title: 'Test Book',
      author: 'Quinn Halbrook',
      premise: 'A test premise',
      genre: 'Fiction',
      targetWordCount: 100000,
      chapterCount: 10,
      style: { voice: 'third-person', tense: 'past' as const, pov: 'third-limited' as const },
      maxRevisionRounds: 3,
      concurrencyLimit: 3,
    },
    repoName: 'test-book',
    repoUrl: 'https://github.com/test/test-book',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeNode(overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    nodeId: 'node-1',
    chapterNumber: 1,
    title: 'Chapter 1',
    status: 'PENDING',
    dependencies: [],
    revisionRound: 0,
    ...overrides,
  };
}

function makeTaskGraph(nodes: TaskNode[]): TaskGraphItem {
  return {
    projectId: 'proj-123',
    version: 1,
    nodes,
    edges: [],
    createdAt: '2024-01-01T00:00:00.000Z',
  };
}

let mockAgentRunServiceMethods: {
  listStalled: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  listByProject: ReturnType<typeof vi.fn>;
};

let mockProjectServiceMethods: {
  listActive: ReturnType<typeof vi.fn>;
};

let mockTaskGraphServiceMethods: {
  getLatest: ReturnType<typeof vi.fn>;
};

let mockRateLimitServiceMethods: {
  isActive: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockAgentRunServiceMethods = {
    listStalled: vi.fn().mockResolvedValue([]),
    get: vi.fn().mockResolvedValue(undefined),
    listByProject: vi.fn().mockResolvedValue([]),
  };
  mockProjectServiceMethods = {
    listActive: vi.fn().mockResolvedValue([]),
  };
  mockTaskGraphServiceMethods = {
    getLatest: vi.fn().mockResolvedValue(undefined),
  };
  mockRateLimitServiceMethods = {
    isActive: vi.fn().mockResolvedValue(false),
  };

  vi.mocked(AgentRunService).mockImplementation(() => mockAgentRunServiceMethods as never);
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphServiceMethods as never);
  vi.mocked(RateLimitService).mockImplementation(() => mockRateLimitServiceMethods as never);
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Sweep 1: Stalled runs (existing behavior)
// ---------------------------------------------------------------------------

describe('reconcile-enqueuer — stalled runs sweep', () => {
  it('does not enqueue anything when no stalled runs exist', async () => {
    await handler(undefined);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('calls listStalled once', async () => {
    await handler(undefined);
    expect(mockAgentRunServiceMethods.listStalled).toHaveBeenCalledOnce();
  });

  it('enqueues a RECONCILE work item for each stalled run', async () => {
    const stalledRuns = [
      makeAgentRunItem({ runId: 'run-1', projectId: 'proj-a' }),
      makeAgentRunItem({ runId: 'run-2', projectId: 'proj-b' }),
      makeAgentRunItem({ runId: 'run-3', projectId: 'proj-a' }),
    ];
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce(stalledRuns);

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(3);
  });

  it('enqueues RECONCILE with the correct projectId and runId', async () => {
    const stalledRun = makeAgentRunItem({ runId: 'run-stalled-99', projectId: 'proj-xyz' });
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce([stalledRun]);

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [queueUrl, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(queueUrl).toBe(baseEnv.SQS_QUEUE_URL_PREFIX);
    expect(workItem).toEqual({
      type: 'RECONCILE',
      projectId: 'proj-xyz',
      runId: 'run-stalled-99',
    });
  });

  it('enqueues all stalled runs even when multiple projects are involved', async () => {
    const stalledRuns = [
      makeAgentRunItem({ runId: 'run-1', projectId: 'proj-a', workerType: 'writer' }),
      makeAgentRunItem({ runId: 'run-2', projectId: 'proj-b', workerType: 'editor' }),
    ];
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce(stalledRuns);

    await handler(undefined);

    const enqueuedItems = vi.mocked(enqueue).mock.calls.map(([, item]) => item);
    expect(enqueuedItems).toContainEqual({ type: 'RECONCILE', projectId: 'proj-a', runId: 'run-1' });
    expect(enqueuedItems).toContainEqual({ type: 'RECONCILE', projectId: 'proj-b', runId: 'run-2' });
  });

  it('completes without error when listStalled returns many runs', async () => {
    const stalledRuns = Array.from({ length: 10 }, (_, i) =>
      makeAgentRunItem({ runId: `run-${i}`, projectId: `proj-${i}` }),
    );
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce(stalledRuns);

    await expect(handler(undefined)).resolves.toBeUndefined();

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(10);
  });
});

// ---------------------------------------------------------------------------
// Sweep 2: Stalled nodes heartbeat
// ---------------------------------------------------------------------------

describe('reconcile-enqueuer — stalled nodes heartbeat', () => {
  it('skips heartbeat when no active projects exist', async () => {
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([]);

    await handler(undefined);

    expect(mockTaskGraphServiceMethods.getLatest).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('skips nodes in PENDING or MERGED status', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'PENDING' }),
        makeNode({ nodeId: 'n2', status: 'MERGED' }),
      ]),
    );

    await handler(undefined);

    expect(mockAgentRunServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('skips nodes whose agent run is still RUNNING', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'WRITING', assignedRunId: 'run-1' }),
      ]),
    );
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRunItem({ runId: 'run-1', status: 'RUNNING' }),
    );

    await handler(undefined);

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('skips nodes whose agent run completed recently (<15 min ago)', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'WRITING', assignedRunId: 'run-1' }),
      ]),
    );
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRunItem({
        runId: 'run-1',
        status: 'SUCCEEDED',
        completedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(), // 5 min ago
      }),
    );

    await handler(undefined);

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('re-enqueues RECONCILE for node stuck in WRITING with completed run >15 min ago', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'WRITING', assignedRunId: 'run-1' }),
      ]),
    );
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRunItem({
        runId: 'run-1',
        projectId: 'proj-123',
        status: 'SUCCEEDED',
        completedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(), // 20 min ago
      }),
    );

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, workItem, options] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toEqual({
      type: 'RECONCILE',
      projectId: 'proj-123',
      runId: 'run-1',
    });
    expect(options?.deduplicationId).toMatch(/^heartbeat-n1-\d+$/);
  });

  it('re-enqueues RECONCILE for node stuck in REVIEWING with FAILED run', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'REVIEWING', assignedRunId: 'run-1' }),
      ]),
    );
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRunItem({
        runId: 'run-1',
        projectId: 'proj-123',
        status: 'FAILED',
        completedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      }),
    );

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toEqual({
      type: 'RECONCILE',
      projectId: 'proj-123',
      runId: 'run-1',
    });
  });

  it('re-enqueues RECONCILE for node stuck in REVISING', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'REVISING', assignedRunId: 'run-1' }),
      ]),
    );
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRunItem({
        runId: 'run-1',
        projectId: 'proj-123',
        status: 'SUCCEEDED',
        completedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      }),
    );

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
  });

  it('handles multiple stalled nodes across multiple projects', async () => {
    const projectA = makeProject({ projectId: 'proj-a' });
    const projectB = makeProject({ projectId: 'proj-b' });
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([projectA, projectB]);

    const completedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();

    mockTaskGraphServiceMethods.getLatest
      .mockResolvedValueOnce(
        makeTaskGraph([
          makeNode({ nodeId: 'n1', status: 'WRITING', assignedRunId: 'run-a1' }),
          makeNode({ nodeId: 'n2', status: 'MERGED' }), // should be skipped
        ]),
      )
      .mockResolvedValueOnce(
        makeTaskGraph([
          makeNode({ nodeId: 'n3', status: 'REVIEWING', assignedRunId: 'run-b1' }),
        ]),
      );

    mockAgentRunServiceMethods.get
      .mockResolvedValueOnce(
        makeAgentRunItem({ runId: 'run-a1', projectId: 'proj-a', status: 'SUCCEEDED', completedAt }),
      )
      .mockResolvedValueOnce(
        makeAgentRunItem({ runId: 'run-b1', projectId: 'proj-b', status: 'SUCCEEDED', completedAt }),
      );

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(2);
    const enqueuedItems = vi.mocked(enqueue).mock.calls.map(([, item]) => item);
    expect(enqueuedItems).toContainEqual({ type: 'RECONCILE', projectId: 'proj-a', runId: 'run-a1' });
    expect(enqueuedItems).toContainEqual({ type: 'RECONCILE', projectId: 'proj-b', runId: 'run-b1' });
  });

  it('skips nodes without assignedRunId', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'WRITING' }), // no assignedRunId
      ]),
    );

    await handler(undefined);

    expect(mockAgentRunServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('skips when task graph not found for a project', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    await handler(undefined);

    expect(mockAgentRunServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('uses time-bucketed dedup IDs to prevent duplicate re-triggers', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'node-abc', status: 'WRITING', assignedRunId: 'run-1' }),
      ]),
    );
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRunItem({
        runId: 'run-1',
        status: 'SUCCEEDED',
        completedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      }),
    );

    await handler(undefined);

    const [, , options] = vi.mocked(enqueue).mock.calls[0]!;
    const expectedBucket = Math.floor(Date.now() / (15 * 60 * 1000));
    expect(options?.deduplicationId).toBe(`heartbeat-node-abc-${expectedBucket}`);
  });
});

// ---------------------------------------------------------------------------
// Sweep 3: Stalled projects
// ---------------------------------------------------------------------------

describe('reconcile-enqueuer — stalled projects sweep', () => {
  const twentyMinAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  it('skips when rate-limit circuit breaker is active', async () => {
    mockRateLimitServiceMethods.isActive.mockResolvedValueOnce(true);
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([makeNode({ status: 'PENDING' })]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([
      makeAgentRunItem({ status: 'SUCCEEDED', completedAt: twentyMinAgo }),
    ]);

    await handler(undefined);

    // Sweep 3 should not enqueue TRIGGER_NEXT_CHAPTER
    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(0);
  });

  it('skips when project has RUNNING agent runs', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([makeNode({ status: 'PENDING' })]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([
      makeAgentRunItem({ status: 'RUNNING' }),
    ]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(0);
  });

  it('skips when project has PENDING agent runs', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([makeNode({ status: 'PENDING' })]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([
      makeAgentRunItem({ status: 'PENDING' }),
    ]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(0);
  });

  it('skips when project has RATE_LIMITED agent runs', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([makeNode({ status: 'PENDING' })]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([
      makeAgentRunItem({ status: 'RATE_LIMITED', completedAt: twentyMinAgo }),
    ]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(0);
  });

  it('skips when last agent run completed less than 15 minutes ago', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([makeNode({ status: 'PENDING' })]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([
      makeAgentRunItem({ status: 'SUCCEEDED', completedAt: fiveMinAgo }),
    ]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(0);
  });

  it('skips when project has no completed runs', async () => {
    const project = makeProject();
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([makeNode({ status: 'PENDING' })]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(0);
  });

  it('enqueues TRIGGER_NEXT_CHAPTER for stalled project', async () => {
    const project = makeProject({ projectId: 'proj-stalled' });
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([
        makeNode({ nodeId: 'n1', status: 'MERGED' }),
        makeNode({ nodeId: 'n2', status: 'PENDING', dependencies: ['n1'] }),
      ]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([
      makeAgentRunItem({ status: 'SUCCEEDED', completedAt: twentyMinAgo }),
    ]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(1);
    const [, workItem, options] = triggerCalls[0]!;
    expect(workItem).toEqual({
      type: 'TRIGGER_NEXT_CHAPTER',
      projectId: 'proj-stalled',
    });
    expect(options?.deduplicationId).toMatch(/^stalled-project-proj-stalled-\d+$/);
  });

  it('enqueues for multiple stalled projects', async () => {
    const projectA = makeProject({ projectId: 'proj-a' });
    const projectB = makeProject({ projectId: 'proj-b' });
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([projectA, projectB]);
    mockTaskGraphServiceMethods.getLatest
      .mockResolvedValueOnce(makeTaskGraph([makeNode({ status: 'PENDING' })]))
      .mockResolvedValueOnce(makeTaskGraph([makeNode({ status: 'PENDING' })]));
    mockAgentRunServiceMethods.listByProject
      .mockResolvedValueOnce([
        makeAgentRunItem({ status: 'SUCCEEDED', completedAt: twentyMinAgo }),
      ])
      .mockResolvedValueOnce([
        makeAgentRunItem({ status: 'SUCCEEDED', completedAt: twentyMinAgo }),
      ]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    expect(triggerCalls).toHaveLength(2);
    const projectIds = triggerCalls.map(
      ([, item]) => (item as { projectId: string }).projectId,
    );
    expect(projectIds).toContain('proj-a');
    expect(projectIds).toContain('proj-b');
  });

  it('uses time-bucketed dedup ID', async () => {
    const project = makeProject({ projectId: 'proj-xyz' });
    mockProjectServiceMethods.listActive.mockResolvedValueOnce([project]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(
      makeTaskGraph([makeNode({ status: 'PENDING' })]),
    );
    mockAgentRunServiceMethods.listByProject.mockResolvedValueOnce([
      makeAgentRunItem({ status: 'SUCCEEDED', completedAt: twentyMinAgo }),
    ]);

    await handler(undefined);

    const triggerCalls = vi.mocked(enqueue).mock.calls.filter(
      ([, item]) => (item as { type: string }).type === 'TRIGGER_NEXT_CHAPTER',
    );
    const [, , options] = triggerCalls[0]!;
    const expectedBucket = Math.floor(Date.now() / (15 * 60 * 1000));
    expect(options?.deduplicationId).toBe(`stalled-project-proj-xyz-${expectedBucket}`);
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('reconcile-enqueuer — error handling', () => {
  it('throws when listStalled fails', async () => {
    mockAgentRunServiceMethods.listStalled.mockRejectedValueOnce(new Error('DynamoDB scan failed'));

    await expect(handler(undefined)).rejects.toThrow('DynamoDB scan failed');
  });

  it('throws when enqueue fails', async () => {
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce([
      makeAgentRunItem(),
    ]);
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS send failed'));

    await expect(handler(undefined)).rejects.toThrow('SQS send failed');
  });
});
