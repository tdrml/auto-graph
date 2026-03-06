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
    buildReviserPrompt: vi.fn().mockReturnValue('mock reviser system prompt'),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    launchECSTask: vi.fn().mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/reviser-abc'),
  };
});

import {
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  RepoLockService,
  createGitHubClient,
  buildReviserPrompt,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { launchECSTask } from '../../shared/index.js';
import { handler } from '../revise-chapter.js';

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
  REVISER_TASK_DEF_ARN: 'arn:aws:ecs:us-east-1:123:task-definition/reviser:1',
  LOG_LEVEL: 'info',
};

const validProject = {
  projectId: 'proj-123',
  status: 'REVIEWING' as const,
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
      status: 'REVIEWING' as const,
      dependencies: [],
      revisionRound: 0,
      issueNumber: 10,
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
  addPRComment: ReturnType<typeof vi.fn>;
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
      .mockResolvedValueOnce(makeFileContent('# Chapter 1 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Master Outline')),
    addPRComment: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubClientMethods as never);

  vi.mocked(buildReviserPrompt).mockReturnValue('mock reviser system prompt');
  vi.mocked(launchECSTask).mockResolvedValue('arn:aws:ecs:us-east-1:123:task/test/reviser-abc');
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path — normal revision
// ---------------------------------------------------------------------------

describe('REVISE_CHAPTER — normal revision', () => {
  const workItem = {
    type: 'REVISE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
    reviewComments: 'Needs more detail in the opening scene.',
    revisionRound: 1,
  };

  it('loads the project record from DynamoDB', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('loads the latest task graph from DynamoDB', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledOnce();
    expect(mockTaskGraphServiceMethods.getLatest).toHaveBeenCalledWith('proj-123');
  });

  it('fetches chapter content from PR branch and outline from main', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'manuscript/chapter-01.md',
      'chapter-01',
    );
    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'outline/master-outline.md',
      'main',
    );
  });

  it('builds the reviser prompt with decoded file content and review comments', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(vi.mocked(buildReviserPrompt)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(buildReviserPrompt).mock.calls[0]!;
    expect(params.chapterContent).toBe('# Chapter 1 Prose');
    expect(params.chapterOutline).toBe('# Master Outline');
    expect(params.reviewComments).toBe('Needs more detail in the opening scene.');
    expect(params.wordCountTarget).toBe(30000); // 90000 / 3
    expect(params.style).toEqual(validProject.config.style);
    expect(params.revisionRound).toBe(1);
    expect(params.chapterNumber).toBe(1);
  });

  it('acquires the repo lock before launching reviser task', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockRepoLockServiceMethods.acquire).toHaveBeenCalledOnce();
    expect(mockRepoLockServiceMethods.acquire).toHaveBeenCalledWith('the-dark-tower', 'reviser-node-1');
  });

  it('launches reviser ECS task with correct task definition', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(vi.mocked(launchECSTask)).toHaveBeenCalledOnce();
    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.taskDefinition).toBe(baseEnv.REVISER_TASK_DEF_ARN);
    expect(params.command).toEqual(['claude', '-p', '$SYSTEM_PROMPT']);
  });

  it('passes correct environment variables to the ECS task', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    const [params] = vi.mocked(launchECSTask).mock.calls[0]!;
    expect(params.environment['PROJECT_ID']).toBe('proj-123');
    expect(params.environment['REPO_NAME']).toBe('the-dark-tower');
    expect(params.environment['CHAPTER_NUMBER']).toBe('1');
    expect(params.environment['BRANCH_NAME']).toBe('chapter-01');
    expect(params.environment['PR_NUMBER']).toBe('42');
    expect(params.environment['GITHUB_TOKEN']).toBe(baseEnv.GITHUB_TOKEN);
    expect(params.environment['ANTHROPIC_API_KEY']).toBe(baseEnv.ANTHROPIC_API_KEY);
    expect(params.environment['SYSTEM_PROMPT']).toBe(
      Buffer.from('mock reviser system prompt').toString('base64'),
    );
  });

  it('creates an agent run record with workerType reviser and nodeId', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockAgentRunServiceMethods.create).toHaveBeenCalledOnce();
    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    expect(runItem.projectId).toBe('proj-123');
    expect(runItem.taskArn).toBe('arn:aws:ecs:us-east-1:123:task/test/reviser-abc');
    expect(runItem.workerType).toBe('reviser');
    expect(runItem.nodeId).toBe('node-1');
    expect(runItem.status).toBe('RUNNING');
    expect(typeof runItem.runId).toBe('string');
    expect(runItem.runId.length).toBeGreaterThan(0);
  });

  it('saves the system prompt to the task-outputs table', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockTaskOutputServiceMethods.save).toHaveBeenCalledOnce();
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(outputItem.projectId).toBe('proj-123');
    expect(outputItem.outputType).toBe('system-prompt');
    expect(outputItem.content).toBe('mock reviser system prompt');
    expect(outputItem.contentLength).toBe('mock reviser system prompt'.length);
  });

  it('uses the same runId for agent run and task output records', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    const [outputItem] = mockTaskOutputServiceMethods.save.mock.calls[0]!;
    expect(runItem.runId).toBe(outputItem.runId);
  });

  it('updates the node status to REVISING with the runId and revisionRound', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.updateNodeStatus).toHaveBeenCalledOnce();
    const [pid, version, nid, status, runId, round] =
      mockTaskGraphServiceMethods.updateNodeStatus.mock.calls[0]!;
    expect(pid).toBe('proj-123');
    expect(version).toBe(1);
    expect(nid).toBe('node-1');
    expect(status).toBe('REVISING');
    expect(round).toBe(1);
    const [runItem] = mockAgentRunServiceMethods.create.mock.calls[0]!;
    expect(runId).toBe(runItem.runId);
  });

  it('enqueues a RECONCILE work item with the runId', async () => {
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
    const event = makeEvent([makeRecord(workItem)]);
    const result = await handler(event, {} as never, () => {});
    expect(result).toBeUndefined();
  });

  it('does not post a PR comment on normal revision', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.addPRComment).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Max-rounds escalation
