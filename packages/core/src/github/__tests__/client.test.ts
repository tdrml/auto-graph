import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GitHubClient } from '../client.js';
import { ProjectType } from '../../config/schemas.js';
import type { RepoRef } from '../types.js';

const repo: RepoRef = { owner: 'my-org', repo: 'my-book' };

const mockLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  withCorrelationId: vi.fn().mockReturnThis(),
};

function makeOctokit() {
  return {
    repos: {
      createInOrg: vi.fn(),
      createForAuthenticatedUser: vi.fn(),
      addCollaborator: vi.fn(),
      getContent: vi.fn(),
      createOrUpdateFileContents: vi.fn(),
    },
    git: {
      getRef: vi.fn(),
      getCommit: vi.fn(),
      createTree: vi.fn(),
      createCommit: vi.fn(),
      updateRef: vi.fn(),
      createRef: vi.fn(),
    },
    issues: {
      create: vi.fn(),
      update: vi.fn(),
      get: vi.fn(),
      listForRepo: vi.fn(),
      createComment: vi.fn(),
    },
    pulls: {
      create: vi.fn(),
      get: vi.fn(),
      merge: vi.fn(),
      listFiles: vi.fn(),
    },
    request: vi.fn(),
  };
}

type MockOctokit = ReturnType<typeof makeOctokit>;

let mockOctokit: MockOctokit;
let client: GitHubClient;

beforeEach(() => {
  vi.clearAllMocks();
  mockOctokit = makeOctokit();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client = new GitHubClient(mockOctokit as any, mockLogger as any);
});

describe('GitHubClient.withCorrelationId', () => {
  it('returns a new client with correlation ID applied to logger', () => {
    const newClient = client.withCorrelationId('corr-123');
    expect(newClient).toBeInstanceOf(GitHubClient);
    expect(mockLogger.withCorrelationId).toHaveBeenCalledWith('corr-123');
  });
});

describe('GitHubClient.createRepo', () => {
  it('calls repos.createInOrg with correct params and returns result', async () => {
    mockOctokit.repos.createInOrg.mockResolvedValue({
      data: {
        id: 1,
        name: 'my-book',
        full_name: 'my-org/my-book',
        html_url: 'https://github.com/my-org/my-book',
        clone_url: 'https://github.com/my-org/my-book.git',
        ssh_url: 'git@github.com:my-org/my-book.git',
      },
    });

    const result = await client.createRepo('my-org', 'my-book', 'A novel', 'corr-1');

    expect(mockOctokit.repos.createInOrg).toHaveBeenCalledWith({
      org: 'my-org',
      name: 'my-book',
      description: 'A novel',
      private: true,
      auto_init: true,
    });
    expect(result.full_name).toBe('my-org/my-book');
    expect(result.html_url).toBe('https://github.com/my-org/my-book');
  });

  it('falls back to createForAuthenticatedUser when createInOrg returns 404', async () => {
    const notFoundError = new Error('Not Found') as Error & { status: number };
    notFoundError.status = 404;
    mockOctokit.repos.createInOrg.mockRejectedValue(notFoundError);
    mockOctokit.repos.createForAuthenticatedUser.mockResolvedValue({
      data: {
        id: 2,
        name: 'my-book',
        full_name: 'my-user/my-book',
        html_url: 'https://github.com/my-user/my-book',
        clone_url: 'https://github.com/my-user/my-book.git',
        ssh_url: 'git@github.com:my-user/my-book.git',
      },
    });

    const result = await client.createRepo('my-user', 'my-book', 'A novel');

    expect(mockOctokit.repos.createForAuthenticatedUser).toHaveBeenCalledWith({
      name: 'my-book',
      description: 'A novel',
      private: true,
      auto_init: true,
    });
    expect(result.full_name).toBe('my-user/my-book');
  });

  it('rethrows non-404 errors from createInOrg', async () => {
    const serverError = new Error('Server Error') as Error & { status: number };
    serverError.status = 500;
    mockOctokit.repos.createInOrg.mockRejectedValue(serverError);

    await expect(client.createRepo('my-org', 'my-book', 'A novel')).rejects.toThrow('Server Error');
    expect(mockOctokit.repos.createForAuthenticatedUser).not.toHaveBeenCalled();
  });
});

