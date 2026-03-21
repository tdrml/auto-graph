import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    validateProjectConfig: vi.fn(),
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    createGitHubClient: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import { validateProjectConfig, ProjectService, createGitHubClient, enqueue, ProjectType } from '@auto-graph/core';
import { handler } from '../bootstrap-project.js';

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

const validIssueBody = `title: The Dark Tower
premise: A gunslinger pursues the Man in Black across a desert.
genre: Dark Fantasy
projectType: NOVEL
targetWordCount: 90000
chapterCount: 25
style:
  voice: sparse and mythic
  tense: past
  pov: third-limited`;

const validProjectConfig = {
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
  author: 'Quinn Halbrook',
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

let mockProjectServiceMethods: { create: ReturnType<typeof vi.fn>; updateStatus: ReturnType<typeof vi.fn> };
let mockGitHubMethods: { addPRComment: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockProjectServiceMethods = {
    create: vi.fn().mockResolvedValue(undefined),
    updateStatus: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockGitHubMethods = {
    addPRComment: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubMethods as never);

  vi.mocked(validateProjectConfig).mockReturnValue(validProjectConfig);
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('BOOTSTRAP_PROJECT — happy path', () => {
  it('creates project record with correct fields', async () => {
    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 42,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.create).toHaveBeenCalledOnce();
    const createArg = mockProjectServiceMethods.create.mock.calls[0]![0];
    expect(createArg.projectId).toBe('proj-123');
    expect(createArg.status).toBe('BOOTSTRAPPING');
    expect(createArg.config).toEqual(validProjectConfig);
    expect(createArg.repoName).toBe('the-dark-tower');
    expect(typeof createArg.createdAt).toBe('string');
  });

  it('derives repoName in kebab-case from title', async () => {
    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 42,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const createArg = mockProjectServiceMethods.create.mock.calls[0]![0];
    expect(createArg.repoName).toBe('the-dark-tower');
  });

  it('comments on the kickoff issue with the projectId', async () => {
    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 42,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubMethods.addPRComment).toHaveBeenCalledOnce();
    const [repo, issueNumber, body] = mockGitHubMethods.addPRComment.mock.calls[0]!;
    expect(repo).toEqual({ owner: 'test-org', repo: 'orchestration-repo' });
    expect(issueNumber).toBe(42);
    expect(body).toContain('proj-123');
  });

  it('enqueues a BOOTSTRAP_REPO work item with the projectId', async () => {
    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 42,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [queueUrl, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(queueUrl).toBe('https://sqs.us-east-1.amazonaws.com/123/test.fifo');
    expect(enqueuedItem.type).toBe('BOOTSTRAP_REPO');
    if (enqueuedItem.type === 'BOOTSTRAP_REPO') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.issueNumber).toBe(42);
    }
  });

  it('calls updateStatus to confirm the write succeeded', async () => {
    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 42,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.updateStatus).toHaveBeenCalledWith('proj-123', 'BOOTSTRAPPING');
  });

  it('does not return batch failures on success', async () => {
    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 42,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Repo name derivation
// ---------------------------------------------------------------------------

describe('repoName derivation', () => {
  it.each([
    ['The Dark Tower', 'the-dark-tower'],
    ['A Simple Title', 'a-simple-title'],
    ['  Padded  Title  ', 'padded-title'],
    ['Title with 123 Numbers', 'title-with-123-numbers'],
    ['Special!@#Characters', 'special-characters'],
    ['Multiple   Spaces', 'multiple-spaces'],
  ])('derives "%s" → "%s"', async (title, expectedRepoName) => {
    vi.mocked(validateProjectConfig).mockReturnValue({
      ...validProjectConfig,
      title,
    });

    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 1,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    const createArg = mockProjectServiceMethods.create.mock.calls[0]![0];
    expect(createArg.repoName).toBe(expectedRepoName);
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('error handling', () => {
  it('logs error and does not crash on invalid YAML', async () => {
    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-bad',
      issueNumber: 1,
      issueBody: 'invalid: yaml: [unclosed bracket',
    };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    // Handler returns gracefully (no batch failure)
    expect(result).toBeUndefined();
    expect(mockProjectServiceMethods.create).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('logs error and does not crash on invalid project config', async () => {
    vi.mocked(validateProjectConfig).mockImplementationOnce(() => {
      throw new Error('Invalid config: missing required fields');
    });

    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-bad',
      issueNumber: 2,
      issueBody: 'title: Incomplete',
    };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
    expect(mockProjectServiceMethods.create).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when DynamoDB create throws', async () => {
    mockProjectServiceMethods.create.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 3,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem, 'msg-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-fail' }] });
  });

  it('returns batch failure when GitHub comment throws', async () => {
    mockGitHubMethods.addPRComment.mockRejectedValueOnce(new Error('GitHub error'));

    const workItem = {
      type: 'BOOTSTRAP_PROJECT' as const,
      projectId: 'proj-123',
      issueNumber: 4,
      issueBody: validIssueBody,
    };
    const event = makeEvent([makeRecord(workItem, 'msg-gh-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-gh-fail' }] });
  });

  it('reports non-BOOTSTRAP_PROJECT work items as batch failures', async () => {
    const workItem = {
      type: 'GENERATE_OUTLINE' as const,
      projectId: 'proj-123',
    };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.create).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
