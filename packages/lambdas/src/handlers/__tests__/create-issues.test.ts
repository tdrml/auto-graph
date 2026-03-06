import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    TaskGraphService: vi.fn(),
    createGitHubClient: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import {
  ProjectService,
  TaskGraphService,
  createGitHubClient,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { handler } from '../create-issues.js';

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

const validProject = {
  projectId: 'proj-123',
  status: 'PLANNING' as const,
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
      status: 'PENDING' as const,
      dependencies: [],
      revisionRound: 0,
    },
    {
      nodeId: 'node-2',
      chapterNumber: 2,
      title: 'The Man in Black',
      status: 'PENDING' as const,
      dependencies: [],
      revisionRound: 0,
    },
    {
      nodeId: 'node-3',
      chapterNumber: 3,
      title: 'The Dark Tower',
      status: 'PENDING' as const,
      dependencies: ['node-1', 'node-2'],
      revisionRound: 0,
    },
  ],
  edges: [
    { from: 'node-1', to: 'node-3' },
    { from: 'node-2', to: 'node-3' },
  ],
  createdAt: '2024-01-01T00:00:00.000Z',
};

function makeIssueResult(number: number, title: string) {
  return {
    number,
    title,
    body: null,
    state: 'open',
    labels: [{ name: 'chapter' }],
    html_url: `https://github.com/test-org/the-dark-tower/issues/${number}`,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
  };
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
  updateStatus: ReturnType<typeof vi.fn>;
};
let mockTaskGraphServiceMethods: {
  getLatest: ReturnType<typeof vi.fn>;
  updateNodesWithIssueNumbers: ReturnType<typeof vi.fn>;
  getReadyNodes: ReturnType<typeof vi.fn>;
};
let mockGitHubClientMethods: {
  createIssue: ReturnType<typeof vi.fn>;
  listIssues: ReturnType<typeof vi.fn>;
};