describe('GitHubClient.addCollaborator', () => {
  it('calls repos.addCollaborator with correct params', async () => {
    mockOctokit.repos.addCollaborator.mockResolvedValue({ data: {} });

    await client.addCollaborator(repo, 'author-user', 'corr-2');

    expect(mockOctokit.repos.addCollaborator).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      username: 'author-user',
    });
  });
});

describe('GitHubClient.createScaffold', () => {
  const projectConfig = {
    projectId: 'proj-001',
    projectType: ProjectType.NOVEL,
    title: 'My Great Novel',
    premise: 'A story about things',
    genre: 'Fiction',
    targetWordCount: 90000,
    chapterCount: 30,
    style: { voice: 'third-person', tense: 'past' as const, pov: 'third-limited' as const },
    maxRevisionRounds: 5,
    concurrencyLimit: 3,
    author: 'Quinn Halbrook',
  };

  beforeEach(() => {
    mockOctokit.git.getRef.mockResolvedValue({
      data: { object: { sha: 'base-commit-sha' } },
    });
    mockOctokit.git.getCommit.mockResolvedValue({
      data: { tree: { sha: 'base-tree-sha' } },
    });
    mockOctokit.git.createTree.mockResolvedValue({
      data: { sha: 'new-tree-sha' },
    });
    mockOctokit.git.createCommit.mockResolvedValue({
      data: { sha: 'new-commit-sha' },
    });
    mockOctokit.git.updateRef.mockResolvedValue({ data: {} });
  });

  it('uses the Trees API to create all files in a single commit', async () => {
    await client.createScaffold(repo, projectConfig);

    expect(mockOctokit.git.getRef).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      ref: 'heads/main',
    });
    expect(mockOctokit.git.getCommit).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      commit_sha: 'base-commit-sha',
    });
    expect(mockOctokit.git.createTree).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'my-org',
        repo: 'my-book',
        base_tree: 'base-tree-sha',
        tree: expect.arrayContaining([
          expect.objectContaining({ path: 'manuscript/.gitkeep' }),
          expect.objectContaining({ path: 'outline/.gitkeep' }),
          expect.objectContaining({ path: 'notes/.gitkeep' }),
          expect.objectContaining({ path: 'continuity/.gitkeep' }),
          expect.objectContaining({ path: 'README.md' }),
          expect.objectContaining({ path: 'PUBLISHING.md' }),
          expect.objectContaining({ path: 'style.css' }),
          expect.objectContaining({ path: 'metadata.yaml' }),
          expect.objectContaining({ path: 'kdp.yaml' }),
          expect.objectContaining({ path: 'scripts/generate_cover.py' }),
          expect.objectContaining({ path: '.github/workflows/build-book.yml' }),
        ]),
      }),
    );
    expect(mockOctokit.git.createCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        tree: 'new-tree-sha',
        parents: ['base-commit-sha'],
      }),
    );
    expect(mockOctokit.git.updateRef).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      ref: 'heads/main',
      sha: 'new-commit-sha',
    });
  });

  it('includes project metadata in README.md content', async () => {
    await client.createScaffold(repo, projectConfig);

    const createTreeCall = mockOctokit.git.createTree.mock.calls[0]![0] as {
      tree: Array<{ path: string; content?: string }>;
    };
    const readmeEntry = createTreeCall.tree.find((f) => f.path === 'README.md');
    expect(readmeEntry?.content).toContain('My Great Novel');
    expect(readmeEntry?.content).toContain('NOVEL');
    expect(readmeEntry?.content).toContain('proj-001');
  });

  it('creates eleven entries in the tree', async () => {
    await client.createScaffold(repo, projectConfig);

    const createTreeCall = mockOctokit.git.createTree.mock.calls[0]![0] as {
      tree: unknown[];
    };
    expect(createTreeCall.tree).toHaveLength(11);
  });

  it('retries getRef with backoff when repo is not ready (404)', async () => {
    vi.useFakeTimers();
    const notFoundError = new Error('Not Found') as Error & { status: number };
    notFoundError.status = 404;

    mockOctokit.git.getRef
      .mockRejectedValueOnce(notFoundError)
      .mockRejectedValueOnce(notFoundError)
      .mockResolvedValueOnce({ data: { object: { sha: 'base-commit-sha' } } });

    const promise = client.createScaffold(repo, projectConfig);

    // Advance past the first retry delay (1s)
    await vi.advanceTimersByTimeAsync(1000);
    // Advance past the second retry delay (2s)
    await vi.advanceTimersByTimeAsync(2000);

    await promise;

    expect(mockOctokit.git.getRef).toHaveBeenCalledTimes(3);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'github.createScaffold: repo not ready, retrying getRef',
      expect.objectContaining({ attempt: 1, delayMs: 1000 }),
    );
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'github.createScaffold: repo not ready, retrying getRef',
      expect.objectContaining({ attempt: 2, delayMs: 2000 }),
    );
    expect(mockOctokit.git.createTree).toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('throws after exhausting all getRef retry attempts', async () => {
    vi.useFakeTimers();
    const makeError = () => {
      const e = new Error('Not Found') as Error & { status: number };
      e.status = 404;
      return e;
    };

    mockOctokit.git.getRef
      .mockRejectedValueOnce(makeError())
      .mockRejectedValueOnce(makeError())
      .mockRejectedValueOnce(makeError())
      .mockRejectedValueOnce(makeError());

    // Capture the rejection immediately to prevent unhandled rejection warnings
    let caughtError: unknown;
    const promise = client.createScaffold(repo, projectConfig).catch((e) => { caughtError = e; });

    // Advance through all retry delays: 1s + 2s + 4s
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(4000);

    await promise;

    expect(caughtError).toBeDefined();
    expect((caughtError as Error).message).toBe('Not Found');
    expect(mockOctokit.git.getRef).toHaveBeenCalledTimes(4);
    expect(mockOctokit.git.createTree).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('includes publishing files with project-specific content', async () => {
    await client.createScaffold(repo, projectConfig);

    const createTreeCall = mockOctokit.git.createTree.mock.calls[0]![0] as {
      tree: Array<{ path: string; content?: string }>;
    };

    const metadataEntry = createTreeCall.tree.find((f) => f.path === 'metadata.yaml');
    expect(metadataEntry?.content).toContain('My Great Novel');
    expect(metadataEntry?.content).toContain('Quinn Halbrook');

    const kdpEntry = createTreeCall.tree.find((f) => f.path === 'kdp.yaml');
    expect(kdpEntry?.content).toContain('My Great Novel');
    expect(kdpEntry?.content).toContain('Quinn Halbrook');

    const workflowEntry = createTreeCall.tree.find((f) => f.path === '.github/workflows/build-book.yml');
    expect(workflowEntry?.content).toContain('my-book.epub');
    expect(workflowEntry?.content).toContain('workflow_dispatch');
    expect(workflowEntry?.content).not.toContain('push:');

    const publishingEntry = createTreeCall.tree.find((f) => f.path === 'PUBLISHING.md');
    expect(publishingEntry?.content).toContain('my-book.epub');
  });
});

