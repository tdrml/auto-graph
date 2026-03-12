import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@aws-sdk/client-sfn', () => ({
  SFNClient: vi.fn().mockImplementation(() => ({ send: vi.fn().mockResolvedValue({}) })),
  StartExecutionCommand: vi.fn(),
}));

vi.mock('@aws-sdk/client-sns', () => ({
  SNSClient: vi.fn().mockImplementation(() => ({ send: vi.fn().mockResolvedValue({}) })),
  PublishCommand: vi.fn(),
}));

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    RateLimitService: vi.fn(),
    AgentRunService: vi.fn(),
    TaskGraphService: vi.fn(),
    ProjectService: vi.fn(),
    createGitHubClient: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import {
  RateLimitService,
  AgentRunService,
  TaskGraphService,
  ProjectService,
  createGitHubClient,
  enqueue,
} from '@auto-graph/core';
import type { AgentRunItem } from '@auto-graph/core';
import { SFNClient } from '@aws-sdk/client-sfn';
import { SNSClient } from '@aws-sdk/client-sns';
import { handler } from '../rate-limit-recovery.js';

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
  RATE_LIMIT_WAITER_ARN: 'arn:aws:states:us-east-1:123:stateMachine:test-rate-limit-waiter',
  ALERTS_TOPIC_ARN: 'arn:aws:sns:us-east-1:123:test-rate-limit-alerts',
};

function makeRateLimitedRun(overrides: Record<string, unknown> = {}): AgentRunItem {
  const base: Record<string, unknown> = {
    runId: 'run-1',
    projectId: 'proj-123',
    taskArn: 'arn:aws:ecs:us-east-1:123:task/test/task-1',
    workerType: 'writer',
    nodeId: 'node-1',
    status: 'RATE_LIMITED',
    startedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
  // Strip undefined values to satisfy exactOptionalPropertyTypes
  for (const key of Object.keys(base)) {
    if (base[key] === undefined) delete base[key];
  }
  return base as unknown as AgentRunItem;
}

const validTaskGraph = {
  projectId: 'proj-123',
  version: 1,
  nodes: [
    {
      nodeId: 'node-1',
      chapterNumber: 1,
      title: 'The Gunslinger',
      status: 'WRITING' as const,
      dependencies: [],
      revisionRound: 2,
    },
  ],
  edges: [],
  createdAt: '2024-01-01T00:00:00.000Z',
};

const validProject = {
  projectId: 'proj-123',
  repoName: 'the-dark-tower',
  status: 'WRITING',
};

let mockRateLimitMethods: {
  getBackoff: ReturnType<typeof vi.fn>;
  resetBackoff: ReturnType<typeof vi.fn>;
  listRateLimitedRuns: ReturnType<typeof vi.fn>;
};
let mockAgentRunMethods: {
  updateStatus: ReturnType<typeof vi.fn>;
};
let mockTaskGraphMethods: {
  getLatest: ReturnType<typeof vi.fn>;
};
let mockProjectMethods: {
  get: ReturnType<typeof vi.fn>;
};
let mockGitHubMethods: {
  listPullRequests: ReturnType<typeof vi.fn>;
};
let mockSfnSend: ReturnType<typeof vi.fn>;
let mockSnsSend: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockRateLimitMethods = {
    getBackoff: vi.fn().mockResolvedValue(undefined),
    resetBackoff: vi.fn().mockResolvedValue(undefined),
    listRateLimitedRuns: vi.fn().mockResolvedValue([]),
  };
  vi.mocked(RateLimitService).mockImplementation(() => mockRateLimitMethods as never);

  mockAgentRunMethods = {
    updateStatus: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(AgentRunService).mockImplementation(() => mockAgentRunMethods as never);

  mockTaskGraphMethods = {
    getLatest: vi.fn().mockResolvedValue(validTaskGraph),
  };
  vi.mocked(TaskGraphService).mockImplementation(() => mockTaskGraphMethods as never);

  mockProjectMethods = {
    get: vi.fn().mockResolvedValue(validProject),
  };
  vi.mocked(ProjectService).mockImplementation(() => mockProjectMethods as never);

  mockGitHubMethods = {
    listPullRequests: vi.fn().mockResolvedValue([{ number: 7 }]),
  };
  vi.mocked(createGitHubClient).mockReturnValue(mockGitHubMethods as never);

  mockSfnSend = vi.fn().mockResolvedValue({});
  vi.mocked(SFNClient).mockImplementation(() => ({ send: mockSfnSend }) as never);

  mockSnsSend = vi.fn().mockResolvedValue({});
  vi.mocked(SNSClient).mockImplementation(() => ({ send: mockSnsSend }) as never);
});

// ---------------------------------------------------------------------------
// Reschedule — backoff still active
// ---------------------------------------------------------------------------