// Ready nodes (node-1 and node-2 have no dependencies)
const readyNodes = [validTaskGraph.nodes[0]!, validTaskGraph.nodes[1]!];

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockProjectServiceMethods = {
    get: vi.fn().mockResolvedValue(validProject),
    updateStatus: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockTaskGraphServiceMethods = {
    getLatest: vi.fn().mockResolvedValue(validTaskGraph),
    updateNodesWithIssueNumbers: vi.fn().mockResolvedValue(undefined),
    getReadyNodes: vi.fn().mockResolvedValue(readyNodes),
  };
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphServiceMethods as never);

  mockGitHubClientMethods = {
    createIssue: vi
      .fn()
      .mockResolvedValueOnce(makeIssueResult(1, 'Chapter 1: The Gunslinger'))
      .mockResolvedValueOnce(makeIssueResult(2, 'Chapter 2: The Man in Black'))
      .mockResolvedValueOnce(makeIssueResult(3, 'Chapter 3: The Dark Tower')),
    listIssues: vi.fn().mockResolvedValue([]),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubClientMethods as never);

  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('CREATE_ISSUES — happy path', () => {
  it('loads the project record from DynamoDB', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('loads the latest task graph from DynamoDB', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledWith('proj-123');
  });

  it('creates a GitHub issue for each node in the task graph', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.createIssue).toHaveBeenCalledTimes(3);
  });

  it('creates issues with the correct title format', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const calls = mockGitHubClientMethods.createIssue.mock.calls;
    expect(calls[0]![1]).toBe('Chapter 1: The Gunslinger');
    expect(calls[1]![1]).toBe('Chapter 2: The Man in Black');
    expect(calls[2]![1]).toBe('Chapter 3: The Dark Tower');
  });

  it('creates issues with the correct labels', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const calls = mockGitHubClientMethods.createIssue.mock.calls;
    for (const call of calls) {
      const labels = call![3] as string[];
      expect(labels).toContain('chapter');
      expect(labels).toContain('project:proj-123');
      expect(labels).toContain('status:pending');
    }
  });

  it('includes Synopsis section in the issue body', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const body = mockGitHubClientMethods.createIssue.mock.calls[0]![2] as string;
    expect(body).toContain('## Synopsis');
    expect(body).toContain('The Gunslinger');
  });

  it('includes Dependencies section in the issue body', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const body = mockGitHubClientMethods.createIssue.mock.calls[0]![2] as string;
    expect(body).toContain('## Dependencies');
    expect(body).toContain('_None_');
  });

  it('lists chapter dependencies by name in the issue body', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const body = mockGitHubClientMethods.createIssue.mock.calls[2]![2] as string;
    expect(body).toContain('## Dependencies');
    expect(body).toContain('Chapter 1: The Gunslinger');
    expect(body).toContain('Chapter 2: The Man in Black');
  });

  it('includes Word Count Target section in the issue body', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // targetWordCount=90000, chapterCount=3 → 30000 words per chapter
    const body = mockGitHubClientMethods.createIssue.mock.calls[0]![2] as string;
    expect(body).toContain('## Word Count Target');
    expect(body).toContain('30000 words');
  });

  it('creates issues in the correct repo', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const firstCallRepo = mockGitHubClientMethods.createIssue.mock.calls[0]![0];
    expect(firstCallRepo).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });
  });

  it('updates task graph nodes with issue numbers', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.updateNodesWithIssueNumbers).toHaveBeenCalledOnce();
    const [projectId, version, issueNumbers] =
      mockTaskGraphServiceMethods.updateNodesWithIssueNumbers.mock.calls[0]!;
    expect(projectId).toBe('proj-123');
    expect(version).toBe(1);
    expect(issueNumbers).toEqual([
      { nodeId: 'node-1', issueNumber: 1 },
      { nodeId: 'node-2', issueNumber: 2 },
      { nodeId: 'node-3', issueNumber: 3 },
    ]);
  });

  it('identifies ready nodes via getReadyNodes', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.getReadyNodes).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getReadyNodes).toHaveBeenCalledWith('proj-123');
  });

  it('enqueues TRIGGER_CHAPTER for each ready node', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(2);

    const firstEnqueue = vi.mocked(enqueue).mock.calls[0]!;
    expect(firstEnqueue[0]).toBe(baseEnv.SQS_QUEUE_URL_PREFIX);
    expect(firstEnqueue[1].type).toBe('TRIGGER_CHAPTER');
    if (firstEnqueue[1].type === 'TRIGGER_CHAPTER') {
      expect(firstEnqueue[1].projectId).toBe('proj-123');
      expect(firstEnqueue[1].nodeId).toBe('node-1');
      expect(firstEnqueue[1].chapterNumber).toBe(1);
    }

    const secondEnqueue = vi.mocked(enqueue).mock.calls[1]!;
    expect(secondEnqueue[1].type).toBe('TRIGGER_CHAPTER');
    if (secondEnqueue[1].type === 'TRIGGER_CHAPTER') {
      expect(secondEnqueue[1].nodeId).toBe('node-2');
    }
  });

  it('respects the concurrencyLimit when enqueuing the first batch', async () => {
    // 4 ready nodes but concurrencyLimit is 3 — only first 3 should be enqueued
    const projectWith3Limit = {
      ...validProject,
      config: { ...validProject.config, concurrencyLimit: 2 },
    };
    mockProjectServiceMethods.get.mockResolvedValueOnce(projectWith3Limit);

    const fourReadyNodes = [
      validTaskGraph.nodes[0]!,
      validTaskGraph.nodes[1]!,
      validTaskGraph.nodes[2]!,
      {
        nodeId: 'node-4',
        chapterNumber: 4,
        title: 'Extra',
        status: 'PENDING' as const,
        dependencies: [],
        revisionRound: 0,
      },
    ];
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce(fourReadyNodes);

    mockGitHubClientMethods.createIssue
      .mockReset()
      .mockResolvedValue(makeIssueResult(99, 'mock'));

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // concurrencyLimit=2 means only 2 TRIGGER_CHAPTER items enqueued
    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(2);
  });

  it('updates project status to WRITING', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.updateStatus).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.updateStatus).toHaveBeenCalledWith('proj-123', 'WRITING');
  });

  it('does not return batch failures on success', async () => {
    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });

  it('reuses existing GitHub issues on retry instead of creating duplicates', async () => {
    // Simulate a retry where ch1 and ch2 issues already exist in GitHub
    mockGitHubClientMethods.listIssues.mockResolvedValueOnce([
      makeIssueResult(10, 'Chapter 1: The Gunslinger'),
      makeIssueResult(11, 'Chapter 2: The Man in Black'),
    ]);

    mockGitHubClientMethods.createIssue
      .mockReset()
      .mockResolvedValueOnce(makeIssueResult(12, 'Chapter 3: The Dark Tower'));

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // Only ch3 should be created — ch1 and ch2 were reused
    expect(mockGitHubClientMethods.createIssue).toHaveBeenCalledTimes(1);

    const [, , issueNumbers] =
      mockTaskGraphServiceMethods.updateNodesWithIssueNumbers.mock.calls[0]!;
    expect(issueNumbers).toEqual([
      { nodeId: 'node-1', issueNumber: 10 },
      { nodeId: 'node-2', issueNumber: 11 },
      { nodeId: 'node-3', issueNumber: 12 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('error handling', () => {
  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-missing' };
    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(mockGitHubClientMethods.createIssue).not.toHaveBeenCalled();
  });

  it('returns batch failure when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-graph')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-graph' }] });
    expect(mockGitHubClientMethods.createIssue).not.toHaveBeenCalled();
  });

  it('returns batch failure when DynamoDB project get throws', async () => {
    mockProjectServiceMethods.get.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-ddb-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ddb-fail' }] });
  });

  it('returns batch failure when DynamoDB task graph get throws', async () => {
    mockTaskGraphServiceMethods.getLatest.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-graph-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-graph-fail' }] });
    expect(mockGitHubClientMethods.createIssue).not.toHaveBeenCalled();
  });

  it('returns batch failure when GitHub issue creation fails', async () => {
    mockGitHubClientMethods.createIssue
      .mockReset()
      .mockRejectedValueOnce(new Error('GitHub rate limit'));

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-gh-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-gh-fail' }] });
    expect(mockTaskGraphServiceMethods.updateNodesWithIssueNumbers).not.toHaveBeenCalled();
  });

  it('returns batch failure when updateNodesWithIssueNumbers fails', async () => {
    mockTaskGraphServiceMethods.updateNodesWithIssueNumbers.mockRejectedValueOnce(
      new Error('DynamoDB write error'),
    );

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-update-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-update-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue fails', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
    expect(mockProjectServiceMethods.updateStatus).not.toHaveBeenCalled();
  });

  it('returns batch failure when updateStatus fails', async () => {
    mockProjectServiceMethods.updateStatus.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'CREATE_ISSUES' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-status-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-status-fail' }] });
  });

  it('reports non-CREATE_ISSUES work items as batch failures', async () => {
    const workItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(mockGitHubClientMethods.createIssue).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