describe('GitHubClient.createIssue', () => {
  it('calls issues.create and returns normalized result', async () => {
    mockOctokit.issues.create.mockResolvedValue({
      data: {
        number: 42,
        title: 'Chapter 1',
        body: 'Write chapter 1',
        state: 'open',
        labels: [{ name: 'chapter' }],
        html_url: 'https://github.com/my-org/my-book/issues/42',
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    });

    const result = await client.createIssue(repo, 'Chapter 1', 'Write chapter 1', ['chapter']);

    expect(mockOctokit.issues.create).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      title: 'Chapter 1',
      body: 'Write chapter 1',
      labels: ['chapter'],
    });
    expect(result.number).toBe(42);
    expect(result.labels).toEqual([{ name: 'chapter' }]);
  });
});

describe('GitHubClient.updateIssue', () => {
  it('calls issues.update with update fields', async () => {
    mockOctokit.issues.update.mockResolvedValue({
      data: {
        number: 42,
        title: 'Chapter 1 Updated',
        body: 'Updated body',
        state: 'open',
        labels: [],
        html_url: 'https://github.com/my-org/my-book/issues/42',
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-02T00:00:00Z',
      },
    });

    const result = await client.updateIssue(repo, 42, { title: 'Chapter 1 Updated' });

    expect(mockOctokit.issues.update).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'my-org',
        repo: 'my-book',
        issue_number: 42,
        title: 'Chapter 1 Updated',
      }),
    );
    expect(result.title).toBe('Chapter 1 Updated');
  });
});

