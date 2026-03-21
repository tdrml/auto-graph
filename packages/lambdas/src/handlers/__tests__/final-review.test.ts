import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    TaskGraphService: vi.fn(),
    createGitHubClient: vi.fn(),
  };
});

import {
  ProjectService,
  TaskGraphService,
  createGitHubClient,
  ProjectType,
} from '@auto-graph/core';
import { handler } from '../final-review.js';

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
  status: 'WRITING' as const,
  repoName: 'the-dark-tower',
  repoUrl: 'https://github.com/test-org/the-dark-tower',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  config: {
    projectId: 'proj-123',
    projectType: ProjectType.NOVEL,
    title: 'The Dark Tower',
    premise: 'A gunslinger pursues the Man in Black.',
    genre: 'Dark Fantasy',
    targetWordCount: 90000,
    chapterCount: 3,
    style: { voice: 'sparse', tense: 'past' as const, pov: 'third-limited' as const },
    maxRevisionRounds: 5,
    concurrencyLimit: 1,
    author: 'Quinn Halbrook',
  },
};

const allMergedGraph = {
  projectId: 'proj-123',
  version: 2,
  nodes: [
    { nodeId: 'node-1', chapterNumber: 1, title: 'Ch1', status: 'MERGED' as const, dependencies: [], revisionRound: 0, wordCount: 30000 },
    { nodeId: 'node-2', chapterNumber: 2, title: 'Ch2', status: 'MERGED' as const, dependencies: ['node-1'], revisionRound: 0, wordCount: 28000 },
    { nodeId: 'node-3', chapterNumber: 3, title: 'Ch3', status: 'MERGED' as const, dependencies: ['node-2'], revisionRound: 0, wordCount: 32000 },
  ],
  edges: [
    { from: 'node-1', to: 'node-2' },
    { from: 'node-2', to: 'node-3' },
  ],
  createdAt: '2024-01-01T00:00:00.000Z',
};

let mockProjectServiceMethods: {
  get: ReturnType<typeof vi.fn>;
  setComplete: ReturnType<typeof vi.fn>;
};
let mockTaskGraphServiceMethods: {
  getLatest: ReturnType<typeof vi.fn>;
};
let mockGitHubClientMethods: {
  getFileContent: ReturnType<typeof vi.fn>;
  createOrUpdateFile: ReturnType<typeof vi.fn>;
};

function makeEvent(projectId: string): SQSEvent {
  return {
    Records: [
      {
        messageId: 'msg-1',
        receiptHandle: 'receipt',
        body: JSON.stringify({ type: 'FINAL_REVIEW', projectId }),
        attributes: {
          ApproximateReceiveCount: '1',
          SentTimestamp: String(Date.now()),
          SenderId: 'test',
          ApproximateFirstReceiveTimestamp: String(Date.now()),
        },
        messageAttributes: {},
        md5OfBody: 'md5',
        eventSource: 'aws:sqs',
        eventSourceARN: 'arn:aws:sqs:us-east-1:123:test.fifo',
        awsRegion: 'us-east-1',
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockProjectServiceMethods = {
    get: vi.fn().mockResolvedValue(validProject),
    setComplete: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockTaskGraphServiceMethods = {
    getLatest: vi.fn().mockResolvedValue(allMergedGraph),
  };
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphServiceMethods as never);

  mockGitHubClientMethods = {
    getFileContent: vi.fn(),
    createOrUpdateFile: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubClientMethods as never);
});

describe('final-review handler', () => {
  it('marks project COMPLETE with word counts from task graph nodes', async () => {
    await handler(makeEvent('proj-123'), {} as never, () => {});

    expect(mockProjectServiceMethods.setComplete).toHaveBeenCalledWith(
      'proj-123',
      90000, // 30000 + 28000 + 32000
      3,
    );
  });

  it('falls back to reading chapter files when wordCount is missing', async () => {
    const graphWithoutWordCounts = {
      ...allMergedGraph,
      nodes: allMergedGraph.nodes.map((n) => ({ ...n, wordCount: undefined })),
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(graphWithoutWordCounts);

    // Return base64 chapter content with known word counts
    const makeContent = (words: number) =>
      Buffer.from(Array(words).fill('word').join(' ')).toString('base64');

    mockGitHubClientMethods.getFileContent
      .mockResolvedValueOnce({ content: makeContent(100) })
      .mockResolvedValueOnce({ content: makeContent(200) })
      .mockResolvedValueOnce({ content: makeContent(150) });

    await handler(makeEvent('proj-123'), {} as never, () => {});

    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledTimes(3);
    expect(mockProjectServiceMethods.setComplete).toHaveBeenCalledWith(
      'proj-123',
      450, // 100 + 200 + 150
      3,
    );
  });

  it('enables build-book workflow push trigger after completion', async () => {
    await handler(makeEvent('proj-123'), {} as never, () => {});

    expect(mockGitHubClientMethods.createOrUpdateFile).toHaveBeenCalledOnce();
    const [repo, path, content, message] = mockGitHubClientMethods.createOrUpdateFile.mock.calls[0]!;
    expect(repo).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });
    expect(path).toBe('.github/workflows/build-book.yml');
    expect(content).toContain('push:');
    expect(content).toContain("paths: ['manuscript/**'");
    expect(message).toContain('enable');
  });

  it('throws when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const result = await handler(makeEvent('proj-missing'), {} as never, () => {});
    const response = result as { batchItemFailures: { itemIdentifier: string }[] };
    expect(response.batchItemFailures).toHaveLength(1);
  });

  it('throws when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const result = await handler(makeEvent('proj-123'), {} as never, () => {});
    const response = result as { batchItemFailures: { itemIdentifier: string }[] };
    expect(response.batchItemFailures).toHaveLength(1);
  });
});
