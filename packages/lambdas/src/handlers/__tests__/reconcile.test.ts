import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@aws-sdk/client-sfn', () => ({
  SFNClient: vi.fn().mockImplementation(() => ({ send: vi.fn().mockResolvedValue({}) })),
  StartExecutionCommand: vi.fn(),
}));

vi.mock('@aws-sdk/client-sns', () => ({
  SNSClient: vi.fn().mockImplementation(() => ({ send: vi.fn().mockResolvedValue({}) })),
  PublishCommand: vi.fn(),
}));

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    TaskGraphService: vi.fn(),
    AgentRunService: vi.fn(),
    RepoLockService: vi.fn(),
    RateLimitService: vi.fn(),
    createGitHubClient: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
    validateWordCount: vi.fn().mockReturnValue({ valid: true, wordCount: 3600, deviation: 0 }),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    getECSTaskStatus: vi.fn().mockResolvedValue({ status: 'STOPPED', exitCode: 0 }),
  };
});

import {
  ProjectService,
  TaskGraphService,
  AgentRunService,
  RepoLockService,
  RateLimitService,
  createGitHubClient,
  enqueue,
  validateWordCount,
  ProjectType,
} from '@auto-graph/core';
import { getECSTaskStatus } from '../../shared/index.js';
import { SFNClient } from '@aws-sdk/client-sfn';
import { SNSClient } from '@aws-sdk/client-sns';
import { handler } from '../reconcile.js';

const baseEnv = {
  AWS_REGION: 'us-east-1',
  DYNAMODB_TABLE_PREFIX: 'test',
  SQS_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/123/test.fifo',
  ECS_CLUSTER_ARN: 'arn:aws:ecs:us-east-1:123:cluster/test',
  ECS_SUBNETS: 'subnet-abc',
  ECS_SECURITY_GROUPS: 'sg-abc',
  GITHUB_TOKEN: 'ghp_test',
  GITHUB_ORG: 'test-org',
  ORCHESTRATION_REPO: 'orchestration-repo',
  LOG_LEVEL: 'info',
  RATE_LIMIT_WAITER_ARN: 'arn:aws:states:us-east-1:123:stateMachine:test-rate-limit-waiter',
  ALERTS_TOPIC_ARN: 'arn:aws:sns:us-east-1:123:test-rate-limit-alerts',
};

const validProject = {
  projectId: 'proj-123',
  status: 'WRITING' as const,
  repoName: 'the-dark-tower',
  repoUrl: 'https://github.com/test-org/the-dark-tower',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  config: {
    projectId: 'proj-123',
    projectType: ProjectType.NOVEL,
    title: 'The Dark Tower',
    premise: 'A gunslinger pursues the Man in Black across a desert.',
    genre: 'Dark Fantasy',
    targetWordCount: 90000,
    chapterCount: 3,
    style: { voice: 'sparse and mythic', tense: 'past' as const, pov: 'third-limited' as const },
    maxRevisionRounds: 5,
    concurrencyLimit: 3,
  },
};

const validTaskGraph = {
  projectId: 'proj-123',
  version: 1,
  nodes: [
    {
      nodeId: 'node-1',
      chapterNumber: 1,
      title: 'The Gunslinger',
      status: 'WRITING' as const,
      issueNumber: 42,
      dependencies: [],
      revisionRound: 0,
    },
    {
      nodeId: 'node-2',
      chapterNumber: 2,
      title: 'The Drawing',
      status: 'PENDING' as const,
      issueNumber: 43,
      dependencies: ['node-1'],
      revisionRound: 0,
    },
  ],
  edges: [{ from: 'node-1', to: 'node-2' }],
  createdAt: '2024-01-01T00:00:00.000Z',
};

