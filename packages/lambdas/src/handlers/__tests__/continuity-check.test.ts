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
    createGitHubClient: vi.fn(),
    buildContinuityCheckerPrompt: vi.fn().mockReturnValue('mock continuity checker system prompt'),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    launchECSTask: vi.fn().mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/continuity-abc'),
  };
});

import {
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  createGitHubClient,
  buildContinuityCheckerPrompt,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { launchECSTask } from '../../shared/index.js';
import { handler } from '../continuity-check.js';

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
  CONTINUITY_CHECKER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123:task-definition/continuity-checker:1',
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
    {
      nodeId: 'node-1',
      chapterNumber: 1,
      title: 'The Gunslinger',
      status: 'MERGED' as const,
      dependencies: [],
      revisionRound: 0,
    },
  ],
  edges: [],
  createdAt: '2024-01-01T00:00:00.000Z',
};

function makeFileContent(content: string) {
  return { content: Buffer.from(content).toString('base64') };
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
};
let mockAgentRunServiceMethods: {
  create: ReturnType<typeof vi.fn>;
};
let mockTaskOutputServiceMethods: {
  save: ReturnType<typeof vi.fn>;
};
let mockGitHubClientMethods: {
  getFileContent: ReturnType<typeof vi.fn>;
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

  mockGitHubClientMethods = {
    getFileContent: vi.fn()
      .mockResolvedValueOnce(makeFileContent('# Chapter 1 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible')),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubClientMethods as never);

  vi.mocked(buildContinuityCheckerPrompt).mockReturnValue('mock continuity checker system prompt');
  vi.mocked(launchECSTask).mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/continuity-abc');
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('CONTINUITY_CHECK — happy path', () => {
  it('loads the project record from DynamoDB', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('loads the latest task graph from DynamoDB', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledWith('proj-123');
  });

  it('fetches chapter content from main branch', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'manuscript/chapter-01.md',
      'main',
    );
  });

  it('fetches character bible from main branch', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'outline/character-bible.md',
      'main',
    );
  });

  it('uses empty continuity state for first chapter', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildContinuityCheckerPrompt).mock.calls[0]!;
    expect(params.existingContinuityState).toEqual({
      characters: [],
      timeline: [],
      plotThreads: [],
      worldState: {},
    });
  });

  it('builds the continuity checker prompt with decoded content', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(buildContinuityCheckerPrompt)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(buildContinuityCheckerPrompt).mock.calls[0]!;
    expect(params.chapterContent).toBe('# Chapter 1 Prose');
    expect(params.characterBible).toBe('# Character Bible');
    expect(params.chapterNumber).toBe(1);
  });

  it('launches continuity-checker ECS task with correct task definition', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(launchECSTask)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.taskDefinition).toBe(baseEnv.CONTINUITY_CHECKER_TASK_DEF_ARN);
    expect(params.command).toEqual(['claude', '-p', '$SYSTEM_PROMPT']);
  });

  it('passes correct environment variables to the ECS task', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.environment['PROJECT_ID']).toBe('proj-123');
    expect(params.environment['REPO_NAME']).toBe('the-dark-tower');
    expect(params.environment['CHAPTER_NUMBER']).toBe('1');
    expect(typeof params.environment['RUN_ID']).toBe('string');
    expect(params.environment['AWS_REGION']).toBe('us-east-1');
    expect(params.environment['DYNAMODB_TABLE_PREFIX']).toBe('test');
  });

  it('creates an agent run record with workerType continuity-checker and nodeId', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockAgentRunServiceMethods.create).toHaveBeenCalledOnce();
    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    expect(runItem.projectId).toBe('proj-123');
    expect(runItem.taskArn).toBe('arn:aws:ecs:us-east-1:123:task/test/continuity-abc');
    expect(runItem.workerType).toBe('continuity-checker');
    expect(runItem.nodeId).toBe('node-1');
    expect(runItem.status).toBe('RUNNING');
    expect(typeof runItem.runId).toBe('string');
    expect(runItem.runId.length).toBeGreaterThan(0);
  });

  it('saves the system prompt to the task-outputs table', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskOutputServiceMethods.save).toHaveBeenCalledOnce();
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(outputItem.projectId).toBe('proj-123');
    expect(outputItem.outputType).toBe('system-prompt');
    expect(outputItem.content).toBe('mock continuity checker system prompt');
    expect(outputItem.contentLength).toBe('mock continuity checker system prompt'.length);
  });

  it('uses the same runId for agent run and task output records', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(runItem.runId).toBe(outputItem.runId);
  });

  it('enqueues a RECONCILE work item with the runId', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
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
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Accumulated continuity state
// ---------------------------------------------------------------------------

describe('CONTINUITY_CHECK — accumulated continuity state', () => {
  it('uses the continuity state from the most recent previously merged chapter', async () => {
    const continuityStateChapter1 = {
      characters: [{ name: 'Roland', aliases: [], currentLocation: 'Desert', status: 'alive' as const, lastAppearanceChapter: 1, relationships: [] }],
      timeline: [],
      plotThreads: [],
      worldState: { weather: 'dry' },
    };
    const taskGraphWithMultipleNodes = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'The Gunslinger',
          status: 'MERGED' as const,
          dependencies: [],
          revisionRound: 0,
          continuityState: JSON.stringify(continuityStateChapter1),
        },
        {
          nodeId: 'node-2',
          chapterNumber: 2,
          title: 'The Man in Black',
          status: 'MERGED' as const,
          dependencies: ['node-1'],
          revisionRound: 0,
          // no continuityState stored yet (check just completed)
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphWithMultipleNodes);

    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Chapter 2 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-2' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildContinuityCheckerPrompt).mock.calls[0]!;
    expect(params.existingContinuityState.characters[0]?.name).toBe('Roland');
    expect(params.existingContinuityState.worldState).toEqual({ weather: 'dry' });
    expect(params.chapterNumber).toBe(2);
  });

  it('accumulates state through multiple merged chapters, using the last one', async () => {
    const stateChapter1 = {
      characters: [{ name: 'Roland', aliases: [], currentLocation: 'Desert', status: 'alive' as const, lastAppearanceChapter: 1, relationships: [] }],
      timeline: [],
      plotThreads: [],
      worldState: { weather: 'dry' },
    };
    const stateChapter2 = {
      characters: [
        { name: 'Roland', aliases: [], currentLocation: 'Town', status: 'alive' as const, lastAppearanceChapter: 2, relationships: [] },
        { name: 'Jake', aliases: [], currentLocation: 'Town', status: 'alive' as const, lastAppearanceChapter: 2, relationships: [] },
      ],
      timeline: [{ chapterNumber: 1, events: ['Roland crosses desert'] }, { chapterNumber: 2, events: ['Roland finds Jake'] }],
      plotThreads: [],
      worldState: { weather: 'cloudy' },
    };
    const taskGraphWithThreeNodes = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'Chapter 1',
          status: 'MERGED' as const,
          dependencies: [],
          revisionRound: 0,
          continuityState: JSON.stringify(stateChapter1),
        },
        {
          nodeId: 'node-2',
          chapterNumber: 2,
          title: 'Chapter 2',
          status: 'MERGED' as const,
          dependencies: ['node-1'],
          revisionRound: 0,
          continuityState: JSON.stringify(stateChapter2),
        },
        {
          nodeId: 'node-3',
          chapterNumber: 3,
          title: 'Chapter 3',
          status: 'MERGED' as const,
          dependencies: ['node-2'],
          revisionRound: 0,
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphWithThreeNodes);

    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Chapter 3 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-3' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildContinuityCheckerPrompt).mock.calls[0]!;
    // Should have state from chapter 2 (most recent merged)
    expect(params.existingContinuityState.characters).toHaveLength(2);
    expect(params.existingContinuityState.worldState).toEqual({ weather: 'cloudy' });
  });

  it('uses empty state when no previous merged chapters have continuity state', async () => {
    const taskGraphNoContinuity = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'Chapter 1',
          status: 'MERGED' as const,
          dependencies: [],
          revisionRound: 0,
          // no continuityState
        },
        {
          nodeId: 'node-2',
          chapterNumber: 2,
          title: 'Chapter 2',
          status: 'MERGED' as const,
          dependencies: ['node-1'],
          revisionRound: 0,
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphNoContinuity);

    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Chapter 2 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-2' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildContinuityCheckerPrompt).mock.calls[0]!;
    expect(params.existingContinuityState).toEqual({
      characters: [],
      timeline: [],
      plotThreads: [],
      worldState: {},
    });
  });

  it('skips nodes with invalid continuity state JSON and continues to the next', async () => {
    const validState = {
      characters: [{ name: 'Roland', aliases: [], currentLocation: 'Desert', status: 'alive' as const, lastAppearanceChapter: 2, relationships: [] }],
      timeline: [],
      plotThreads: [],
      worldState: {},
    };
    const taskGraph = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'Chapter 1',
          status: 'MERGED' as const,
          dependencies: [],
          revisionRound: 0,
          continuityState: 'not-valid-json',
        },
        {
          nodeId: 'node-2',
          chapterNumber: 2,
          title: 'Chapter 2',
          status: 'MERGED' as const,
          dependencies: ['node-1'],
          revisionRound: 0,
          continuityState: JSON.stringify(validState),
        },
        {
          nodeId: 'node-3',
          chapterNumber: 3,
          title: 'Chapter 3',
          status: 'MERGED' as const,
          dependencies: ['node-2'],
          revisionRound: 0,
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraph);

    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Chapter 3 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-3' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildContinuityCheckerPrompt).mock.calls[0]!;
    expect(params.existingContinuityState.characters[0]?.name).toBe('Roland');
  });

  it('ignores non-MERGED previous nodes when building accumulated state', async () => {
    const taskGraph = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'Chapter 1',
          status: 'PENDING' as const,
          dependencies: [],
          revisionRound: 0,
          continuityState: JSON.stringify({ characters: [{ name: 'Should not appear', aliases: [], currentLocation: '', status: 'alive' as const, lastAppearanceChapter: 1, relationships: [] }], timeline: [], plotThreads: [], worldState: {} }),
        },
        {
          nodeId: 'node-2',
          chapterNumber: 2,
          title: 'Chapter 2',
          status: 'MERGED' as const,
          dependencies: [],
          revisionRound: 0,
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraph);

    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Chapter 2 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-2' };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildContinuityCheckerPrompt).mock.calls[0]!;
    expect(params.existingContinuityState).toEqual({
      characters: [],
      timeline: [],
      plotThreads: [],
      worldState: {},
    });
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('CONTINUITY_CHECK — error handling', () => {
  it('throws when CONTINUITY_CHECKER_TASK_DEF_ARN is not set', async () => {
    delete process.env['CONTINUITY_CHECKER_TASK_DEF_ARN'];

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-arn')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-arn' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-missing', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-graph')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-graph' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when node is not found in task graph', async () => {
    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-999' };
    const event = makeEvent([makeRecord(workItem, 'msg-no-node')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-node' }] });
  });

  it('returns batch failure when GitHub getFileContent fails', async () => {
    mockGitHubClientMethods.getFileContent.mockReset().mockRejectedValueOnce(new Error('GitHub error'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-gh-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-gh-fail' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when ECS task launch fails', async () => {
    vi.mocked(launchECSTask).mockRejectedValueOnce(new Error('ECS error'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-ecs-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ecs-fail' }] });
    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  // Documenting the current behavior: save runs before launchECSTask, so an
  // orphaned system-prompt record is left in DynamoDB when launch fails.
  it('saves system-prompt to DynamoDB even when launchECSTask throws (documents orphaned-record behavior)', async () => {
    vi.mocked(launchECSTask).mockRejectedValueOnce(new Error('ECS launch error'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-ecs-fail-save')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ecs-fail-save' }] });
    // save was already called before launchECSTask, leaving an orphaned record
    expect(mockTaskOutputServiceMethods.save).toHaveBeenCalledOnce();
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(outputItem.outputType).toBe('system-prompt');
    expect(outputItem.projectId).toBe('proj-123');
  });

  it('returns batch failure when agent run creation fails', async () => {
    mockAgentRunServiceMethods.create.mockRejectedValueOnce(new Error('DynamoDB write error'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-run-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-run-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue fails', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const workItem = { type: 'CONTINUITY_CHECK' as const, projectId: 'proj-123', nodeId: 'node-1' };
    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
  });

  it('reports non-CONTINUITY_CHECK work items as batch failures', async () => {
    const workItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
