import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    TaskGraphService: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import {
  ProjectService,
  TaskGraphService,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { handler } from '../trigger-next-chapter.js';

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

const allPendingGraph = {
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
      dependencies: ['node-1'],
      revisionRound: 0,
    },
    {
      nodeId: 'node-3',
      chapterNumber: 3,
      title: 'The Dark Tower',
      status: 'PENDING' as const,
      dependencies: ['node-2'],
      revisionRound: 0,
    },
  ],
  edges: [
    { from: 'node-1', to: 'node-2' },
    { from: 'node-2', to: 'node-3' },
  ],
  createdAt: '2024-01-01T00:00:00.000Z',
};

// Graph where chapter 1 is writing, chapter 2 is pending-ready
const chapter1WritingGraph = {
  ...allPendingGraph,
  nodes: [
    { ...allPendingGraph.nodes[0]!, status: 'WRITING' as const },
    allPendingGraph.nodes[1]!,
    allPendingGraph.nodes[2]!,
  ],
};

// Graph where all chapters are merged
const allMergedGraph = {
  ...allPendingGraph,
  nodes: allPendingGraph.nodes.map((n) => ({ ...n, status: 'MERGED' as const })),
};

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
  getReadyNodes: ReturnType<typeof vi.fn>;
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
    getLatest: vi.fn().mockResolvedValue(allPendingGraph),
    getReadyNodes: vi.fn().mockResolvedValue([allPendingGraph.nodes[0]!]),
  };
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphServiceMethods as never);

  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('TRIGGER_NEXT_CHAPTER — happy path', () => {
  it('loads the project record from DynamoDB', async () => {
    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('loads the latest task graph from DynamoDB', async () => {
    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledWith('proj-123');
  });

  it('calls getReadyNodes to find chapters with all dependencies MERGED', async () => {
    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.getReadyNodes).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getReadyNodes).toHaveBeenCalledWith('proj-123');
  });

  it('enqueues TRIGGER_CHAPTER for each ready node within concurrency limit', async () => {
    const readyNodes = [allPendingGraph.nodes[0]!, allPendingGraph.nodes[1]!];
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce(readyNodes);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(2);
    const [, firstItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(firstItem.type).toBe('TRIGGER_CHAPTER');
    if (firstItem.type === 'TRIGGER_CHAPTER') {
      expect(firstItem.projectId).toBe('proj-123');
      expect(firstItem.nodeId).toBe('node-1');
      expect(firstItem.chapterNumber).toBe(1);
    }
  });

  it('respects the concurrency limit when no chapters are active', async () => {
    const projectWith2Limit = {
      ...validProject,
      config: { ...validProject.config, concurrencyLimit: 2 },
    };
    mockProjectServiceMethods.get.mockResolvedValueOnce(projectWith2Limit);

    const threeReadyNodes = [
      allPendingGraph.nodes[0]!,
      allPendingGraph.nodes[1]!,
      allPendingGraph.nodes[2]!,
    ];
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce(threeReadyNodes);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // concurrencyLimit=2, activeCount=0 → 2 slots available
    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(2);
  });

  it('fills available slots considering active chapters', async () => {
    // chapter 1 is WRITING (active), concurrencyLimit=3 → 2 available slots
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(chapter1WritingGraph);

    const readyNodes = [allPendingGraph.nodes[1]!, allPendingGraph.nodes[2]!];
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce(readyNodes);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // activeCount=1, concurrencyLimit=3 → 2 available slots, 2 ready → trigger 2
    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(2);
    const [, item] = vi.mocked(enqueue).mock.calls[0]!;
    expect(item.type).toBe('TRIGGER_CHAPTER');
  });

  it('does not enqueue more than available slots', async () => {
    const projectWith1Limit = {
      ...validProject,
      config: { ...validProject.config, concurrencyLimit: 1 },
    };
    mockProjectServiceMethods.get.mockResolvedValueOnce(projectWith1Limit);
    // chapter 1 is already WRITING → 0 available slots
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(chapter1WritingGraph);

    const readyNodes = [allPendingGraph.nodes[1]!];
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce(readyNodes);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // 0 available slots → no TRIGGER_CHAPTER enqueued
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('enqueues CONTINUITY_AUDIT when no chapters are ready and no chapters are active', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(allMergedGraph);
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce([]);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, item] = vi.mocked(enqueue).mock.calls[0]!;
    expect(item.type).toBe('CONTINUITY_AUDIT');
    if (item.type === 'CONTINUITY_AUDIT') {
      expect(item.projectId).toBe('proj-123');
    }
  });

  it('does not enqueue CONTINUITY_AUDIT when idle unmerged chapters remain (FAILED node blocking the graph)', async () => {
    // Chapter 1 merged, chapter 2 failed, chapter 3 pending behind it: nothing
    // is active or ready, but the book is not complete.
    const failedBlockedGraph = {
      ...allPendingGraph,
      nodes: [
        { ...allPendingGraph.nodes[0]!, status: 'MERGED' as const },
        { ...allPendingGraph.nodes[1]!, status: 'FAILED' as const },
        allPendingGraph.nodes[2]!,
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(failedBlockedGraph);
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce([]);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('does not enqueue CONTINUITY_AUDIT when there are still active chapters', async () => {
    // All chapters WRITING — should NOT enqueue FINAL_REVIEW
    const allWritingGraph = {
      ...allPendingGraph,
      nodes: allPendingGraph.nodes.map((n) => ({ ...n, status: 'WRITING' as const })),
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(allWritingGraph);
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce([]);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('does not return batch failures on success', async () => {
    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });

  it('counts REVIEWING and REVISING chapters as active', async () => {
    const mixedActiveGraph = {
      ...allPendingGraph,
      nodes: [
        { ...allPendingGraph.nodes[0]!, status: 'REVIEWING' as const },
        { ...allPendingGraph.nodes[1]!, status: 'REVISING' as const },
        allPendingGraph.nodes[2]!,
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(mixedActiveGraph);
    // concurrencyLimit=3, activeCount=2 → 1 available slot
    mockTaskGraphServiceMethods.getReadyNodes.mockResolvedValueOnce([allPendingGraph.nodes[2]!]);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(1);
    const [, item] = vi.mocked(enqueue).mock.calls[0]!;
    expect(item.type).toBe('TRIGGER_CHAPTER');
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('TRIGGER_NEXT_CHAPTER — error handling', () => {
  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-missing' };
    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-graph')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-graph' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when DynamoDB project get throws', async () => {
    mockProjectServiceMethods.get.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-ddb-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ddb-fail' }] });
  });

  it('returns batch failure when getReadyNodes throws', async () => {
    mockTaskGraphServiceMethods.getReadyNodes.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-ready-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ready-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue throws', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const workItem = { type: 'TRIGGER_NEXT_CHAPTER' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
  });

  it('reports non-TRIGGER_NEXT_CHAPTER work items as batch failures', async () => {
    const workItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
