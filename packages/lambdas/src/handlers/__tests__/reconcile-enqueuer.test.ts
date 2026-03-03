import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    AgentRunService: vi.fn(),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import { AgentRunService, enqueue } from '@auto-graph/core';
import { handler } from '../reconcile-enqueuer.js';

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
  LOG_LEVEL: 'info',
};

function makeAgentRunItem(overrides: Partial<{
  runId: string;
  projectId: string;
  workerType: string;
  startedAt: string;
}> = {}) {
  return {
    runId: 'run-stalled-1',
    projectId: 'proj-123',
    taskArn: 'arn:aws:ecs:us-east-1:123:task/test/stalled-task',
    workerType: 'writer',
    nodeId: 'node-1',
    status: 'RUNNING',
    startedAt: new Date(Date.now() - 35 * 60 * 1000).toISOString(), // 35 minutes ago
    ...overrides,
  };
}

let mockAgentRunServiceMethods: {
  listStalled: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }

  mockAgentRunServiceMethods = {
    listStalled: vi.fn().mockResolvedValue([]),
  };
  vi.mocked(AgentRunService).mockImplementation(() => mockAgentRunServiceMethods as never);
  vi.mocked(enqueue).mockResolvedValue(undefined);
});

describe('reconcile-enqueuer — no stalled runs', () => {
  it('does not enqueue anything when no stalled runs exist', async () => {
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce([]);

    await handler(undefined);

    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('calls listStalled once', async () => {
    await handler(undefined);

    expect(mockAgentRunServiceMethods.listStalled).toHaveBeenCalledOnce();
  });
});

describe('reconcile-enqueuer — with stalled runs', () => {
  it('enqueues a RECONCILE work item for each stalled run', async () => {
    const stalledRuns = [
      makeAgentRunItem({ runId: 'run-1', projectId: 'proj-a' }),
      makeAgentRunItem({ runId: 'run-2', projectId: 'proj-b' }),
      makeAgentRunItem({ runId: 'run-3', projectId: 'proj-a' }),
    ];
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce(stalledRuns);

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(3);
  });

  it('enqueues RECONCILE with the correct projectId and runId', async () => {
    const stalledRun = makeAgentRunItem({ runId: 'run-stalled-99', projectId: 'proj-xyz' });
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce([stalledRun]);

    await handler(undefined);

    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [queueUrl, workItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(queueUrl).toBe(baseEnv.SQS_QUEUE_URL_PREFIX);
    expect(workItem).toEqual({
      type: 'RECONCILE',
      projectId: 'proj-xyz',
      runId: 'run-stalled-99',
    });
  });

  it('enqueues all stalled runs even when multiple projects are involved', async () => {
    const stalledRuns = [
      makeAgentRunItem({ runId: 'run-1', projectId: 'proj-a', workerType: 'writer' }),
      makeAgentRunItem({ runId: 'run-2', projectId: 'proj-b', workerType: 'editor' }),
    ];
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce(stalledRuns);

    await handler(undefined);

    const enqueuedItems = vi.mocked(enqueue).mock.calls.map(([, item]) => item);
    expect(enqueuedItems).toContainEqual({ type: 'RECONCILE', projectId: 'proj-a', runId: 'run-1' });
    expect(enqueuedItems).toContainEqual({ type: 'RECONCILE', projectId: 'proj-b', runId: 'run-2' });
  });

  it('completes without error when listStalled returns many runs', async () => {
    const stalledRuns = Array.from({ length: 10 }, (_, i) =>
      makeAgentRunItem({ runId: `run-${i}`, projectId: `proj-${i}` }),
    );
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce(stalledRuns);

    await expect(handler(undefined)).resolves.toBeUndefined();

    expect(vi.mocked(enqueue)).toHaveBeenCalledTimes(10);
  });
});

describe('reconcile-enqueuer — error handling', () => {
  it('throws when listStalled fails', async () => {
    mockAgentRunServiceMethods.listStalled.mockRejectedValueOnce(new Error('DynamoDB scan failed'));

    await expect(handler(undefined)).rejects.toThrow('DynamoDB scan failed');
  });

  it('throws when enqueue fails', async () => {
    mockAgentRunServiceMethods.listStalled.mockResolvedValueOnce([
      makeAgentRunItem(),
    ]);
    vi.mocked(enqueue).mockRejectedValueOnce(new Error('SQS send failed'));

    await expect(handler(undefined)).rejects.toThrow('SQS send failed');
  });
});
