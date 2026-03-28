import { vi } from 'vitest';
import type { PRReview } from '@auto-graph/core';

export const APPROVED_REVIEW: PRReview = {
  id: 1,
  state: 'APPROVED',
  body: 'Looks great!',
  submitted_at: '2024-01-01T00:00:00Z',
  user: { login: 'editor-bot' },
};

export const CHANGES_REQUESTED_REVIEW: PRReview = {
  id: 2,
  state: 'CHANGES_REQUESTED',
  body: 'Please strengthen the opening scene and add more character depth.',
  submitted_at: '2024-01-01T00:00:00Z',
  user: { login: 'editor-bot' },
};

const DEFAULT_PR = {
  number: 7,
  title: 'Chapter 01: The Beginning',
  body: null,
  state: 'open',
  html_url: 'https://github.com/test-org/the-test-novel/pull/7',
  head: { ref: 'chapter-01', sha: 'head-sha-abc' },
  base: { ref: 'main', sha: 'base-sha-xyz' },
  merged: false,
  merged_at: null,
};

const DEFAULT_REPO = {
  id: 42,
  name: 'the-test-novel',
  full_name: 'test-org/the-test-novel',
  html_url: 'https://github.com/test-org/the-test-novel',
  clone_url: 'https://github.com/test-org/the-test-novel.git',
  ssh_url: 'git@github.com:test-org/the-test-novel.git',
};

function toBase64(content: string): string {
  return Buffer.from(content).toString('base64');
}

function makeFileContent(path: string, content: string) {
  return {
    path,
    content: toBase64(content),
    sha: `sha-${Buffer.from(path).toString('hex').slice(0, 8)}`,
    encoding: 'base64' as const,
  };
}

/**
 * Mutable file content registry — tests can modify this to control what
 * GitHub returns for specific paths.
 */
export const fileContents: Map<string, string> = new Map([
  ['outline/master-outline.md', '# Master Outline\n\nChapter 1: The Beginning of the saga.'],
  ['outline/character-bible.md', '# Characters\n\nRoland: The gunslinger hero.'],
  ['outline/world-bible.md', '# World\n\nThe Mid-World, a decayed parallel universe.'],
  [
    'notes/task-graph.json',
    JSON.stringify({
      chapterCount: 1,
      nodes: [{ chapterId: 'chapter-01', chapterNumber: 1, title: 'The Beginning', estimatedWordCount: 5000, dependencies: [], batchId: 'batch-1' }],
      batches: [{ batchId: 'batch-1', chapterIds: ['chapter-01'], prerequisiteBatches: [] }],
    }),
  ],
  ['notes/continuity-state.json', JSON.stringify({ characters: [], timeline: [], plotThreads: [], worldState: {} })],
]);

let _issueCounter = 100;

export const mockGitHub = {
  createRepo: vi.fn().mockResolvedValue(DEFAULT_REPO),
  createScaffold: vi.fn().mockResolvedValue(undefined),
  addCollaborator: vi.fn().mockResolvedValue(undefined),
  createIssue: vi.fn().mockImplementation(
    async (_repo: unknown, title: string, body: string, labels: string[]) => {
      const number = _issueCounter++;
      return {
        number,
        title,
        body,
        state: 'open',
        labels: labels.map((l: string) => ({ name: l })),
        html_url: `https://github.com/test-org/the-test-novel/issues/${number}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    },
  ),
  closeIssue: vi.fn().mockResolvedValue(undefined),
  addPRComment: vi.fn().mockResolvedValue(undefined),
  getFileContent: vi.fn().mockImplementation(
    async (_repo: unknown, path: string, _ref?: string) => {
      const content = fileContents.get(path) ?? '';
      return makeFileContent(path, content);
    },
  ),
  listPullRequests: vi.fn().mockResolvedValue([DEFAULT_PR]),
  listPRReviews: vi.fn().mockResolvedValue([APPROVED_REVIEW]),
  listPRComments: vi.fn().mockResolvedValue([]),
  mergePR: vi.fn().mockResolvedValue({ sha: 'merge-sha-abc', merged: true, message: 'Merged' }),
  createBranch: vi.fn().mockResolvedValue(undefined),
  createPR: vi.fn().mockResolvedValue(DEFAULT_PR),
  getPR: vi.fn().mockResolvedValue(DEFAULT_PR),
  updateIssue: vi.fn().mockResolvedValue(undefined),
  listIssues: vi.fn().mockResolvedValue([]),
  listPRFiles: vi.fn().mockResolvedValue([]),
  getPRDiff: vi.fn().mockResolvedValue(''),
  createOrUpdateFile: vi.fn().mockResolvedValue(undefined),
};

export function resetMockGitHub(): void {
  _issueCounter = 100;

  mockGitHub.createRepo.mockReset().mockResolvedValue(DEFAULT_REPO);
  mockGitHub.createScaffold.mockReset().mockResolvedValue(undefined);
  mockGitHub.addCollaborator.mockReset().mockResolvedValue(undefined);
  mockGitHub.createIssue.mockReset().mockImplementation(
    async (_repo: unknown, title: string, body: string, labels: string[]) => {
      const number = _issueCounter++;
      return {
        number,
        title,
        body,
        state: 'open',
        labels: labels.map((l: string) => ({ name: l })),
        html_url: `https://github.com/test-org/the-test-novel/issues/${number}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    },
  );
  mockGitHub.closeIssue.mockReset().mockResolvedValue(undefined);
  mockGitHub.addPRComment.mockReset().mockResolvedValue(undefined);
  mockGitHub.getFileContent.mockReset().mockImplementation(
    async (_repo: unknown, path: string, _ref?: string) => {
      const content = fileContents.get(path) ?? '';
      return makeFileContent(path, content);
    },
  );
  mockGitHub.listPullRequests.mockReset().mockResolvedValue([DEFAULT_PR]);
  mockGitHub.listPRReviews.mockReset().mockResolvedValue([APPROVED_REVIEW]);
  mockGitHub.listPRComments.mockReset().mockResolvedValue([]);
  mockGitHub.mergePR.mockReset().mockResolvedValue({ sha: 'merge-sha-abc', merged: true, message: 'Merged' });
  mockGitHub.createBranch.mockReset().mockResolvedValue(undefined);
  mockGitHub.createPR.mockReset().mockResolvedValue(DEFAULT_PR);
  mockGitHub.getPR.mockReset().mockResolvedValue(DEFAULT_PR);
  mockGitHub.updateIssue.mockReset().mockResolvedValue(undefined);
  mockGitHub.listIssues.mockReset().mockResolvedValue([]);
  mockGitHub.listPRFiles.mockReset().mockResolvedValue([]);
  mockGitHub.getPRDiff.mockReset().mockResolvedValue('');
  mockGitHub.createOrUpdateFile.mockReset().mockResolvedValue(undefined);
}
