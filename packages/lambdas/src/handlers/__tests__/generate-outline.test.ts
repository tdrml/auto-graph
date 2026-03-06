import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    AgentRunService: vi.fn(),
    TaskOutputService: vi.fn(),
    buildOutlinerPrompt: vi.fn().mockReturnValue('mock system prompt'),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    launchECSTask: vi.fn().mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/abc123'),
  };
});

import {
  ProjectService,
  AgentRunService,
  TaskOutputService,
  buildOutlinerPrompt,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { launchECSTask } from '../../shared/index.js';
import { handler } from '../generate-outline.js';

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
  ANTHROPIC_API_KEY: 'sk-ant-test',
  OUTLINER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123:task-definition/outliner:1',
  LOG_LEVEL: 'info',
};

const validProject = {
  projectId: 'proj-123',
  status: 'OUTLINING' as const,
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
    chapterCount: 25,
    style: { voice: 'sparse and mythic', tense: 'past' as const, pov: 'third-limited' as const },
    maxRevisionRounds: 5,
    concurrencyLimit: 3,
  },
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
  updateStatus: ReturnType<typeof vi.fn>;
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
    updateStatus: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockAgentRunServiceMethods = {
    create: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(AgentRunService).mockImplementation(() => mockAgentRunServiceMethods as never);

  mockTaskOutputServiceMethods = {
    save: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(TaskOutputService).mockImplementation(() => mockTaskOutputServiceMethods as never);

  vi.mocked(buildOutlinerPrompt).mockReturnValue('mock system prompt');
  vi.mocked(launchECSTask).mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/abc123');
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('GENERATE_OUTLINE — happy path', () => {
  it('loads the project record from DynamoDB', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('builds the outliner prompt from the project config', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(buildOutlinerPrompt)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(buildOutlinerPrompt).mock.calls[0]!;
    expect(params.title).toBe('The Dark Tower');
    expect(params.premise).toBe('A gunslinger pursues the Man in Black across a desert.');
    expect(params.genre).toBe('Dark Fantasy');
    expect(params.projectType).toBe('NOVEL');
    expect(params.targetWordCount).toBe(90000);
    expect(params.chapterCount).toBe(25);
  });

  it('launches an ECS Fargate task with correct parameters', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(launchECSTask)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.taskDefinition).toBe(baseEnv.OUTLINER_TASK_DEF_ARN);
    expect(params.command).toEqual(['claude', '-p', '$SYSTEM_PROMPT']);
  });

  it('passes correct environment variables to the ECS task', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.environment['PROJECT_ID']).toBe('proj-123');
    expect(params.environment['REPO_NAME']).toBe('the-dark-tower');
    expect(params.environment['GITHUB_TOKEN']).toBe(baseEnv.GITHUB_TOKEN);
    expect(params.environment['ANTHROPIC_API_KEY']).toBe(baseEnv.ANTHROPIC_API_KEY);
    expect(params.environment['SYSTEM_PROMPT']).toBe(
      Buffer.from('mock system prompt').toString('base64'),
    );
  });

  it('creates an agent run record with status RUNNING', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockAgentRunServiceMethods.create).toHaveBeenCalledOnce();
    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    expect(runItem.projectId).toBe('proj-123');
    expect(runItem.taskArn).toBe('arn:aws:ecs:us-east-1:123:task/test/abc123');
    expect(runItem.workerType).toBe('outliner');
    expect(runItem.status).toBe('RUNNING');
    expect(typeof runItem.runId).toBe('string');
    expect(runItem.runId.length).toBeGreaterThan(0);
  });

  it('saves the system prompt to the task-outputs table', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskOutputServiceMethods.save).toHaveBeenCalledOnce();
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(outputItem.projectId).toBe('proj-123');
    expect(outputItem.outputType).toBe('system-prompt');
    expect(outputItem.content).toBe('mock system prompt');
    expect(outputItem.contentLength).toBe('mock system prompt'.length);
  });

  it('uses the same runId for agent run and task output records', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(runItem.runId).toBe(outputItem.runId);
  });

  it('updates the project status to OUTLINING', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.updateStatus).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.updateStatus).toHaveBeenCalledWith('proj-123', 'OUTLINING');
  });

  it('enqueues a RECONCILE work item with the runId', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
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
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('error handling', () => {
  it('throws when OUTLINER_TASK_DEF_ARN is not set', async () => {
    delete process.env['OUTLINER_TASK_DEF_ARN'];

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-arn')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-arn' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-missing' };
    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when DynamoDB get throws', async () => {
    mockProjectServiceMethods.get.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-ddb-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ddb-fail' }] });
  });

  it('returns batch failure when ECS task launch fails', async () => {
    vi.mocked(launchECSTask).mockRejectedValueOnce(new Error('ECS error'));

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-ecs-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ecs-fail' }] });
    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  it('returns batch failure when agent run creation fails', async () => {
    mockAgentRunServiceMethods.create.mockRejectedValueOnce(new Error('DynamoDB write error'));

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-run-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-run-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when task output save fails', async () => {
    mockTaskOutputServiceMethods.save.mockRejectedValueOnce(new Error('DynamoDB write error'));

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-output-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-output-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when updateStatus fails', async () => {
    mockProjectServiceMethods.updateStatus.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-status-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-status-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue fails', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
  });

  it('reports non-GENERATE_OUTLINE work items as batch failures', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