function makeAgentRun(overrides: Partial<{
  runId: string;
  projectId: string;
  taskArn: string;
  workerType: string;
  nodeId: string | undefined;
  status: string;
  startedAt: string;
}> = {}) {
  return {
    runId: 'run-abc',
    projectId: 'proj-123',
    taskArn: 'arn:aws:ecs:us-east-1:123:task/test/task-abc',
    workerType: 'writer',
    nodeId: 'node-1',
    status: 'RUNNING',
    startedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeFileContent(content: string) {
  return { content: Buffer.from(content).toString('base64'), path: '', sha: 'abc', encoding: 'base64' };
}

function makeRecord(body: unknown, messageId = 'msg-1'): SQSRecord {
  return {
    messageId,
    receiptHandle: 'handle',
    body: JSON.stringify(body),
    attributes: {
      ApproximateReceiveCount: '1',
      SentTimestamp: '1000',
      SenderId: 'sender',
      ApproximateFirstReceiveTimestamp: '1000',
    },
    messageAttributes: {},
    md5OfBody: 'abc',
    eventSource: 'aws:sqs',
    eventSourceARN: 'arn:aws:sqs:us-east-1:123:queue',
    awsRegion: 'us-east-1',
  };
}

function makeEvent(records: SQSRecord[]): SQSEvent {
  return { Records: records };
}

let mockProjectServiceMethods: {
  get: ReturnType<typeof vi.fn>;
};
let mockTaskGraphServiceMethods: {
  getLatest: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  updateNodeStatus: ReturnType<typeof vi.fn>;
};
let mockAgentRunServiceMethods: {
  get: ReturnType<typeof vi.fn>;
  updateStatus: ReturnType<typeof vi.fn>;
  listByNodeId: ReturnType<typeof vi.fn>;
  listByProject: ReturnType<typeof vi.fn>;
};
let mockRepoLockServiceMethods: {
  release: ReturnType<typeof vi.fn>;
};
let mockRateLimitServiceMethods: {
  getBackoff: ReturnType<typeof vi.fn>;
  resetBackoff: ReturnType<typeof vi.fn>;
  tripBreaker: ReturnType<typeof vi.fn>;
};
let mockGitHubClientMethods: {
  getFileContent: ReturnType<typeof vi.fn>;
  listPullRequests: ReturnType<typeof vi.fn>;
  listPRReviews: ReturnType<typeof vi.fn>;
  listPRComments: ReturnType<typeof vi.fn>;
  addPRComment: ReturnType<typeof vi.fn>;
  createIssue: ReturnType<typeof vi.fn>;
};

const validPR = {
  number: 7,
  title: 'Chapter 01',
  body: null,
  state: 'open',
  html_url: 'https://github.com/test-org/the-dark-tower/pull/7',
  head: { ref: 'chapter-01', sha: 'abc' },
  base: { ref: 'main', sha: 'def' },
  merged: false,
  merged_at: null,
};

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockProjectServiceMethods = {
    get: vi.fn().mockResolvedValue(validProject),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockTaskGraphServiceMethods = {
    getLatest: vi.fn().mockResolvedValue(validTaskGraph),
    create: vi.fn().mockResolvedValue(undefined),
    updateNodeStatus: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphServiceMethods as never);

  mockAgentRunServiceMethods = {
    get: vi.fn().mockResolvedValue(makeAgentRun()),
    updateStatus: vi.fn().mockResolvedValue(undefined),
    listByNodeId: vi.fn().mockResolvedValue([]),
    listByProject: vi.fn().mockResolvedValue([]),
  };
  vi.mocked(AgentRunService).mockImplementation(() => mockAgentRunServiceMethods as never);

  mockRepoLockServiceMethods = {
    release: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(RepoLockService).mockImplementation(() => mockRepoLockServiceMethods as never);

  mockRateLimitServiceMethods = {
    getBackoff: vi.fn().mockResolvedValue(undefined),
    resetBackoff: vi.fn().mockResolvedValue(undefined),
    tripBreaker: vi.fn().mockResolvedValue({
      backoffUntil: new Date(Date.now() + 3600000).toISOString(),
      consecutiveFailures: 1,
      isFirstTrip: true,
      exhausted: false,
    }),
  };
  vi.mocked(RateLimitService).mockImplementation(() => mockRateLimitServiceMethods as never);

  mockGitHubClientMethods = {
    getFileContent: vi.fn().mockResolvedValue(makeFileContent('# Chapter content')),
    listPullRequests: vi.fn().mockResolvedValue([validPR]),
    listPRReviews: vi.fn().mockResolvedValue([
      { id: 1, state: 'APPROVED', body: 'Looks great!', submitted_at: '2024-01-01T00:00:00Z', user: { login: 'editor' } },
    ]),
    listPRComments: vi.fn().mockResolvedValue([]),
    addPRComment: vi.fn().mockResolvedValue(undefined),
    createIssue: vi.fn().mockResolvedValue({ number: 99, title: 'test', body: null, state: 'open', labels: [], html_url: '', created_at: '', updated_at: '' }),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubClientMethods as never);

  vi.mocked(getECSTaskStatus).mockResolvedValue({ status: 'STOPPED', exitCode: 0 });
  vi.mocked(enqueue).mockResolvedValue(undefined);
  vi.mocked(validateWordCount).mockReturnValue({ valid: true, wordCount: 3600, deviation: 0 });
});

// ---------------------------------------------------------------------------
// Polling — task still running
// ---------------------------------------------------------------------------

describe('RECONCILE — task still running', () => {
  it('does not re-enqueue when task is RUNNING (Step Functions handles polling)', async () => {
    vi.mocked(getECSTaskStatus).mockResolvedValueOnce({ status: 'RUNNING' });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event);

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('does not update agent run status when task is still running', async () => {
    vi.mocked(getECSTaskStatus).mockResolvedValueOnce({ status: 'RUNNING' });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockAgentRunServiceMethods.updateStatus).not.toHaveBeenCalled();
  });

  it('does not re-enqueue for PROVISIONING status', async () => {
    vi.mocked(getECSTaskStatus).mockResolvedValueOnce({ status: 'PROVISIONING' });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Failure path
// ---------------------------------------------------------------------------

describe('RECONCILE — task failure', () => {
  beforeEach(() => {
    vi.mocked(getECSTaskStatus).mockResolvedValue({ status: 'STOPPED', exitCode: 1 });
  });

  it('updates agent run to FAILED with exit code', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockAgentRunServiceMethods.updateStatus).toHaveBeenCalledOnce();
    const [runId, status, extras] = mockAgentRunServiceMethods.updateStatus.mock.calls[0]!;
    expect(runId).toBe('run-abc');
    expect(status).toBe('FAILED');
    expect(extras?.exitCode).toBe(1);
    expect(typeof extras?.errorMessage).toBe('string');
    expect(typeof extras?.completedAt).toBe('string');
  });

  it('releases the repo lock on failure', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockRepoLockServiceMethods.release).toHaveBeenCalledOnce();
    expect(mockRepoLockServiceMethods.release).toHaveBeenCalledWith('the-dark-tower');
  });

  it('updates the task graph node status to FAILED after max retries', async () => {
    // Exhaust retries: 4 FAILED runs > MAX_TRANSIENT_RETRIES (3)
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValueOnce([
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.updateNodeStatus).toHaveBeenCalledOnce();
    const [pid, version, nid, status] = mockTaskGraphServiceMethods.updateNodeStatus.mock.calls[0]!;
    expect(pid).toBe('proj-123');
    expect(version).toBe(1);
    expect(nid).toBe('node-1');
    expect(status).toBe('FAILED');
  });

  it('comments on the GitHub issue with failure details after max retries', async () => {
    // Exhaust retries
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValueOnce([
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockGitHubClientMethods.addPRComment).toHaveBeenCalledOnce();
    const [repoRef, issueNumber, body] = mockGitHubClientMethods.addPRComment.mock.calls[0]!;
    expect(repoRef).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });
    expect(issueNumber).toBe(42);
    expect(body).toContain('failed');
  });

  it('does not comment on issue when node has no issueNumber', async () => {
    const graphWithoutIssueNumber = {
      ...validTaskGraph,
      nodes: [{ ...validTaskGraph.nodes[0]!, issueNumber: undefined }],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(graphWithoutIssueNumber);
    // Exhaust retries so we reach the "Task Failed" comment path
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValueOnce([
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    // Only the "Task Failed" comment path, which checks issueNumber — should NOT have been called
    const failedCommentCalls = mockGitHubClientMethods.addPRComment.mock.calls.filter(
      (call: unknown[]) => typeof call[2] === 'string' && (call[2] as string).includes('Task Failed'),
    );
    expect(failedCommentCalls).toHaveLength(0);
  });

  it('does not update node or comment when agent run has no nodeId', async () => {
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(makeAgentRun({ nodeId: undefined }));

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
    expect(mockGitHubClientMethods.addPRComment).not.toHaveBeenCalled();
  });

  it('re-enqueues for retry on first transient failure', async () => {
    // First failure: listByNodeId returns 1 FAILED run (the one just marked)
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValueOnce([
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('TRIGGER_CHAPTER');
  });

  it('marks node FAILED after max transient retries exhausted', async () => {
    // 4 previous FAILED writer runs → exceeds MAX_TRANSIENT_RETRIES (3)
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValueOnce([
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.updateNodeStatus).toHaveBeenCalledOnce();
    const [,, , status] = mockTaskGraphServiceMethods.updateNodeStatus.mock.calls[0]!;
    expect(status).toBe('FAILED');
    // Should not re-enqueue
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('does not mark MERGED node as FAILED when continuity-checker fails (feed-forward)', async () => {
    const mergedGraph = {
      ...validTaskGraph,
      nodes: [
        { ...validTaskGraph.nodes[0]!, status: 'MERGED' as const },
        validTaskGraph.nodes[1]!,
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(mergedGraph);
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRun({ workerType: 'continuity-checker', nodeId: 'node-1' }),
    );

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
  });

  it('enqueues TRIGGER_NEXT_CHAPTER when continuity-checker fails on MERGED node', async () => {
    const mergedGraph = {
      ...validTaskGraph,
      nodes: [
        { ...validTaskGraph.nodes[0]!, status: 'MERGED' as const },
        validTaskGraph.nodes[1]!,
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(mergedGraph);
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRun({ workerType: 'continuity-checker', nodeId: 'node-1' }),
    );

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem).toEqual({ type: 'TRIGGER_NEXT_CHAPTER', projectId: 'proj-123' });
  });

  it('still comments on issue when feed-forward worker fails on MERGED node', async () => {
    const mergedGraph = {
      ...validTaskGraph,
      nodes: [
        { ...validTaskGraph.nodes[0]!, status: 'MERGED' as const },
        validTaskGraph.nodes[1]!,
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(mergedGraph);
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(
      makeAgentRun({ workerType: 'continuity-checker', nodeId: 'node-1' }),
    );

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockGitHubClientMethods.addPRComment).toHaveBeenCalledOnce();
    const [,, body] = mockGitHubClientMethods.addPRComment.mock.calls[0]!;
    expect(body).toContain('Node remains MERGED');
  });
});

// ---------------------------------------------------------------------------
// Success path — outliner
// ---------------------------------------------------------------------------

describe('RECONCILE — outliner success', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(
      makeAgentRun({ workerType: 'outliner', nodeId: undefined }),
    );
  });

  it('updates agent run to SUCCEEDED', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockAgentRunServiceMethods.updateStatus).toHaveBeenCalledOnce();
    const [, status] = mockAgentRunServiceMethods.updateStatus.mock.calls[0]!;
    expect(status).toBe('SUCCEEDED');
  });

  it('releases the repo lock', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockRepoLockServiceMethods.release).toHaveBeenCalledWith('the-dark-tower');
  });

  it('creates an initial task graph placeholder in DynamoDB', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.create).toHaveBeenCalledOnce();
    const [item] = mockTaskGraphServiceMethods.create.mock.calls[0]!;
    expect(item.projectId).toBe('proj-123');
    expect(item.version).toBe(1);
    expect(item.nodes).toEqual([]);
    expect(item.edges).toEqual([]);
  });

  it('enqueues PLAN_CHAPTERS', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem).toEqual({ type: 'PLAN_CHAPTERS', projectId: 'proj-123' });
  });
});

// ---------------------------------------------------------------------------
// Success path — planner
// ---------------------------------------------------------------------------

const taskGraphJson = JSON.stringify({
  chapterCount: 3,
  nodes: [
    { chapterId: 'chapter-01', chapterNumber: 1, title: 'The Gunslinger', estimatedWordCount: 30000, dependencies: [], batchId: 'batch-1' },
    { chapterId: 'chapter-02', chapterNumber: 2, title: 'The Drawing', estimatedWordCount: 30000, dependencies: ['chapter-01'], batchId: 'batch-2' },
    { chapterId: 'chapter-03', chapterNumber: 3, title: 'The Waste Lands', estimatedWordCount: 30000, dependencies: ['chapter-02'], batchId: 'batch-3' },
  ],
  batches: [
    { batchId: 'batch-1', chapterIds: ['chapter-01'], prerequisiteBatches: [] },
    { batchId: 'batch-2', chapterIds: ['chapter-02'], prerequisiteBatches: ['batch-1'] },
    { batchId: 'batch-3', chapterIds: ['chapter-03'], prerequisiteBatches: ['batch-2'] },
  ],
});

describe('RECONCILE — planner success', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(
      makeAgentRun({ workerType: 'planner', nodeId: undefined }),
    );
    mockGitHubClientMethods.getFileContent.mockResolvedValue(makeFileContent(taskGraphJson));
    // Return undefined for existing graph so version becomes 1
    mockTaskGraphServiceMethods.getLatest.mockResolvedValue(undefined);
  });

  it('fetches notes/task-graph.json from the repo', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'notes/task-graph.json',
      'main',
    );
  });

  it('creates full task graph nodes in DynamoDB', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.create).toHaveBeenCalledOnce();
    const [item] = mockTaskGraphServiceMethods.create.mock.calls[0]!;
    expect(item.projectId).toBe('proj-123');
    expect(item.nodes).toHaveLength(3);
    expect(item.nodes[0].chapterNumber).toBe(1);
    expect(item.nodes[0].title).toBe('The Gunslinger');
    expect(item.nodes[0].status).toBe('PENDING');
    expect(item.nodes[0].revisionRound).toBe(0);
    expect(item.edges).toHaveLength(2);
  });

  it('correctly maps chapterId dependencies to nodeIds', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [item] = mockTaskGraphServiceMethods.create.mock.calls[0]!;
    const chapter1Node = item.nodes.find((n: { chapterNumber: number }) => n.chapterNumber === 1);
    const chapter2Node = item.nodes.find((n: { chapterNumber: number }) => n.chapterNumber === 2);
    expect(chapter1Node.dependencies).toEqual([]);
    expect(chapter2Node.dependencies).toHaveLength(1);
    expect(chapter2Node.dependencies[0]).toBe(chapter1Node.nodeId);
  });

  it('increments version when existing task graph exists', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce({ ...validTaskGraph, version: 1 });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [item] = mockTaskGraphServiceMethods.create.mock.calls[0]!;
    expect(item.version).toBe(2);
  });

  it('enqueues CREATE_ISSUES', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem).toEqual({ type: 'CREATE_ISSUES', projectId: 'proj-123' });
  });
});