describe('GitHubClient.closeIssue', () => {
  it('calls issues.update with state closed', async () => {
    mockOctokit.issues.update.mockResolvedValue({
      data: {
        number: 42,
        title: 'Chapter 1',
        body: null,
        state: 'closed',
        labels: [],
        html_url: '',
        created_at: '',
        updated_at: '',
      },
    });

    await client.closeIssue(repo, 42);

    expect(mockOctokit.issues.update).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      issue_number: 42,
      state: 'closed',
    });
  });
});

describe('GitHubClient.getIssue', () => {
  it('calls issues.get and returns normalized result', async () => {
    mockOctokit.issues.get.mockResolvedValue({
      data: {
        number: 42,
        title: 'Chapter 1',
        body: 'Some body',
        state: 'open',
        labels: [{ name: 'chapter' }, { name: 'writing' }],
        html_url: 'https://github.com/my-org/my-book/issues/42',
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    });

    const result = await client.getIssue(repo, 42);

    expect(mockOctokit.issues.get).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      issue_number: 42,
    });
    expect(result.number).toBe(42);
    expect(result.labels).toEqual([{ name: 'chapter' }, { name: 'writing' }]);
  });
});

describe('GitHubClient.listIssues', () => {
  it('calls issues.listForRepo with labels joined', async () => {
    mockOctokit.issues.listForRepo.mockResolvedValue({
      data: [
        {
          number: 1,
          title: 'Issue 1',
          body: null,
          state: 'open',
          labels: [{ name: 'chapter' }],
          html_url: '',
          created_at: '',
          updated_at: '',
        },
      ],
    });

    const results = await client.listIssues(repo, ['chapter', 'writing']);

    expect(mockOctokit.issues.listForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'my-org',
        repo: 'my-book',
        labels: 'chapter,writing',
        state: 'all',
      }),
    );
    expect(results).toHaveLength(1);
    expect(results[0]!.number).toBe(1);
  });

  it('calls issues.listForRepo without labels when omitted', async () => {
    mockOctokit.issues.listForRepo.mockResolvedValue({ data: [] });

    await client.listIssues(repo);

    const call = mockOctokit.issues.listForRepo.mock.calls[0]![0] as Record<string, unknown>;
    expect(call['labels']).toBeUndefined();
  });
});

describe('GitHubClient.createPR', () => {
  it('calls pulls.create and returns normalized result', async () => {
    mockOctokit.pulls.create.mockResolvedValue({
      data: {
        number: 10,
        title: 'Chapter 1',
        body: 'Writes chapter 1',
        state: 'open',
        html_url: 'https://github.com/my-org/my-book/pull/10',
        head: { ref: 'chapter-1', sha: 'abc123' },
        base: { ref: 'main', sha: 'def456' },
        merged: false,
        merged_at: null,
      },
    });

    const result = await client.createPR(repo, 'chapter-1', 'main', 'Chapter 1', 'Content');

    expect(mockOctokit.pulls.create).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      head: 'chapter-1',
      base: 'main',
      title: 'Chapter 1',
      body: 'Content',
    });
    expect(result.number).toBe(10);
    expect(result.head.ref).toBe('chapter-1');
  });
});

