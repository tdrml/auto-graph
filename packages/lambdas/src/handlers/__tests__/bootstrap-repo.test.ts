import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    createGitHubClient: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import { ProjectService, createGitHubClient, enqueue, ProjectType } from '@auto-graph/core';
import { handler } from '../bootstrap-repo.js';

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
  status: 'BOOTSTRAPPING' as const,
  repoName: 'the-dark-tower',
  repoUrl: '',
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
    author: 'Quinn Halbrook',
  },
};

const createdRepo = {
  id: 1,
  name: 'the-dark-tower',
  full_name: 'test-org/the-dark-tower',
  html_url: 'https://github.com/test-org/the-dark-tower',
  clone_url: 'https://github.com/test-org/the-dark-tower.git',
  ssh_url: 'git@github.com:test-org/the-dark-tower.git',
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
  updateRepo: ReturnType<typeof vi.fn>;
};
let mockGitHubMethods: {
  createRepo: ReturnType<typeof vi.fn>;
  createScaffold: ReturnType<typeof vi.fn>;
  addPRComment: ReturnType<typeof vi.fn>;
  getFileContent: ReturnType<typeof vi.fn>;
  listDirectory: ReturnType<typeof vi.fn>;
  commitFiles: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockProjectServiceMethods = {
    get: vi.fn().mockResolvedValue(validProject),
    updateRepo: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockGitHubMethods = {
    createRepo: vi.fn().mockResolvedValue(createdRepo),
    createScaffold: vi.fn().mockResolvedValue(undefined),
    addPRComment: vi.fn().mockResolvedValue(undefined),
    getFileContent: vi.fn().mockResolvedValue({
      path: 'test',
      content: Buffer.from('test content').toString('base64'),
      sha: 'abc123',
      encoding: 'base64',
    }),
    listDirectory: vi.fn().mockResolvedValue([]),
    commitFiles: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubMethods as never);

  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('BOOTSTRAP_REPO — happy path', () => {
  it('loads the project record from DynamoDB', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.get).toHaveBeenCalledOnce();
    expect(mockProjectServiceMethods.get).toHaveBeenCalledWith('proj-123');
  });

  it('creates the GitHub repo in the configured org', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubMethods.createRepo).toHaveBeenCalledOnce();
    const [org, repoName] = mockGitHubMethods.createRepo.mock.calls[0]!;
    expect(org).toBe('test-org');
    expect(repoName).toBe('the-dark-tower');
  });

  it('initializes the repo with the writing scaffold', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubMethods.createScaffold).toHaveBeenCalledOnce();
    const [repoRef, projectConfig] = mockGitHubMethods.createScaffold.mock.calls[0]!;
    expect(repoRef).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });
    expect(projectConfig).toEqual(validProject.config);
  });

  it('comments on the kickoff issue with a link to the new repo', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubMethods.addPRComment).toHaveBeenCalledOnce();
    const [repo, issueNumber, body] = mockGitHubMethods.addPRComment.mock.calls[0]!;
    expect(repo).toEqual({ owner: 'test-org', repo: 'orchestration-repo' });
    expect(issueNumber).toBe(42);
    expect(body).toContain('https://github.com/test-org/the-dark-tower');
  });

  it('updates the project record with repoUrl and status OUTLINING', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.updateRepo).toHaveBeenCalledOnce();
    const [projectId, repoUrl, status] = mockProjectServiceMethods.updateRepo.mock.calls[0]!;
    expect(projectId).toBe('proj-123');
    expect(repoUrl).toBe('https://github.com/test-org/the-dark-tower');
    expect(status).toBe('OUTLINING');
  });

  it('enqueues a GENERATE_OUTLINE work item', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [queueUrl, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(queueUrl).toBe('https://sqs.us-east-1.amazonaws.com/123/test.fifo');
    expect(enqueuedItem.type).toBe('GENERATE_OUTLINE');
    if (enqueuedItem.type === 'GENERATE_OUTLINE') {
      expect(enqueuedItem.projectId).toBe('proj-123');
    }
  });

  it('does not return batch failures on success', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Name collision retry
// ---------------------------------------------------------------------------

describe('name collision handling', () => {
  it('retries with a suffix when repo creation fails with 422', async () => {
    const collisionError = Object.assign(new Error('Repository already exists'), { status: 422 });
    mockGitHubMethods.createRepo
      .mockRejectedValueOnce(collisionError)
      .mockResolvedValueOnce({
        ...createdRepo,
        name: 'the-dark-tower-abcd',
        full_name: 'test-org/the-dark-tower-abcd',
        html_url: 'https://github.com/test-org/the-dark-tower-abcd',
      });

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubMethods.createRepo).toHaveBeenCalledTimes(2);
    const secondCallArgs = mockGitHubMethods.createRepo.mock.calls[1]!;
    expect(secondCallArgs[0]).toBe('test-org');
    expect(secondCallArgs[1]).toMatch(/^the-dark-tower-[a-z0-9]+$/);
  });

  it('uses the new repo name and URL after a retry', async () => {
    const collisionError = Object.assign(new Error('Repository already exists'), { status: 422 });
    const retryRepo = {
      ...createdRepo,
      name: 'the-dark-tower-abcd',
      full_name: 'test-org/the-dark-tower-abcd',
      html_url: 'https://github.com/test-org/the-dark-tower-abcd',
    };
    mockGitHubMethods.createRepo
      .mockRejectedValueOnce(collisionError)
      .mockResolvedValueOnce(retryRepo);

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockProjectServiceMethods.updateRepo).toHaveBeenCalledWith(
      'proj-123',
      'https://github.com/test-org/the-dark-tower-abcd',
      'OUTLINING',
    );
    const [scaffoldRepo] = mockGitHubMethods.createScaffold.mock.calls[0]!;
    expect(scaffoldRepo).toEqual({ owner: 'test-org', repo: 'the-dark-tower-abcd' });
  });

  it('propagates non-422 errors from createRepo', async () => {
    const networkError = Object.assign(new Error('Network failure'), { status: 500 });
    mockGitHubMethods.createRepo.mockRejectedValueOnce(networkError);

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem, 'msg-net-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-net-fail' }] });
    expect(mockGitHubMethods.createRepo).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('error handling', () => {
  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-missing', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(mockGitHubMethods.createRepo).not.toHaveBeenCalled();
  });

  it('returns batch failure when DynamoDB get throws', async () => {
    mockProjectServiceMethods.get.mockRejectedValueOnce(new Error('DynamoDB error'));

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem, 'msg-ddb-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-ddb-fail' }] });
  });

  it('returns batch failure when createScaffold throws', async () => {
    mockGitHubMethods.createScaffold.mockRejectedValueOnce(new Error('Scaffold error'));

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem, 'msg-scaffold-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-scaffold-fail' }] });
  });

  it('returns batch failure when updateRepo throws', async () => {
    mockProjectServiceMethods.updateRepo.mockRejectedValueOnce(new Error('DynamoDB update error'));

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem, 'msg-update-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-update-fail' }] });
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns batch failure when enqueue throws', async () => {
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem, 'msg-enqueue-fail')]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-enqueue-fail' }] });
  });

  it('reports non-BOOTSTRAP_REPO work items as batch failures', async () => {
    const workItem = { type: 'GENERATE_OUTLINE' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(workItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Series support
// ---------------------------------------------------------------------------

const seriesProject = {
  ...validProject,
  config: {
    ...validProject.config,
    series: {
      bookNumber: 2,
      previousBooks: [{ repo: 'test-org/book-one' }],
      seriesBible: 'This is a duology about memory and identity.',
    },
  },
};

describe('BOOTSTRAP_REPO — series support', () => {
  it('does not call series reference methods for standalone projects', async () => {
    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubMethods.commitFiles).not.toHaveBeenCalled();
    expect(mockGitHubMethods.listDirectory).not.toHaveBeenCalled();
  });

  it('fetches reference docs from previous book repo for series projects', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(seriesProject);
    mockGitHubMethods.listDirectory.mockResolvedValueOnce([
      { name: 'chapter-01-summary.md', path: 'notes/chapter-01-summary.md', type: 'file' },
      { name: 'chapter-02-summary.md', path: 'notes/chapter-02-summary.md', type: 'file' },
      { name: 'continuity-state.json', path: 'notes/continuity-state.json', type: 'file' },
    ]);

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // Should fetch well-known files (4) + chapter summaries (2, filtered from 3 in dir)
    expect(mockGitHubMethods.getFileContent).toHaveBeenCalled();

    // Verify well-known file fetches
    const getFileContentCalls = mockGitHubMethods.getFileContent.mock.calls;
    const fetchedPaths = getFileContentCalls.map((call) => call[1]);
    expect(fetchedPaths).toContain('outline/character-bible.md');
    expect(fetchedPaths).toContain('outline/world-bible.md');
    expect(fetchedPaths).toContain('outline/master-outline.md');
    expect(fetchedPaths).toContain('notes/continuity-state.json');
    expect(fetchedPaths).toContain('notes/chapter-01-summary.md');
    expect(fetchedPaths).toContain('notes/chapter-02-summary.md');
  });

  it('commits all reference files in a single commit', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(seriesProject);
    mockGitHubMethods.listDirectory.mockResolvedValueOnce([]);

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    expect(mockGitHubMethods.commitFiles).toHaveBeenCalledOnce();
    const [targetRepo, files, message] = mockGitHubMethods.commitFiles.mock.calls[0]!;
    expect(targetRepo).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });

    // Files should include series-bible.md + well-known reference files
    const filePaths = (files as Array<{ path: string }>).map((f) => f.path);
    expect(filePaths).toContain('reference/series-bible.md');
    expect(filePaths).toContain('reference/book-1/outline/character-bible.md');
    expect(filePaths).toContain('reference/book-1/outline/world-bible.md');
    expect(filePaths).toContain('reference/book-1/outline/master-outline.md');
    expect(filePaths).toContain('reference/book-1/notes/continuity-state.json');

    // Verify series bible content
    const seriesBibleFile = (files as Array<{ path: string; content: string }>).find(
      (f) => f.path === 'reference/series-bible.md',
    );
    expect(seriesBibleFile?.content).toBe('This is a duology about memory and identity.');

    expect(message).toContain('series reference materials');
  });

  it('fetches from correct source repo (owner/repo format)', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(seriesProject);
    mockGitHubMethods.listDirectory.mockResolvedValueOnce([]);

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // Verify getFileContent was called with the correct source repo
    const firstCall = mockGitHubMethods.getFileContent.mock.calls[0]!;
    expect(firstCall[0]).toEqual({ owner: 'test-org', repo: 'book-one' });
    expect(firstCall[2]).toBe('main');
  });

  it('gracefully handles missing reference files', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(seriesProject);
    // First two calls succeed, rest fail
    mockGitHubMethods.getFileContent
      .mockResolvedValueOnce({
        path: 'outline/character-bible.md',
        content: Buffer.from('characters').toString('base64'),
        sha: 'abc',
        encoding: 'base64',
      })
      .mockRejectedValueOnce(new Error('Not found'))
      .mockRejectedValueOnce(new Error('Not found'))
      .mockRejectedValueOnce(new Error('Not found'));
    mockGitHubMethods.listDirectory.mockResolvedValueOnce([]);

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    // Should not throw — missing files are skipped
    const result = await handler(event, {} as never, () => {});
    expect(result).toBeUndefined();

    // Should still commit what was found
    expect(mockGitHubMethods.commitFiles).toHaveBeenCalledOnce();
    const [, files] = mockGitHubMethods.commitFiles.mock.calls[0]!;
    const filePaths = (files as Array<{ path: string }>).map((f) => f.path);
    expect(filePaths).toContain('reference/series-bible.md');
    expect(filePaths).toContain('reference/book-1/outline/character-bible.md');
    expect(filePaths).not.toContain('reference/book-1/outline/world-bible.md');
  });

  it('gracefully handles listDirectory failure', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(seriesProject);
    mockGitHubMethods.listDirectory.mockRejectedValueOnce(new Error('Not found'));

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    // Should not throw — directory listing failure is non-fatal
    const result = await handler(event, {} as never, () => {});
    expect(result).toBeUndefined();
    expect(mockGitHubMethods.commitFiles).toHaveBeenCalledOnce();
  });

  it('handles multiple previous books', async () => {
    const multiBookProject = {
      ...seriesProject,
      config: {
        ...seriesProject.config,
        series: {
          bookNumber: 3,
          previousBooks: [
            { repo: 'test-org/book-one' },
            { repo: 'other-org/book-two' },
          ],
          seriesBible: 'A trilogy.',
        },
      },
    };
    mockProjectServiceMethods.get.mockResolvedValueOnce(multiBookProject);
    mockGitHubMethods.listDirectory
      .mockResolvedValueOnce([]) // book-one notes
      .mockResolvedValueOnce([]); // book-two notes

    const workItem = { type: 'BOOTSTRAP_REPO' as const, projectId: 'proj-123', issueNumber: 42 };
    const event = makeEvent([makeRecord(workItem)]);

    await handler(event, {} as never, () => {});

    // Should fetch from both repos
    const getFileContentCalls = mockGitHubMethods.getFileContent.mock.calls;
    const sourceRepos = getFileContentCalls.map(
      (call) => `${call[0].owner}/${call[0].repo}`,
    );
    expect(sourceRepos).toContain('test-org/book-one');
    expect(sourceRepos).toContain('other-org/book-two');

    // commitFiles should have files for both books
    const [, files] = mockGitHubMethods.commitFiles.mock.calls[0]!;
    const filePaths = (files as Array<{ path: string }>).map((f) => f.path);
    expect(filePaths.some((p: string) => p.startsWith('reference/book-1/'))).toBe(true);
    expect(filePaths.some((p: string) => p.startsWith('reference/book-2/'))).toBe(true);

    // Verify second repo uses other-org as owner
    const book2Calls = getFileContentCalls.filter(
      (call) => call[0].owner === 'other-org',
    );
    expect(book2Calls.length).toBeGreaterThan(0);
  });
});
