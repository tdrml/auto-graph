import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: vi.fn(),
    TaskGraphService: vi.fn(),
    RepoLockService: vi.fn(),
    createGitHubClient: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import {
  ProjectService,
  TaskGraphService,
  RepoLockService,
  createGitHubClient,
  enqueue,
  ProjectType,
} from '@auto-graph/core';
import { handler } from '../merge-chapter.js';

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

// 30 000-word target with 20 % tolerance => min 24 000, max 36 000
// We'll use a content with a known word count.
function makeContent(wordCount: number): string {
  return Array(wordCount).fill('word').join(' ');
}

const CHAPTER_WORD_COUNT = 30000; // exactly on target
const chapterContent = makeContent(CHAPTER_WORD_COUNT);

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

function makeApprovalReview() {
  return {
    id: 1,
    state: 'APPROVED' as const,
    body: 'Looks great!',
    submitted_at: '2024-01-02T00:00:00.000Z',
    user: { login: 'editor' },
  };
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
  updateWordCount: ReturnType<typeof vi.fn>;
};
let mockTaskGraphServiceMethods: {
  getLatest: ReturnType<typeof vi.fn>;
  updateNodeStatus: ReturnType<typeof vi.fn>;
};
let mockRepoLockServiceMethods: {
  release: ReturnType<typeof vi.fn>;
};
let mockGitHubClientMethods: {
  getFileContent: ReturnType<typeof vi.fn>;
  listPRReviews: ReturnType<typeof vi.fn>;
  listPRComments: ReturnType<typeof vi.fn>;
  mergePR: ReturnType<typeof vi.fn>;
  addPRComment: ReturnType<typeof vi.fn>;
  closeIssue: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockProjectServiceMethods = {
    get: vi.fn().mockResolvedValue(validProject),
    updateWordCount: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectServiceMethods as never);

  mockTaskGraphServiceMethods = {
    getLatest: vi.fn().mockResolvedValue(validTaskGraph),
    updateNodeStatus: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphServiceMethods as never);

  mockRepoLockServiceMethods = {
    release: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(RepoLockService).mockImplementation(() => mockRepoLockServiceMethods as never);

  mockGitHubClientMethods = {
    getFileContent: vi.fn().mockResolvedValue(makeFileContent(chapterContent)),
    listPRReviews: vi.fn().mockResolvedValue([makeApprovalReview()]),
    listPRComments: vi.fn().mockResolvedValue([]),
    mergePR: vi.fn().mockResolvedValue({ sha: 'abc123', merged: true, message: 'merged' }),
    addPRComment: vi.fn().mockResolvedValue(undefined),
    closeIssue: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubClientMethods as never);

  vi.mocked(enqueue).mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Merge-ready happy path
// ---------------------------------------------------------------------------

describe('MERGE_CHAPTER — merge ready', () => {
  const workItem = {
    type: 'MERGE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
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

  it('fetches chapter content from the PR branch', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.getFileContent).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      'manuscript/chapter-01.md',
      'chapter-01',
    );
  });

  it('fetches PR reviews', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.listPRReviews).toHaveBeenCalledWith(
      { owner: 'test-org', repo: 'the-dark-tower' },
      42,
    );
  });

  it('merges the PR with squash merge method', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.mergePR).toHaveBeenCalledOnce();
    const [repo, prNum, method] = mockGitHubClientMethods.mergePR.mock.calls[0]!;
    expect(repo).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });
    expect(prNum).toBe(42);
    expect(method).toBe('squash');
  });

  it('updates node status to MERGED with word count', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockTaskGraphServiceMethods.updateNodeStatus).toHaveBeenCalledOnce();
    const [pid, version, nid, status, , , wordCount] =
      mockTaskGraphServiceMethods.updateNodeStatus.mock.calls[0]!;
    expect(pid).toBe('proj-123');
    expect(version).toBe(1);
    expect(nid).toBe('node-1');
    expect(status).toBe('MERGED');
    expect(wordCount).toBe(CHAPTER_WORD_COUNT);
  });

  it('closes the GitHub issue associated with the node', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.closeIssue).toHaveBeenCalledOnce();
    const [repo, issueNumber] = mockGitHubClientMethods.closeIssue.mock.calls[0]!;
    expect(repo).toEqual({ owner: 'test-org', repo: 'the-dark-tower' });
    expect(issueNumber).toBe(10);
  });

  it('updates the project totalWordCount', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockProjectServiceMethods.updateWordCount).toHaveBeenCalledOnce();
    const [pid, total] = mockProjectServiceMethods.updateWordCount.mock.calls[0]!;
    expect(pid).toBe('proj-123');
    expect(total).toBe(CHAPTER_WORD_COUNT);
  });

  it('accumulates totalWordCount from previously merged chapters', async () => {
    const taskGraphWithMergedChapter = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-0',
          chapterNumber: 0,
          title: 'Prologue',
          status: 'MERGED' as const,
          dependencies: [],
          revisionRound: 0,
          wordCount: 5000,
        },
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'The Gunslinger',
          status: 'REVIEWING' as const,
          dependencies: ['node-0'],
          revisionRound: 0,
          issueNumber: 10,
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphWithMergedChapter);

    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    const [, total] = mockProjectServiceMethods.updateWordCount.mock.calls[0]!;
    expect(total).toBe(5000 + CHAPTER_WORD_COUNT);
  });

  it('releases the repo lock after merge', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockRepoLockServiceMethods.release).toHaveBeenCalledOnce();
    expect(mockRepoLockServiceMethods.release).toHaveBeenCalledWith('the-dark-tower');
  });

  it('enqueues CONTINUITY_CHECK with projectId and nodeId', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [queueUrl, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(queueUrl).toBe(baseEnv.SQS_QUEUE_URL_PREFIX);
    expect(enqueuedItem.type).toBe('CONTINUITY_CHECK');
    if (enqueuedItem.type === 'CONTINUITY_CHECK') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
    }
  });

  it('does not post a PR comment on successful merge', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.addPRComment).not.toHaveBeenCalled();
  });

  it('does not return batch failures on success', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    const result = await handler(event, {} as never, () => {});
    expect(result).toBeUndefined();
  });

  it('skips closeIssue when node has no issueNumber', async () => {
    const taskGraphNoIssue = {
      ...validTaskGraph,
      nodes: [
        {
          nodeId: 'node-1',
          chapterNumber: 1,
          title: 'The Gunslinger',
          status: 'REVIEWING' as const,
          dependencies: [],
          revisionRound: 0,
          // no issueNumber
        },
      ],
    };
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(taskGraphNoIssue);

    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.closeIssue).not.toHaveBeenCalled();
    expect(mockGitHubClientMethods.mergePR).toHaveBeenCalledOnce();
  });

  it('uses most recent review when multiple reviews exist', async () => {
    mockGitHubClientMethods.listPRReviews.mockResolvedValueOnce([
      {
        id: 1,
        state: 'CHANGES_REQUESTED',
        body: 'Earlier review.',
        submitted_at: '2024-01-01T00:00:00.000Z',
        user: { login: 'editor' },
      },
      {
        id: 2,
        state: 'APPROVED',
        body: 'Approved after revision.',
        submitted_at: '2024-01-02T00:00:00.000Z',
        user: { login: 'editor' },
      },
    ]);

    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.mergePR).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Not ready — word count failure
// ---------------------------------------------------------------------------

describe('MERGE_CHAPTER — not ready: word count failure', () => {
  const workItem = {
    type: 'MERGE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
  };

  beforeEach(() => {
    // Content with too few words (below 80% of 30000 = 24000)
    const shortContent = makeContent(1000);
    mockGitHubClientMethods.getFileContent.mockResolvedValue(makeFileContent(shortContent));
    // Editorial is approved — only word count fails
    mockGitHubClientMethods.listPRReviews.mockResolvedValue([makeApprovalReview()]);
  });

  it('posts a PR comment explaining the blocking criteria', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.addPRComment).toHaveBeenCalledOnce();
    const [, , body] = mockGitHubClientMethods.addPRComment.mock.calls[0]!;
    expect(body).toContain('not ready');
    expect(body).toContain('below minimum');
  });

  it('re-enqueues REVISE_CHAPTER when word count fails', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVISE_CHAPTER');
    if (enqueuedItem.type === 'REVISE_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(42);
      expect(enqueuedItem.revisionRound).toBe(1); // node.revisionRound(0) + 1
      expect(typeof enqueuedItem.reviewComments).toBe('string');
      expect(enqueuedItem.reviewComments.length).toBeGreaterThan(0);
    }
  });

  it('does not merge the PR when not ready', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.mergePR).not.toHaveBeenCalled();
  });

  it('does not update node status when not ready', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
  });

  it('does not close the issue when not ready', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.closeIssue).not.toHaveBeenCalled();
  });

  it('does not return batch failures', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    const result = await handler(event, {} as never, () => {});
    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Not ready — no editorial approval (PENDING)
// ---------------------------------------------------------------------------

describe('MERGE_CHAPTER — not ready: no editorial approval', () => {
  const workItem = {
    type: 'MERGE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
  };

  beforeEach(() => {
    // Content with correct word count — only approval is missing
    mockGitHubClientMethods.getFileContent.mockResolvedValue(makeFileContent(chapterContent));
    // No actionable reviews
    mockGitHubClientMethods.listPRReviews.mockResolvedValue([]);
  });

  it('posts a PR comment explaining that editorial approval is missing', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(mockGitHubClientMethods.addPRComment).toHaveBeenCalledOnce();
    const [, , body] = mockGitHubClientMethods.addPRComment.mock.calls[0]!;
    expect(body).toContain('not ready');
  });

  it('re-enqueues REVIEW_CHAPTER when editorial verdict is PENDING', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [queueUrl, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(queueUrl).toBe(baseEnv.SQS_QUEUE_URL_PREFIX);
    expect(enqueuedItem.type).toBe('REVIEW_CHAPTER');
    if (enqueuedItem.type === 'REVIEW_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(42);
    }
  });

  it('does not merge the PR when not ready', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.mergePR).not.toHaveBeenCalled();
  });

  it('does not return batch failures', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    const result = await handler(event, {} as never, () => {});
    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Not ready — CHANGES_REQUESTED
// ---------------------------------------------------------------------------

describe('MERGE_CHAPTER — not ready: changes requested', () => {
  const workItem = {
    type: 'MERGE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
  };

  beforeEach(() => {
    mockGitHubClientMethods.getFileContent.mockResolvedValue(makeFileContent(chapterContent));
    mockGitHubClientMethods.listPRReviews.mockResolvedValue([
      {
        id: 1,
        state: 'CHANGES_REQUESTED' as const,
        body: 'The pacing in scene two needs work.',
        submitted_at: '2024-01-02T00:00:00.000Z',
        user: { login: 'editor' },
      },
    ]);
  });

  it('re-enqueues REVISE_CHAPTER when editorial verdict is CHANGES_REQUESTED', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, enqueuedItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(enqueuedItem.type).toBe('REVISE_CHAPTER');
    if (enqueuedItem.type === 'REVISE_CHAPTER') {
      expect(enqueuedItem.projectId).toBe('proj-123');
      expect(enqueuedItem.nodeId).toBe('node-1');
      expect(enqueuedItem.prNumber).toBe(42);
      expect(enqueuedItem.revisionRound).toBe(1);
    }
  });

  it('does not merge the PR when changes requested', async () => {
    const event = makeEvent([makeRecord(workItem)]);
    await handler(event, {} as never, () => {});
    expect(mockGitHubClientMethods.mergePR).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('MERGE_CHAPTER — error handling', () => {
  const workItem = {
    type: 'MERGE_CHAPTER' as const,
    projectId: 'proj-123',
    nodeId: 'node-1',
    prNumber: 42,
  };

  it('returns batch failure when project is not found', async () => {
    mockProjectServiceMethods.get.mockResolvedValueOnce(undefined);

    const event = makeEvent([makeRecord(workItem, 'msg-missing')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-missing' }] });
    expect(mockGitHubClientMethods.mergePR).not.toHaveBeenCalled();
  });

  it('returns batch failure when task graph is not found', async () => {
    mockTaskGraphServiceMethods.getLatest.mockResolvedValueOnce(undefined);

    const event = makeEvent([makeRecord(workItem, 'msg-no-graph')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-graph' }] });
    expect(mockGitHubClientMethods.mergePR).not.toHaveBeenCalled();
  });

  it('returns batch failure when node is not found in task graph', async () => {
    const event = makeEvent([makeRecord({ ...workItem, nodeId: 'node-999' }, 'msg-no-node')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-no-node' }] });
  });

  it('returns batch failure when getFileContent fails', async () => {
    mockGitHubClientMethods.getFileContent.mockRejectedValueOnce(new Error('GitHub error'));

    const event = makeEvent([makeRecord(workItem, 'msg-gh-fail')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-gh-fail' }] });
    expect(mockGitHubClientMethods.mergePR).not.toHaveBeenCalled();
  });

  it('returns batch failure when mergePR fails', async () => {
    mockGitHubClientMethods.mergePR.mockRejectedValueOnce(new Error('merge conflict'));

    const event = makeEvent([makeRecord(workItem, 'msg-merge-fail')]);
    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-merge-fail' }] });
    expect(mockTaskGraphServiceMethods.updateNodeStatus).not.toHaveBeenCalled();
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

  it('reports non-MERGE_CHAPTER work items as batch failures', async () => {
    const wrongItem = { type: 'PLAN_CHAPTERS' as const, projectId: 'proj-123' };
    const event = makeEvent([makeRecord(wrongItem)]);

    const result = await handler(event, {} as never, () => {});

    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'msg-1' }] });
    expect(mockProjectServiceMethods.get).not.toHaveBeenCalled();
    expect(mockGitHubClientMethods.mergePR).not.toHaveBeenCalled();
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
