import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    TaskGraphService: vi.fn(),
    AgentRunService: vi.fn(),
    TaskOutputService: vi.fn(),
    buildAuditorPrompt: vi.fn().mockReturnValue('mock auditor system prompt'),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    launchECSTask: vi.fn().mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/auditor-abc'),
  };
});

import {
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  buildAuditorPrompt,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { launchECSTask } from '../../shared/index.js';
import { handler } from '../continuity-audit.js';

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
  AUDITOR_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123:task-definition/auditor:1',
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

const validTaskGraph = {
  projectId: 'proj-123',
  version: 1,
  nodes: [
    { nodeId: 'node-1', chapterNumber: 1, title: 'Ch 1', status: 'MERGED' as const, dependencies: [], revisionRound: 0 },
    { nodeId: 'node-2', chapterNumber: 2, title: 'Ch 2', status: 'MERGED' as const, dependencies: ['node-1'], revisionRound: 0 },
    { nodeId: 'node-3', chapterNumber: 3, title: 'Ch 3', status: 'MERGED' as const, dependencies: ['node-2'], revisionRound: 0 },
  ],
  edges: [
    { from: 'node-1', to: 'node-2' },
    { from: 'node-2', to: 'node-3' },
  ],
  createdAt: '2024-01-01T00:00:00.000Z',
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
};
let mockAgentRunServiceMethods: {
  create: ReturnType<typeof vi.fn>;
};
let mockTaskOutputServiceMethods: {
  save: ReturnType<typeof vi.fn>;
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
  };
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphServiceMethods as never);

  mockAgentRunServiceMethods = {
    create: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(AgentRunService).mockImplementation(() => mockAgentRunServiceMethods as never);

  mockTaskOutputServiceMethods = {
    save: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(TaskOutputService).mockImplementation(() => mockTaskOutputServiceMethods as never);

  vi.mocked(buildAuditorPrompt).mockReturnValue('mock auditor system prompt');
  vi.mocked(launchECSTask).mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/auditor-abc');
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('CONTINUITY_AUDIT — happy path', () => {
  it('loads the project record from DynamoDB', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('loads the latest task graph from DynamoDB', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledWith('proj-123');
  });

  it('builds the auditor prompt with chapter count and repo name', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(buildAuditorPrompt)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(buildAuditorPrompt).mock.calls[0]!;
    expect(params.chapterCount).toBe(3);
    expect(params.repoName).toBe('the-dark-tower');
  });

  it('launches auditor ECS task with correct task definition', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(launchECSTask)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.taskDefinition).toBe(baseEnv.AUDITOR_TASK_DEF_ARN);
    expect(params.command).toEqual(['claude', '-p', '$SYSTEM_PROMPT']);
  });

  it('passes correct environment variables to the ECS task', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.environment['PROJECT_ID']).toBe('proj-123');
    expect(params.environment['REPO_NAME']).toBe('the-dark-tower');
    expect(typeof params.environment['RUN_ID']).toBe('string');
    expect(params.environment['AWS_REGION']).toBe('us-east-1');
    expect(params.environment['DYNAMODB_TABLE_PREFIX']).toBe('test');
  });

  it('does not pass CHAPTER_NUMBER to the ECS task', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.environment['CHAPTER_NUMBER']).toBeUndefined();
  });

  it('creates an agent run record with workerType auditor and no nodeId', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockAgentRunServiceMethods.create).toHaveBeenCalledOnce();
    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    expect(runItem.projectId).toBe('proj-123');
    expect(runItem.taskArn).toBe('arn:aws:ecs:us-east-1:123:task/test/auditor-abc');
    expect(runItem.workerType).toBe('auditor');
    expect(runItem.nodeId).toBeUndefined();
    expect(runItem.status).toBe('RUNNING');
    expect(typeof runItem.runId).toBe('string');
    expect(runItem.runId.length).toBeGreaterThan(0);
  });

  it('saves the system prompt to the task-outputs table', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskOutputServiceMethods.save).toHaveBeenCalledOnce();
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(outputItem.projectId).toBe('proj-123');
    expect(outputItem.outputType).toBe('system-prompt');
    expect(outputItem.content).toBe('mock auditor system prompt');
    expect(outputItem.contentLength).toBe('mock auditor system prompt'.length);
  });

  it('uses the same runId for agent run and task output records', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(runItem.runId).toBe(outputItem.runId);
  });

  it('enqueues a RECONCILE work item with the runId', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [queueUrl, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(queueUrl).toBe(baseEnv.SQS_QUEUE_URL_PREFIX);
    expect(enqueuedItem.type).toBe('RECONCILE');
    if (enqueuedItem.type === 'RECONCILE') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
      expect(enqueuedItem.runId).toBe(runItem.runId);
    }
  });

  it('does not return batch failures on success', async () => {
    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('CONTINUITY_AUDIT — error handling', () => {
  it('throws when AUDITOR_TASK_DEF_ARN is not set', async () => {
    delete process.env['AUDITOR_TASK_DEF_ARN'];

    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-arn')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-arn' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-missing' };
    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-graph')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-graph' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when ECS task launch fails', async () => {
    vi.mocked(launchECSTask).mockRejectedValueOnce(new Error('ECS error'));

    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-ecs-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ecs-fail' }] });
    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  it('returns batch failure when agent run creation fails', async () => {
    mockAgentRunServiceMethods.create.mockRejectedValueOnce(new Error('DynamoDB write error'));

    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-run-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-run-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue fails', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const workItem = { type: 'CONTINUITY_AUDIT' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
  });

  it('reports non-CONTINUITY_AUDIT work items as batch failures', async () => {
    const workItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