// ---------------------------------------------------------------------------
// Success path — writer (valid word count)
// ---------------------------------------------------------------------------

describe('RECONCILE — writer success (valid word count)', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(makeAgentRun({ workerType: 'writer', nodeId: 'node-1' }));
    vi.mocked(validateWordCount).mockReturnValue({ valid: true, wordCount: 3600, deviation: 0 });
  });

  it('finds PR by branch name chapter-01', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockGitHubClientMethods.listPullRequests).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'chapter-01',
    );
  });

  it('fetches chapter file content for word count validation', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'manuscript/chapter-01.md',
      'chapter-01',
    );
  });

  it('validates word count against target', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(validateWordCount)).toHaveBeenCalledOnce();
    const [, target] = vi.mocked(validateWordCount).mock.calls[0]!;
    // targetWordCount=90000, chapterCount=3 → 30000 per chapter, ±10%
    expect(target.min).toBe(27000);
    expect(target.max).toBe(33000);
  });

  it('enqueues REVIEW_CHAPTER when word count is valid', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVIEW_CHAPTER');
    if (enqueuedItem.type === 'REVIEW_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(7);
    }
  });

  // Regression: duplicate RECONCILEs for the same writer run once fired the
  // downstream enqueue six times within 10 s, spawning six editor ECS tasks
  // for a single chapter. The dedup ID keyed on the source runId collapses
  // the burst inside SQS FIFO's 5-minute window.
  it('enqueues REVIEW_CHAPTER with a dedup ID keyed on the source runId', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [, , options] = vi.mocked(enqueue).mock.calls[0]!;
    expect(options).toEqual({ deduplicationId: 'REVIEW_CHAPTER-run-abc' });
  });

  // Regression: a writer RECONCILE with no open PR for the branch (e.g. the
  // chapter merged outside MERGE_CHAPTER, or the PR was closed manually) used
  // to throw and poison the FIFO queue via Lambda's recursion-loop detector.
  // Treat empty PR list as a soft no-op for any node status.
  it('skips cleanly when no open PR for branch (stale RECONCILE)', async () => {
    mockGitHubClientMethods.listPullRequests.mockResolvedValueOnce([]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    const result = await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
    expect(mockGitHubClientMethods.getFileContent).not.toHaveBeenCalled();
    if (result && typeof result === 'object' && 'batchItemFailures' in result) {
      expect(result.batchItemFailures).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Success path — writer (invalid word count)
// ---------------------------------------------------------------------------

describe('RECONCILE — writer success (invalid word count)', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(makeAgentRun({ workerType: 'writer', nodeId: 'node-1' }));
    vi.mocked(validateWordCount).mockReturnValue({ valid: false, wordCount: 1000, deviation: -26000 });
  });

  it('re-enqueues TRIGGER_CHAPTER when word count is invalid and retries remain', async () => {
    // 0 previous writer runs → should retry
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValue([]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('TRIGGER_CHAPTER');
    if (enqueuedItem.type === 'TRIGGER_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.chapterNumber).toBe(1);
    }
  });

  it('accepts chapter after max word count retries reached', async () => {
    // 3 previous writer runs → should accept and proceed to review
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValue([
      makeAgentRun({ workerType: 'writer', nodeId: 'node-1' }),
      makeAgentRun({ workerType: 'writer', nodeId: 'node-1' }),
      makeAgentRun({ workerType: 'writer', nodeId: 'node-1' }),
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVIEW_CHAPTER');
  });
});

// ---------------------------------------------------------------------------
// Success path — editor (approved)
// ---------------------------------------------------------------------------

describe('RECONCILE — editor success (approved)', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(makeAgentRun({ workerType: 'editor', nodeId: 'node-1' }));
    mockGitHubClientMethods.listPRReviews.mockResolvedValue([
      { id: 1, state: 'APPROVED', body: 'Looks great!', submitted_at: '2024-01-01T00:00:00Z', user: { login: 'editor' } },
    ]);
  });

  it('checks PR reviews', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockGitHubClientMethods.listPRReviews).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      7,
    );
  });

  it('enqueues MERGE_CHAPTER when review is approved', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('MERGE_CHAPTER');
    if (enqueuedItem.type === 'MERGE_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(7);
    }
  });

  // Regression: a stale editor RECONCILE that arrived after the PR was merged
  // used to throw `No open PR found`, retry 3× over 33 minutes (660 s vis ×
  // 3), then DLQ — locking the FIFO group and stalling the whole pipeline.
  // Treat empty PR list as a no-op for any node status. (Originally only
  // node.status===MERGED was tolerated, but chapter-14 hit a state where the
  // node was non-MERGED with no open PR — likely a missed status update on
  // an external merge — and Lambda's recursion detector kicked in before the
  // message could DLQ, locking the FIFO group for days.)
  it('skips cleanly when PR is already merged (stale RECONCILE)', async () => {
    mockGitHubClientMethods.listPullRequests.mockResolvedValueOnce([]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce({
      ...validTaskGraph,
      nodes: [{ ...validTaskGraph.nodes[0]!, status: 'MERGED' as const }],
    });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
    expect(mockGitHubClientMethods.listPRReviews).not.toHaveBeenCalled();
  });

  it('skips cleanly when no open PR and node status is not MERGED (stale RECONCILE)', async () => {
    mockGitHubClientMethods.listPullRequests.mockResolvedValueOnce([]);
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce({
      ...validTaskGraph,
      nodes: [{ ...validTaskGraph.nodes[0]!, status: 'REVIEWING' as const }],
    });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    const result = await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
    expect(mockGitHubClientMethods.listPRReviews).not.toHaveBeenCalled();
    // Must not return a batch failure — that's what poisoned the FIFO queue.
    if (result && typeof result === 'object' && 'batchItemFailures' in result) {
      expect(result.batchItemFailures).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Success path — editor (changes requested)
// ---------------------------------------------------------------------------

describe('RECONCILE — editor success (changes requested)', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(makeAgentRun({ workerType: 'editor', nodeId: 'node-1' }));
    mockGitHubClientMethods.listPRReviews.mockResolvedValue([
      { id: 1, state: 'CHANGES_REQUESTED', body: 'Please revise the opening.', submitted_at: '2024-01-01T00:00:00Z', user: { login: 'editor' } },
    ]);
  });

  it('enqueues REVISE_CHAPTER when changes are requested', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVISE_CHAPTER');
    if (enqueuedItem.type === 'REVISE_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(7);
      expect(enqueuedItem.reviewComments).toBe('Please revise the opening.');
      expect(enqueuedItem.revisionRound).toBe(1); // node has revisionRound: 0, so +1
    }
  });

  it('uses fallback comment text when review body is empty', async () => {
    mockGitHubClientMethods.listPRReviews.mockResolvedValueOnce([
      { id: 1, state: 'CHANGES_REQUESTED', body: '', submitted_at: '2024-01-01T00:00:00Z', user: { login: 'editor' } },
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    if (enqueuedItem.type === 'REVISE_CHAPTER') {
      expect(enqueuedItem.reviewComments.length).toBeGreaterThan(0);
    }
  });

  it('enqueues REVISE_CHAPTER when no actionable reviews found', async () => {
    mockGitHubClientMethods.listPRReviews.mockResolvedValueOnce([
      { id: 1, state: 'COMMENTED', body: 'Minor note.', submitted_at: '2024-01-01T00:00:00Z', user: { login: 'editor' } },
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVISE_CHAPTER');
  });

  it('enqueues MERGE_CHAPTER when COMMENTED review contains VERDICT: APPROVE', async () => {
    mockGitHubClientMethods.listPRReviews.mockResolvedValueOnce([
      { id: 1, state: 'COMMENTED', body: '**VERDICT: APPROVE**\n\nSummary: Looks great.', submitted_at: '2024-01-01T00:00:00Z', user: { login: 'editor' } },
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('MERGE_CHAPTER');
  });

  it('enqueues REVISE_CHAPTER when COMMENTED review contains VERDICT: REQUEST_CHANGES', async () => {
    mockGitHubClientMethods.listPRReviews.mockResolvedValueOnce([
      { id: 1, state: 'COMMENTED', body: '**VERDICT: REQUEST_CHANGES**\n\nRequired changes:\n- Fix pacing.', submitted_at: '2024-01-01T00:00:00Z', user: { login: 'editor' } },
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVISE_CHAPTER');
    if (enqueuedItem.type === 'REVISE_CHAPTER') {
      expect(enqueuedItem.reviewComments).toContain('VERDICT: REQUEST_CHANGES');
    }
  });

  it('enqueues MERGE_CHAPTER when verdict is in PR issue comment (third fallback)', async () => {
    // No formal reviews, no COMMENTED reviews with verdict
    mockGitHubClientMethods.listPRReviews.mockResolvedValueOnce([]);
    // But an issue comment has the verdict
    mockGitHubClientMethods.listPRComments.mockResolvedValueOnce([
      { id: 100, body: '**VERDICT: APPROVE**\n\nSummary: Chapter is excellent.', created_at: '2024-01-01T00:00:00Z', user: { login: 'editor-bot' } },
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('MERGE_CHAPTER');
  });

  it('enqueues REVISE_CHAPTER when REQUEST_CHANGES verdict is in PR issue comment', async () => {
    mockGitHubClientMethods.listPRReviews.mockResolvedValueOnce([]);
    mockGitHubClientMethods.listPRComments.mockResolvedValueOnce([
      { id: 100, body: '**VERDICT: REQUEST_CHANGES**\n\nFix the pacing.', created_at: '2024-01-01T00:00:00Z', user: { login: 'editor-bot' } },
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVISE_CHAPTER');
  });
});

// ---------------------------------------------------------------------------
// Success path — reviser
// ---------------------------------------------------------------------------

describe('RECONCILE — reviser success', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(makeAgentRun({ workerType: 'reviser', nodeId: 'node-1' }));
  });

  it('enqueues REVIEW_CHAPTER after revision', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVIEW_CHAPTER');
    if (enqueuedItem.type === 'REVIEW_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(7);
    }
  });

  it('skips cleanly when no open PR for branch (stale RECONCILE)', async () => {
    mockGitHubClientMethods.listPullRequests.mockResolvedValueOnce([]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    const result = await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
    if (result && typeof result === 'object' && 'batchItemFailures' in result) {
      expect(result.batchItemFailures).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Success path — continuity-checker
// ---------------------------------------------------------------------------

describe('RECONCILE — continuity-checker success', () => {
  beforeEach(() => {
    mockAgentRunServiceMethods.get.mockResolvedValue(
      makeAgentRun({ workerType: 'continuity-checker', nodeId: 'node-1' }),
    );
  });

  it('enqueues TRIGGER_NEXT_CHAPTER', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem).toEqual({ type: 'TRIGGER_NEXT_CHAPTER', projectId: 'proj-123' });
  });

  it('does not read continuity state from repo (state lives in repo, not DynamoDB)', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    // getFileContent should NOT be called for notes/continuity-state.json
    const continuityStateCalls = mockGitHubClientMethods.getFileContent.mock.calls.filter(
      (call: unknown[]) => call[1] === 'notes/continuity-state.json',
    );
    expect(continuityStateCalls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('RECONCILE — error handling', () => {
  it('returns batch failure when agent run is not found', async () => {
    mockAgentRunServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-missing' };
    const result = await handler(makeEvent([makeRecord(workItem, 'msg-missing')]));

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
  });

  it('returns batch failure when getECSTaskStatus throws', async () => {
    vi.mocked(getECSTaskStatus).mockRejectedValueOnce(new Error('ECS API error'));

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    const result = await handler(makeEvent([makeRecord(workItem, 'msg-ecs')]));

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ecs' }] });
  });

  it('returns batch failure when project is not found on success path', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);
    mockAgentRunServiceMethods.get.mockResolvedValue(
      makeAgentRun({ workerType: 'writer', nodeId: 'node-1' }),
    );

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-missing', runId: 'run-abc' };
    const result = await handler(makeEvent([makeRecord(workItem, 'msg-no-proj')]));

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-proj' }] });
  });

  it('reports non-RECONCILE work items as batch failures', async () => {
    const workItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const result = await handler(makeEvent([makeRecord(workItem)]));

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockAgentRunServiceMethods.get).not.toHaveBeenCalled();
  });

  it('does not return batch failures on success', async () => {
    mockAgentRunServiceMethods.get.mockResolvedValue(
      makeAgentRun({ workerType: 'outliner', nodeId: undefined }),
    );

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    const result = await handler(makeEvent([makeRecord(workItem)]));

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Rate-limit path — exit code 10
// ---------------------------------------------------------------------------

describe('RECONCILE — rate-limit exit code 10', () => {
  let mockSfnSend: ReturnType<typeof vi.fn>;
  let mockSnsSend: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.mocked(getECSTaskStatus).mockResolvedValue({ status: 'STOPPED', exitCode: 10 });

    mockSfnSend = vi.fn().mockResolvedValue({});
    vi.mocked(SFNClient).mockImplementation(() => ({ send: mockSfnSend }) as never);

    mockSnsSend = vi.fn().mockResolvedValue({});
    vi.mocked(SNSClient).mockImplementation(() => ({ send: mockSnsSend }) as never);
  });

  it('marks agent run as RATE_LIMITED', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockAgentRunServiceMethods.updateStatus).toHaveBeenCalledOnce();
    const [runId, status, extras] = mockAgentRunServiceMethods.updateStatus.mock.calls[0]!;
    expect(runId).toBe('run-abc');
    expect(status).toBe('RATE_LIMITED');
    expect(extras?.exitCode).toBe(10);
  });

  it('releases repo lock', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockRepoLockServiceMethods.release).toHaveBeenCalledWith('the-dark-tower');
  });

  it('trips the circuit breaker', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockRateLimitServiceMethods.tripBreaker).toHaveBeenCalledOnce();
  });

  it('starts waiter SFN on first trip', async () => {
    mockRateLimitServiceMethods.tripBreaker.mockResolvedValueOnce({
      backoffUntil: new Date(Date.now() + 3600000).toISOString(),
      consecutiveFailures: 1,
      isFirstTrip: true,
      exhausted: false,
    });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockSfnSend).toHaveBeenCalledOnce();
  });

  it('publishes SNS alert on first trip', async () => {
    mockRateLimitServiceMethods.tripBreaker.mockResolvedValueOnce({
      backoffUntil: new Date(Date.now() + 3600000).toISOString(),
      consecutiveFailures: 1,
      isFirstTrip: true,
      exhausted: false,
    });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockSnsSend).toHaveBeenCalledOnce();
  });

  it('does NOT start SFN or SNS on subsequent trip (not first)', async () => {
    mockRateLimitServiceMethods.tripBreaker.mockResolvedValueOnce({
      backoffUntil: new Date(Date.now() + 7200000).toISOString(),
      consecutiveFailures: 2,
      isFirstTrip: false,
      exhausted: false,
    });

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockSfnSend).not.toHaveBeenCalled();
    expect(mockSnsSend).not.toHaveBeenCalled();
  });

  it('does not enqueue next step (pipeline is paused)', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('does not update task graph node status', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
  });
});

describe('RECONCILE — rate-limit exhaustion', () => {
  let mockSnsSend: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.mocked(getECSTaskStatus).mockResolvedValue({ status: 'STOPPED', exitCode: 10 });

    mockRateLimitServiceMethods.tripBreaker.mockResolvedValue({
      backoffUntil: '2024-01-02T00:00:00.000Z',
      consecutiveFailures: 8,
      isFirstTrip: false,
      exhausted: true,
    });

    vi.mocked(SFNClient).mockImplementation(() => ({ send: vi.fn().mockResolvedValue({}) }) as never);
    mockSnsSend = vi.fn().mockResolvedValue({});
    vi.mocked(SNSClient).mockImplementation(() => ({ send: mockSnsSend }) as never);
  });

  it('re-marks agent run as FAILED when exhausted', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    // Call 1: RATE_LIMITED, Call 2: FAILED (exhaustion), Call 3: FAILED (normal failure path)
    expect(mockAgentRunServiceMethods.updateStatus).toHaveBeenCalledTimes(3);
    const [, firstStatus] = mockAgentRunServiceMethods.updateStatus.mock.calls[0]!;
    expect(firstStatus).toBe('RATE_LIMITED');
    const [, secondStatus] = mockAgentRunServiceMethods.updateStatus.mock.calls[1]!;
    expect(secondStatus).toBe('FAILED');
  });

  it('publishes CRITICAL SNS alert on exhaustion', async () => {
    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockSnsSend).toHaveBeenCalledOnce();
  });

  it('falls through to normal failure path (updates node status)', async () => {
    // Exhaust transient retries so node is marked FAILED
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValueOnce([
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
      makeAgentRun({ workerType: 'writer', status: 'FAILED' }),
    ]);

    const workItem = { type: 'RECONCILE' as const, projectId: 'proj-123', runId: 'run-abc' };
    await handler(makeEvent([makeRecord(workItem)]));

    expect(mockTaskGraphServiceMethods.updateNodeStatus).toHaveBeenCalledOnce();
    const [, , , status] = mockTaskGraphServiceMethods.updateNodeStatus.mock.calls[0]!;
    expect(status).toBe('FAILED');
  });
});

// ---------------------------------------------------------------------------
// Step Functions direct invocation
// ---------------------------------------------------------------------------

describe('RECONCILE — Step Functions invocation', () => {
  it('returns RUNNING when task is not stopped', async () => {
    vi.mocked(getECSTaskStatus).mockResolvedValueOnce({ status: 'RUNNING' });

    const result = await handler({
      runId: 'run-abc',
      taskArn: 'arn:aws:ecs:us-east-1:123:task/test/task-abc',
      projectId: 'proj-123',
    } as never);

    expect(result).toEqual({ status: 'RUNNING' });
  });

  it('returns SUCCEEDED and runs the reconcile in-process when task exits with code 0', async () => {
    // Two calls to getECSTaskStatus: one in handleStepFunctions, one in
    // runReconcile. Both must report STOPPED for the success path to run.
    vi.mocked(getECSTaskStatus)
      .mockResolvedValueOnce({ status: 'STOPPED', exitCode: 0 })
      .mockResolvedValueOnce({ status: 'STOPPED', exitCode: 0 });

    const result = await handler({
      runId: 'run-abc',
      taskArn: 'arn:aws:ecs:us-east-1:123:task/test/task-abc',
      projectId: 'proj-123',
    } as never);

    expect(result).toEqual({ status: 'SUCCEEDED' });
    // Reconcile body ran: agent run loaded and writer success path enqueued
    // REVIEW_CHAPTER (default fixture is workerType: 'writer').
    expect(mockAgentRunServiceMethods.get).toHaveBeenCalledWith('run-abc');
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVIEW_CHAPTER');
  });

  it('returns FAILED but still runs the reconcile in-process when task exits non-zero', async () => {
    vi.mocked(getECSTaskStatus)
      .mockResolvedValueOnce({ status: 'STOPPED', exitCode: 1 })
      .mockResolvedValueOnce({ status: 'STOPPED', exitCode: 1 });
    // Default writer fixture has 0 prior runs, so reconcile re-enqueues
    // TRIGGER_CHAPTER (transient retry path).
    mockAgentRunServiceMethods.listByNodeId.mockResolvedValue([]);

    const result = await handler({
      runId: 'run-abc',
      taskArn: 'arn:aws:ecs:us-east-1:123:task/test/task-abc',
      projectId: 'proj-123',
    } as never);

    expect(result).toEqual({ status: 'FAILED' });
    expect(mockAgentRunServiceMethods.updateStatus).toHaveBeenCalledWith(
      'run-abc',
      'FAILED',
      expect.objectContaining({ exitCode: 1 }),
    );
  });

  // Regression: previously this handler enqueued a RECONCILE for the SQS
  // dispatcher to pick up, but that hop intermittently triggered a stuck
  // SQS+Lambda ESM state where the dispatcher stopped being invoked
  // entirely. Running reconcile in-process avoids the hop.
  it('does NOT enqueue a RECONCILE — runs in-process instead', async () => {
    vi.mocked(getECSTaskStatus)
      .mockResolvedValueOnce({ status: 'STOPPED', exitCode: 0 })
      .mockResolvedValueOnce({ status: 'STOPPED', exitCode: 0 });

    await handler({
      runId: 'run-abc',
      taskArn: 'arn:aws:ecs:us-east-1:123:task/test/task-abc',
      projectId: 'proj-123',
    } as never);

    const reconcileEnqueues = vi
      .mocked(enqueue)
      .mock.calls.filter(([, item]) => item.type === 'RECONCILE');
    expect(reconcileEnqueues).toHaveLength(0);
  });
});
