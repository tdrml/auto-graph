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
    RepoLockService: vi.fn(),
    createGitHubClient: vi.fn(),
    buildWriterPrompt: vi.fn().mockReturnValue('mock writer system prompt'),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    launchECSTask: vi.fn().mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/writer-abc'),
  };
});

import {
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  RepoLockService,
  createGitHubClient,
  buildWriterPrompt,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { launchECSTask } from '../../shared/index.js';
import { handler } from '../trigger-chapter.js';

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
  WRITER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123:task-definition/writer:1',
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
      continuityState: JSON.stringify({
        characters: [{ name: 'Roland', aliases: [], currentLocation: 'Desert', status: 'alive', lastAppearanceChapter: 1, relationships: [] }],
        timeline: [],
        plotThreads: [],
        worldState: {},
      }),
    },
  ],
  edges: [{ from: 'node-1', to: 'node-2' }],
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
  updateStatus: ReturnType<typeof vi.fn>;
};
let mockTaskGraphServiceMethods: {
  getLatest: ReturnType<typeof vi.fn>;
  updateNodeStatus: ReturnType<typeof vi.fn>;
};
let mockAgentRunServiceMethods: {
  create: ReturnType<typeof vi.fn>;
};
let mockTaskOutputServiceMethods: {
  save: ReturnType<typeof vi.fn>;
};
let mockRepoLockServiceMethods: {
  acquire: ReturnType<typeof vi.fn>;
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
    updateStatus: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockTaskGraphServiceMethods = {
    getLatest: vi.fn().mockResolvedValue(validTaskGraph),
    updateNodeStatus: vi.fn().mockResolvedValue(undefined),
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

  mockRepoLockServiceMethods = {
    acquire: vi.fn().mockResolvedValue(true),
  };
  vi.mocked(RepoLockService).mockImplementation(() => mockRepoLockServiceMethods as never);

  mockGitHubClientMethods = {
    getFileContent: vi.fn()
      .mockResolvedValueOnce(makeFileContent('# Master Outline'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'))
      .mockResolvedValueOnce(makeFileContent('# World Bible')),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubClientMethods as never);

  vi.mocked(buildWriterPrompt).mockReturnValue('mock writer system prompt');
  vi.mocked(launchECSTask).mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/writer-abc');
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('TRIGGER_CHAPTER — happy path', () => {
  it('loads the project record from DynamoDB', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('loads the latest task graph from DynamoDB', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledWith('proj-123');
  });

  it('fetches outline and bibles from GitHub', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'outline/master-outline.md',
      'main',
    );
    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'outline/character-bible.md',
      'main',
    );
    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'outline/world-bible.md',
      'main',
    );
  });

  it('builds the writer prompt with decoded file content', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(buildWriterPrompt)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(buildWriterPrompt).mock.calls[0]!;
    expect(params.chapterNumber).toBe(1);
    expect(params.chapterOutline).toBe('# Master Outline');
    expect(params.characterBible).toBe('# Character Bible');
    expect(params.worldBible).toBe('# World Bible');
    expect(params.wordCountTarget).toBe(30000); // 90000 / 3
    expect(params.style).toEqual(validProject.config.style);
  });

  it('uses empty continuity state for first chapter', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildWriterPrompt).mock.calls[0]!;
    expect(params.continuityState).toEqual({
      characters: [],
      timeline: [],
      plotThreads: [],
      worldState: {},
    });
    expect(params.previousChapterSummary).toBe('');
  });

  it('loads continuity state from previous chapter node', async () => {
    // Simulate chapter 2 trigger — node-2 has continuityState set from node-1 (the previous chapter)
    // The graph has node-1 with chapterNumber=1, which would be the previous chapter for chapter 2
    const taskGraphWithPrevContinuity = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'The Gunslinger',
          status: 'MERGED' as const,
          dependencies: [],
          revisionRound: 0,
          continuityState: JSON.stringify({
            characters: [{ name: 'Roland', aliases: [], currentLocation: 'Desert', status: 'alive', lastAppearanceChapter: 1, relationships: [] }],
            timeline: [],
            plotThreads: [],
            worldState: { weather: 'dry' },
          }),
        },
        {
          nodeId: 'node-2',
          chapterNumber: 2,
          title: 'The Man in Black',
          status: 'PENDING' as const,
          dependencies: ['node-1'],
          revisionRound: 0,
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphWithPrevContinuity);

    // Mock getFileContent for chapter 1 summary + outline/bibles
    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Master Outline'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'))
      .mockResolvedValueOnce(makeFileContent('# World Bible'))
      .mockResolvedValueOnce(makeFileContent('# Chapter 1 content'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-2', chapterNumber: 2 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildWriterPrompt).mock.calls[0]!;
    expect(params.continuityState.characters[0]?.name).toBe('Roland');
    expect(params.continuityState.worldState).toEqual({ weather: 'dry' });
  });

  it('fetches previous chapter content as summary', async () => {
    const taskGraphWithMergedChapter1 = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'The Gunslinger',
          status: 'MERGED' as const,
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
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphWithMergedChapter1);

    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Master Outline'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'))
      .mockResolvedValueOnce(makeFileContent('# World Bible'))
      .mockResolvedValueOnce(makeFileContent('# Chapter 1 prose content'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-2', chapterNumber: 2 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'manuscript/chapter-01.md',
      'main',
    );
    const [params] = vi.mocked(buildWriterPrompt).mock.calls[0]!;
    expect(params.previousChapterSummary).toBe('# Chapter 1 prose content');
  });

  it('uses empty summary when previous chapter file does not exist', async () => {
    const taskGraphWithMergedChapter1 = {
      ...validTaskGraph,
      nodes: [
        { nodeId: 'node-1', chapterNumber: 1, title: 'The Gunslinger', status: 'MERGED' as const, dependencies: [], revisionRound: 0 },
        { nodeId: 'node-2', chapterNumber: 2, title: 'The Man in Black', status: 'PENDING' as const, dependencies: ['node-1'], revisionRound: 0 },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphWithMergedChapter1);

    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Master Outline'))
      .mockResolvedValueOnce(makeFileContent('# Character Bible'))
      .mockResolvedValueOnce(makeFileContent('# World Bible'))
      .mockRejectedValueOnce(new Error('Not Found'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-2', chapterNumber: 2 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(buildWriterPrompt).mock.calls[0]!;
    expect(params.previousChapterSummary).toBe('');
  });

  it('acquires the repo lock before launching writer task', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockRepoLockServiceMethods.acquire).toHaveBeenCalledOnce();
    expect(mockRepoLockServiceMethods.acquire).toHaveBeenCalledWith('the-dark-tower', 'writer-node-1');
  });

  it('re-enqueues TRIGGER_CHAPTER when lock acquisition fails', async () => {
    mockRepoLockServiceMethods.acquire.mockResolvedValueOnce(false);

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem, enqueueOptions] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('TRIGGER_CHAPTER');
    if (enqueuedItem.type === 'TRIGGER_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.chapterNumber).toBe(1);
    }
    expect(enqueueOptions).toMatchObject({ delaySeconds: 60 });
  });

  it('does not create agent run record when lock acquisition fails', async () => {
    mockRepoLockServiceMethods.acquire.mockResolvedValueOnce(false);

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  it('launches writer ECS task with correct task definition', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(launchECSTask)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.taskDefinition).toBe(baseEnv.WRITER_TASK_DEF_ARN);
    expect(params.command).toEqual(['claude', '-p', '$SYSTEM_PROMPT']);
  });

  it('passes correct environment variables to the ECS task', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.environment['PROJECT_ID']).toBe('proj-123');
    expect(params.environment['REPO_NAME']).toBe('the-dark-tower');
    expect(params.environment['CHAPTER_NUMBER']).toBe('1');
    expect(params.environment['BRANCH_NAME']).toBe('chapter-01');
    expect(params.environment['GITHUB_TOKEN']).toBe(baseEnv.GITHUB_TOKEN);
    expect(params.environment['ANTHROPIC_API_KEY']).toBe(baseEnv.ANTHROPIC_API_KEY);
    expect(params.environment['SYSTEM_PROMPT']).toBe(
      Buffer.from('mock writer system prompt').toString('base64'),
    );
  });

  it('creates an agent run record with workerType writer and nodeId', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockAgentRunServiceMethods.create).toHaveBeenCalledOnce();
    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    expect(runItem.projectId).toBe('proj-123');
    expect(runItem.taskArn).toBe('arn:aws:ecs:us-east-1:123:task/test/writer-abc');
    expect(runItem.workerType).toBe('writer');
    expect(runItem.nodeId).toBe('node-1');
    expect(runItem.status).toBe('RUNNING');
    expect(typeof runItem.runId).toBe('string');
    expect(runItem.runId.length).toBeGreaterThan(0);
  });

  it('saves the system prompt to the task-outputs table', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskOutputServiceMethods.save).toHaveBeenCalledOnce();
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(outputItem.projectId).toBe('proj-123');
    expect(outputItem.outputType).toBe('system-prompt');
    expect(outputItem.content).toBe('mock writer system prompt');
    expect(outputItem.contentLength).toBe('mock writer system prompt'.length);
  });

  it('uses the same runId for agent run and task output records', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(runItem.runId).toBe(outputItem.runId);
  });

  it('updates the node status to WRITING with the runId', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.updateNodeStatus).toHaveBeenCalledOnce();
    const [pid, version, nid, status, runId] = mockTaskGraphServiceMethods.updateNodeStatus.mock.calls[0]!;
    expect(pid).toBe('proj-123');
    expect(version).toBe(1);
    expect(nid).toBe('node-1');
    expect(status).toBe('WRITING');
    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    expect(runId).toBe(runItem.runId);
  });

  it('enqueues a RECONCILE work item with the runId', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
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
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('TRIGGER_CHAPTER — error handling', () => {
  it('throws when WRITER_TASK_DEF_ARN is not set', async () => {
    delete process.env['WRITER_TASK_DEF_ARN'];

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-no-arn')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-arn' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-missing', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-no-graph')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-graph' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when node is not found in task graph', async () => {
    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-999', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-no-node')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-node' }] });
  });

  it('returns batch failure when GitHub getFileContent fails', async () => {
    mockGitHubClientMethods.getFileContent.mockReset().mockRejectedValueOnce(new Error('GitHub error'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-gh-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-gh-fail' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when ECS task launch fails', async () => {
    vi.mocked(launchECSTask).mockRejectedValueOnce(new Error('ECS error'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-ecs-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ecs-fail' }] });
    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  it('returns batch failure when agent run creation fails', async () => {
    mockAgentRunServiceMethods.create.mockRejectedValueOnce(new Error('DynamoDB write error'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-run-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-run-fail' }] });
    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when updateNodeStatus fails', async () => {
    mockTaskGraphServiceMethods.updateNodeStatus.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-status-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-status-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue fails', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const workItem = { type: 'TRIGGER_CHAPTER' as const, projectId: 'proj-123', nodeId: 'node-1', chapterNumber: 1 };
    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
  });

  it('reports non-TRIGGER_CHAPTER work items as batch failures', async () => {
    const workItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