describe('GitHubClient.getPR', () => {
  it('calls pulls.get and returns normalized result', async () => {
    mockOctokit.pulls.get.mockResolvedValue({
      data: {
        number: 10,
        title: 'Chapter 1',
        body: null,
        state: 'closed',
        html_url: 'https://github.com/my-org/my-book/pull/10',
        head: { ref: 'chapter-1', sha: 'abc123' },
        base: { ref: 'main', sha: 'def456' },
        merged: true,
        merged_at: '2024-01-05T00:00:00Z',
      },
    });

    const result = await client.getPR(repo, 10);

    expect(mockOctokit.pulls.get).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      pull_number: 10,
    });
    expect(result.merged).toBe(true);
    expect(result.merged_at).toBe('2024-01-05T00:00:00Z');
  });
});

describe('GitHubClient.mergePR', () => {
  it('calls pulls.merge with correct merge method', async () => {
    mockOctokit.pulls.merge.mockResolvedValue({
      data: { sha: 'merge-sha', merged: true, message: 'Pull Request successfully merged' },
    });

    const result = await client.mergePR(repo, 10, 'squash');

    expect(mockOctokit.pulls.merge).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      pull_number: 10,
      merge_method: 'squash',
    });
    expect(result.merged).toBe(true);
    expect(result.sha).toBe('merge-sha');
  });
});

describe('GitHubClient.addPRComment', () => {
  it('calls issues.createComment with pr number', async () => {
    mockOctokit.issues.createComment.mockResolvedValue({ data: {} });

    await client.addPRComment(repo, 10, 'LGTM!');

    expect(mockOctokit.issues.createComment).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      issue_number: 10,
      body: 'LGTM!',
    });
  });
});

describe('GitHubClient.listPRFiles', () => {
  it('calls pulls.listFiles and returns normalized file list', async () => {
    mockOctokit.pulls.listFiles.mockResolvedValue({
      data: [
        {
          filename: 'manuscript/chapter-1.md',
          status: 'added',
          additions: 100,
          deletions: 0,
          changes: 100,
          patch: '@@ ... @@',
        },
      ],
    });

    const files = await client.listPRFiles(repo, 10);

    expect(mockOctokit.pulls.listFiles).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      pull_number: 10,
    });
    expect(files).toHaveLength(1);
    expect(files[0]!.filename).toBe('manuscript/chapter-1.md');
    expect(files[0]!.additions).toBe(100);
  });
});

describe('GitHubClient.getPRDiff', () => {
  it('calls request with diff accept header and returns data', async () => {
    mockOctokit.request.mockResolvedValue({ data: 'diff --git a/file b/file\n' });

    const diff = await client.getPRDiff(repo, 10);

    expect(mockOctokit.request).toHaveBeenCalledWith(
      'GET /repos/{owner}/{repo}/pulls/{pull_number}',
      expect.objectContaining({
        owner: 'my-org',
        repo: 'my-book',
        pull_number: 10,
        headers: { accept: 'application/vnd.github.diff' },
      }),
    );
    expect(diff).toBe('diff --git a/file b/file\n');
  });
});

describe('GitHubClient.getFileContent', () => {
  it('calls repos.getContent and returns file data', async () => {
    mockOctokit.repos.getContent.mockResolvedValue({
      data: {
        type: 'file',
        path: 'README.md',
        content: Buffer.from('# Hello').toString('base64'),
        sha: 'file-sha',
        encoding: 'base64',
      },
    });

    const file = await client.getFileContent(repo, 'README.md');

    expect(mockOctokit.repos.getContent).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      path: 'README.md',
    });
    expect(file.sha).toBe('file-sha');
    expect(file.path).toBe('README.md');
  });

  it('passes ref when provided', async () => {
    mockOctokit.repos.getContent.mockResolvedValue({
      data: {
        type: 'file',
        path: 'README.md',
        content: '',
        sha: 'sha',
        encoding: 'base64',
      },
    });

    await client.getFileContent(repo, 'README.md', 'chapter-1');

    expect(mockOctokit.repos.getContent).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      path: 'README.md',
      ref: 'chapter-1',
    });
  });

  it('throws when path is a directory', async () => {
    mockOctokit.repos.getContent.mockResolvedValue({ data: [] });

    await expect(client.getFileContent(repo, 'src')).rejects.toThrow('not a file');
  });
});