// ---------------------------------------------------------------------------

describe('REVISE_CHAPTER — max-rounds escalation', () => {
  const escalationWorkItem = {
    type: 'REVISE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
    reviewComments: 'Still needs work.',
    revisionRound: 6, // exceeds maxRevisionRounds (5)
  };

  it('posts escalation comment to PR when revision round exceeds maximum', async () => {
    const event = makeEvent([makeRecord(escalationWorkItem)]);
    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.addPRComment).toHaveBeenCalledOnce();
    const [repo, prNum, body] = mockGitHubClientMethods.addPRComment.mock.calls[0]!;
    expect(repo).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });
    expect(prNum).toBe(42);
    expect(body).toBe(
      '⚠️ Chapter 1 has exceeded the maximum revision rounds (5). Manual intervention required.',
    );
  });

  it('marks the node as FAILED on escalation', async () => {
    const event = makeEvent([makeRecord(escalationWorkItem)]);
    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.updateNodeStatus).toHaveBeenCalledOnce();
    const [pid, version, nid, status] =
      mockTaskGraphServiceMethods.updateNodeStatus.mock.calls[0]!;
    expect(pid).toBe('proj-123');
    expect(version).toBe(1);
    expect(nid).toBe('node-1');
    expect(status).toBe('FAILED');
  });

  it('updates the project status to FAILED on escalation', async () => {
    const event = makeEvent([makeRecord(escalationWorkItem)]);
    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.updateStatus).toHaveBeenCalledOnce();
    const [pid, status] = mockProjectServiceMethods.updateStatus.mock.calls[0]!;
    expect(pid).toBe('proj-123');
    expect(status).toBe('FAILED');
  });

  it('does not launch ECS task on escalation', async () => {
    const event = makeEvent([makeRecord(escalationWorkItem)]);
    await handler(event, {} as never, () => {});
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('does not create agent run record on escalation', async () => {
    const event = makeEvent([makeRecord(escalationWorkItem)]);
    await handler(event, {} as never, () => {});
    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  it('does not enqueue RECONCILE on escalation', async () => {
    const event = makeEvent([makeRecord(escalationWorkItem)]);
    await handler(event, {} as never, () => {});
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('does not return batch failures on escalation', async () => {
    const event = makeEvent([makeRecord(escalationWorkItem)]);
    const result = await handler(event, {} as never, () => {});
    expect(result).toBeUndefined();
  });

  it('allows exactly maxRevisionRounds (boundary — round equals max is not escalated)', async () => {
    const boundaryWorkItem = {
      ...escalationWorkItem,
      revisionRound: 5, // equals maxRevisionRounds — should NOT escalate
    };
    mockGitHubClientMethods.getFileContent
      .mockReset()
      .mockResolvedValueOnce(makeFileContent('# Chapter 1 Prose'))
      .mockResolvedValueOnce(makeFileContent('# Master Outline'));

    const event = makeEvent([makeRecord(boundaryWorkItem)]);
    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.addPRComment).not.toHaveBeenCalled();
    expect(vi.mocked(launchECSTask)).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Lock contention
// ---------------------------------------------------------------------------

describe('REVISE_CHAPTER — lock contention', () => {
  const workItem = {
    type: 'REVISE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
    reviewComments: 'Needs more detail.',
    revisionRound: 1,
  };

  it('re-enqueues REVISE_CHAPTER when lock acquisition fails', async () => {
    mockRepoLockServiceMethods.acquire.mockResolvedValueOnce(false);

    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem, enqueueOptions] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVISE_CHAPTER');
    if (enqueuedItem.type === 'REVISE_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(42);
      expect(enqueuedItem.reviewComments).toBe('Needs more detail.');
      expect(enqueuedItem.revisionRound).toBe(1);
    }
    expect(enqueueOptions).toMatchObject({ delaySeconds: 60 });
  });

  it('does not create agent run record when lock acquisition fails', async () => {
    mockRepoLockServiceMethods.acquire.mockResolvedValueOnce(false);

    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  it('does not update node status when lock acquisition fails', async () => {
    mockRepoLockServiceMethods.acquire.mockResolvedValueOnce(false);

    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
  });

  it('does not return batch failures on lock contention', async () => {
    mockRepoLockServiceMethods.acquire.mockResolvedValueOnce(false);

    const event = makeEvent([makeRecord(workItem)]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('REVISE_CHAPTER — error handling', () => {
  const workItem = {
    type: 'REVISE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
    reviewComments: 'Needs more detail.',
    revisionRound: 1,
  };

  it('throws when REVISER_TASK_DEF_ARN is not set', async () => {
    delete process.env['REVISER_TASK_DEF_ARN'];

    const event = makeEvent([makeRecord(workItem, 'msg-no-arn')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-arn' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const event = makeEvent([makeRecord(workItem, 'msg-no-graph')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-graph' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when node is not found in task graph', async () => {
    const event = makeEvent([makeRecord({ ...workItem, nodeId: 'node-999' }, 'msg-no-node')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-node' }] });
  });

  it('returns batch failure when GitHub getFileContent fails', async () => {
    mockGitHubClientMethods.getFileContent.mockReset().mockRejectedValueOnce(new Error('GitHub error'));

    const event = makeEvent([makeRecord(workItem, 'msg-gh-fail')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-gh-fail' }] });
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
  });

  it('returns batch failure when ECS task launch fails', async () => {
    vi.mocked(launchECSTask).mockRejectedValueOnce(new Error('ECS error'));

    const event = makeEvent([makeRecord(workItem, 'msg-ecs-fail')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ecs-fail' }] });
    expect(mockAgentRunServiceMethods.create).not.toHaveBeenCalled();
  });

  it('returns batch failure when agent run creation fails', async () => {
    mockAgentRunServiceMethods.create.mockRejectedValueOnce(new Error('DynamoDB write error'));

    const event = makeEvent([makeRecord(workItem, 'msg-run-fail')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-run-fail' }] });
    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when updateNodeStatus fails', async () => {
    mockTaskGraphServiceMethods.updateNodeStatus.mockRejectedValueOnce(new Error('DynamoDB error'));

    const event = makeEvent([makeRecord(workItem, 'msg-status-fail')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-status-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue fails', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
  });

  it('reports non-REVISE_CHAPTER work items as batch failures', async () => {
    const wrongItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(wrongItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(launchECSTask)).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