describe('rate-limit-recovery — reschedule', () => {
  it('returns RESCHEDULED when backoff is still in the future', async () => {
    const futureDate = new Date(Date.now() + 3_600_000).toISOString();
    mockRateLimitMethods.getBackoff.mockResolvedValue({
      backoffUntil: futureDate,
      consecutiveFailures: 2,
      lastFailureAt: '2024-01-01T00:00:00.000Z',
    });

    const result = await handler({ backoffUntil: futureDate } as never);

    expect(result).toEqual({ status: 'RESCHEDULED' });
  });

  it('starts a new waiter SFN execution on reschedule', async () => {
    const futureDate = new Date(Date.now() + 3_600_000).toISOString();
    mockRateLimitMethods.getBackoff.mockResolvedValue({
      backoffUntil: futureDate,
      consecutiveFailures: 2,
      lastFailureAt: '2024-01-01T00:00:00.000Z',
    });

    await handler({ backoffUntil: futureDate } as never);

    expect(mockSfnSend).toHaveBeenCalledOnce();
  });

  it('does not scan for rate-limited runs on reschedule', async () => {
    const futureDate = new Date(Date.now() + 3_600_000).toISOString();
    mockRateLimitMethods.getBackoff.mockResolvedValue({
      backoffUntil: futureDate,
      consecutiveFailures: 2,
      lastFailureAt: '2024-01-01T00:00:00.000Z',
    });

    await handler({ backoffUntil: futureDate } as never);

    expect(mockRateLimitMethods.listRateLimitedRuns).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Recovery — backoff expired
// ---------------------------------------------------------------------------

describe('rate-limit-recovery — full recovery', () => {
  it('returns RECOVERED when backoff expired and no runs found', async () => {
    const result = await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);
    expect(result).toEqual({ status: 'RECOVERED' });
  });

  it('re-enqueues outliner run as GENERATE_OUTLINE', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ workerType: 'outliner', nodeId: undefined }),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toEqual({ type: 'GENERATE_OUTLINE', projectId: 'proj-123' });
  });

  it('re-enqueues writer run as TRIGGER_CHAPTER with chapterNumber', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ workerType: 'writer', nodeId: 'node-1' }),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toMatchObject({
      type: 'TRIGGER_CHAPTER',
      projectId: 'proj-123',
      nodeId: 'node-1',
      chapterNumber: 1,
    });
  });

  it('re-enqueues editor run as REVIEW_CHAPTER with PR number', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ workerType: 'editor', nodeId: 'node-1' }),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    const [, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toMatchObject({
      type: 'REVIEW_CHAPTER',
      projectId: 'proj-123',
      nodeId: 'node-1',
      prNumber: 7,
    });
  });

  it('re-enqueues reviser run as REVISE_CHAPTER with revisionRound', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ workerType: 'reviser', nodeId: 'node-1' }),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    const [, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toMatchObject({
      type: 'REVISE_CHAPTER',
      projectId: 'proj-123',
      nodeId: 'node-1',
      prNumber: 7,
      revisionRound: 2,
    });
  });

  it('re-enqueues continuity-checker run as CONTINUITY_CHECK', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ workerType: 'continuity-checker', nodeId: 'node-1' }),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    const [, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toEqual({
      type: 'CONTINUITY_CHECK',
      projectId: 'proj-123',
      nodeId: 'node-1',
    });
  });

  it('re-enqueues auditor run as CONTINUITY_AUDIT', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ workerType: 'auditor', nodeId: undefined }),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    const [, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(workItem).toEqual({ type: 'CONTINUITY_AUDIT', projectId: 'proj-123' });
  });

  it('marks recovered runs as FAILED', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ runId: 'run-1' }),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(mockAgentRunMethods.updateStatus).toHaveBeenCalledOnce();
    const [runId, status] = mockAgentRunMethods.updateStatus.mock.calls[0]!;
    expect(runId).toBe('run-1');
    expect(status).toBe('FAILED');
  });

  it('resets the circuit breaker after full recovery', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun(),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(mockRateLimitMethods.resetBackoff).toHaveBeenCalledOnce();
  });

  it('publishes SNS notification on recovery', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun(),
    ]);

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(mockSnsSend).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Partial recovery
// ---------------------------------------------------------------------------

describe('rate-limit-recovery — partial failure', () => {
  it('returns PARTIAL when some runs fail to re-enqueue', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ runId: 'run-ok', workerType: 'outliner', nodeId: undefined }),
      makeRateLimitedRun({ runId: 'run-bad', workerType: 'writer', nodeId: 'node-1' }),
    ]);
    // First enqueue succeeds, second fails
    vi.mocked(enqueue)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('SQS error'));

    const result = await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(result).toEqual({ status: 'PARTIAL' });
  });

  it('does NOT reset circuit breaker on partial failure', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ runId: 'run-bad', workerType: 'writer', nodeId: 'node-1' }),
    ]);
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));
    // getBackoff called again for rescheduling
    mockRateLimitMethods.getBackoff.mockResolvedValue({
      backoffUntil: new Date(Date.now() + 3_600_000).toISOString(),
      consecutiveFailures: 1,
      lastFailureAt: '2024-01-01T00:00:00.000Z',
    });

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(mockRateLimitMethods.resetBackoff).not.toHaveBeenCalled();
  });

  it('re-schedules the waiter SFN on partial failure', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ runId: 'run-bad', workerType: 'writer', nodeId: 'node-1' }),
    ]);
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS error'));
    mockRateLimitMethods.getBackoff.mockResolvedValue({
      backoffUntil: new Date(Date.now() + 3_600_000).toISOString(),
      consecutiveFailures: 1,
      lastFailureAt: '2024-01-01T00:00:00.000Z',
    });

    await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(mockSfnSend).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Unknown worker type
// ---------------------------------------------------------------------------

describe('rate-limit-recovery — unknown worker type', () => {
  it('treats unknown worker type as partial failure', async () => {
    mockRateLimitMethods.listRateLimitedRuns.mockResolvedValue([
      makeRateLimitedRun({ workerType: 'unknown-type' as never }),
    ]);
    // First call (initial check) returns undefined/expired so we reach recovery.
    // Second call (partial failure rescheduling) returns a future date.
    mockRateLimitMethods.getBackoff
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({
        backoffUntil: new Date(Date.now() + 3_600_000).toISOString(),
        consecutiveFailures: 1,
        lastFailureAt: '2024-01-01T00:00:00.000Z',
      });

    const result = await handler({ backoffUntil: '2024-01-01T00:00:00.000Z' } as never);

    expect(result).toEqual({ status: 'PARTIAL' });
    expect(mockRateLimitMethods.resetBackoff).not.toHaveBeenCalled();
  });
});