describe('GitHubClient.createOrUpdateFile', () => {
  it('creates a new file when it does not exist', async () => {
    mockOctokit.repos.getContent.mockRejectedValue(new Error('Not Found'));
    mockOctokit.repos.createOrUpdateFileContents.mockResolvedValue({ data: {} });

    await client.createOrUpdateFile(repo, 'notes/ideas.md', 'some content', 'add notes');

    expect(mockOctokit.repos.createOrUpdateFileContents).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'my-org',
        repo: 'my-book',
        path: 'notes/ideas.md',
        message: 'add notes',
        content: Buffer.from('some content').toString('base64'),
      }),
    );
    const call = mockOctokit.repos.createOrUpdateFileContents.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(call['sha']).toBeUndefined();
  });

  it('updates an existing file with its sha', async () => {
    mockOctokit.repos.getContent.mockResolvedValue({
      data: {
        type: 'file',
        path: 'notes/ideas.md',
        content: Buffer.from('old').toString('base64'),
        sha: 'existing-sha',
        encoding: 'base64',
      },
    });
    mockOctokit.repos.createOrUpdateFileContents.mockResolvedValue({ data: {} });

    await client.createOrUpdateFile(repo, 'notes/ideas.md', 'new content', 'update notes');

    const call = mockOctokit.repos.createOrUpdateFileContents.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(call['sha']).toBe('existing-sha');
  });

  it('passes branch when provided', async () => {
    mockOctokit.repos.getContent.mockRejectedValue(new Error('Not Found'));
    mockOctokit.repos.createOrUpdateFileContents.mockResolvedValue({ data: {} });

    await client.createOrUpdateFile(
      repo,
      'notes/ideas.md',
      'content',
      'add notes',
      'chapter-1',
    );

    const call = mockOctokit.repos.createOrUpdateFileContents.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(call['branch']).toBe('chapter-1');
  });
});

describe('GitHubClient.createBranch', () => {
  it('gets the source ref sha and creates the new branch', async () => {
    mockOctokit.git.getRef.mockResolvedValue({
      data: { object: { sha: 'source-sha' } },
    });
    mockOctokit.git.createRef.mockResolvedValue({ data: {} });

    await client.createBranch(repo, 'chapter-1');

    expect(mockOctokit.git.getRef).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      ref: 'heads/main',
    });
    expect(mockOctokit.git.createRef).toHaveBeenCalledWith({
      owner: 'my-org',
      repo: 'my-book',
      ref: 'refs/heads/chapter-1',
      sha: 'source-sha',
    });
  });

  it('uses the provided fromRef when given', async () => {
    mockOctokit.git.getRef.mockResolvedValue({
      data: { object: { sha: 'other-sha' } },
    });
    mockOctokit.git.createRef.mockResolvedValue({ data: {} });

    await client.createBranch(repo, 'chapter-2', 'chapter-1');

    expect(mockOctokit.git.getRef).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 'heads/chapter-1' }),
    );
    expect(mockOctokit.git.createRef).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: 'refs/heads/chapter-2',
        sha: 'other-sha',
      }),
    );
  });

  it('handles fromRef already prefixed with heads/', async () => {
    mockOctokit.git.getRef.mockResolvedValue({
      data: { object: { sha: 'sha' } },
    });
    mockOctokit.git.createRef.mockResolvedValue({ data: {} });

    await client.createBranch(repo, 'new-branch', 'heads/main');

    expect(mockOctokit.git.getRef).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 'heads/main' }),
    );
  });
});
