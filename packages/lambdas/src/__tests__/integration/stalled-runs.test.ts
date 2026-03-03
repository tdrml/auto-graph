/**
 * Integration test: Stalled agent runs.
 *
 * Verifies that the reconcile-enqueuer Lambda detects agent runs that have been
 * RUNNING for > 30 minutes and re-enqueues RECONCILE work items for each.
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  const mockAws = await import('./helpers/mock-aws.js');
  const { mockGitHub } = await import('./helpers/mock-github.js');
  const { addToQueue } = await import('./helpers/queue.js');
  const { TEST_PROJECT_CONFIG, PROJECT_ID } = await import('./helpers/test-data.js');

  return {
    ...actual,
    createDynamoClient: vi.fn().mockReturnValue({}),
    ProjectService: mockAws.MockProjectService,
    TaskGraphService: mockAws.MockTaskGraphService,
    AgentRunService: mockAws.MockAgentRunService,
    RepoLockService: mockAws.MockRepoLockService,
    TaskOutputService: mockAws.MockTaskOutputService,
    createGitHubClient: vi.fn().mockReturnValue(mockGitHub),
    enqueue: vi.fn().mockImplementation(async (_url: string, item: unknown) => {
      addToQueue(item);
    }),
    validateProjectConfig: vi.fn().mockImplementation((data: Record<string, unknown>) => ({
      ...TEST_PROJECT_CONFIG,
      projectId: (data['projectId'] as string | undefined) ?? PROJECT_ID,
    })),
  };
});

vi.mock('../../shared/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/index.js')>();
  return {
    ...actual,
    launchECSTask: vi.fn().mockResolvedValue(
      'arn:aws:ecs:us-east-1:123456789:task/inttest/mock-task-id',
    ),
    getECSTaskStatus: vi.fn().mockResolvedValue({ status: 'STOPPED', exitCode: 0 }),
  };
});

import { store, resetStore } from './helpers/store.js';
import { resetQueue, pendingQueue } from './helpers/queue.js';
import { resetMockGitHub } from './helpers/mock-github.js';
import { BASE_ENV, MOCK_TASK_ARN } from './helpers/test-data.js';
import { reconcileEnqueuerHandler } from './helpers/pipeline-runner.js';

const THIRTY_FIVE_MINUTES_AGO = new Date(Date.now() - 35 * 60 * 1000).toISOString();
const TEN_MINUTES_AGO = new Date(Date.now() - 10 * 60 * 1000).toISOString();

beforeAll(() => {
  for (const [key, value] of Object.entries(BASE_ENV)) {
    process.env[key] = value;
  }
});

beforeEach(() => {
  resetStore();
  resetQueue();
  resetMockGitHub();
});

describe('Stalled run detection (reconcile-enqueuer)', () => {
  it('does not enqueue anything when no runs are stalled', async () => {
    // Only a recent run in the store
    store.agentRuns.set('run-recent', {
      runId: 'run-recent',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'writer',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: TEN_MINUTES_AGO,
    });

    await reconcileEnqueuerHandler(undefined);

    expect(pendingQueue).toHaveLength(0);
  });

  it('enqueues RECONCILE for a single stalled run', async () => {
    store.agentRuns.set('run-stalled-1', {
      runId: 'run-stalled-1',
      projectId: 'proj-x',
      taskArn: MOCK_TASK_ARN,
      workerType: 'writer',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: THIRTY_FIVE_MINUTES_AGO,
    });

    await reconcileEnqueuerHandler(undefined);

    expect(pendingQueue).toHaveLength(1);
    const item = pendingQueue[0] as { type: string; projectId: string; runId: string };
    expect(item.type).toBe('RECONCILE');
    expect(item.projectId).toBe('proj-x');
    expect(item.runId).toBe('run-stalled-1');
  });

  it('enqueues RECONCILE for each stalled run', async () => {
    store.agentRuns.set('run-s1', {
      runId: 'run-s1',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'writer',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: THIRTY_FIVE_MINUTES_AGO,
    });
    store.agentRuns.set('run-s2', {
      runId: 'run-s2',
      projectId: 'proj-b',
      taskArn: MOCK_TASK_ARN,
      workerType: 'editor',
      nodeId: 'node-2',
      status: 'RUNNING',
      startedAt: THIRTY_FIVE_MINUTES_AGO,
    });
    store.agentRuns.set('run-s3', {
      runId: 'run-s3',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'reviser',
      nodeId: 'node-3',
      status: 'RUNNING',
      startedAt: THIRTY_FIVE_MINUTES_AGO,
    });

    await reconcileEnqueuerHandler(undefined);

    expect(pendingQueue).toHaveLength(3);
    const types = (pendingQueue as Array<{ type: string }>).map((i) => i.type);
    expect(types.every((t) => t === 'RECONCILE')).toBe(true);

    const runIds = (pendingQueue as Array<{ runId: string }>).map((i) => i.runId);
    expect(runIds).toContain('run-s1');
    expect(runIds).toContain('run-s2');
    expect(runIds).toContain('run-s3');
  });

  it('ignores SUCCEEDED and FAILED runs (only targets RUNNING)', async () => {
    store.agentRuns.set('run-succeeded', {
      runId: 'run-succeeded',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'writer',
      nodeId: 'node-1',
      status: 'SUCCEEDED',
      startedAt: THIRTY_FIVE_MINUTES_AGO,
    });
    store.agentRuns.set('run-failed', {
      runId: 'run-failed',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'editor',
      nodeId: 'node-2',
      status: 'FAILED',
      startedAt: THIRTY_FIVE_MINUTES_AGO,
    });
    store.agentRuns.set('run-stalled', {
      runId: 'run-stalled',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'planner',
      status: 'RUNNING',
      startedAt: THIRTY_FIVE_MINUTES_AGO,
    });

    await reconcileEnqueuerHandler(undefined);

    expect(pendingQueue).toHaveLength(1);
    expect((pendingQueue[0] as { runId: string }).runId).toBe('run-stalled');
  });

  it('correctly identifies the stall threshold as 30 minutes', async () => {
    const exactlyThirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000 - 1).toISOString();

    store.agentRuns.set('run-just-over', {
      runId: 'run-just-over',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'writer',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: exactlyThirtyMinutesAgo,
    });

    await reconcileEnqueuerHandler(undefined);

    // Should be detected as stalled (just over 30 minutes)
    expect(pendingQueue).toHaveLength(1);
  });

  it('does not flag a run started exactly at the boundary as stalled', async () => {
    // A run that started 29 minutes ago is NOT stalled
    const twentyNineMinutesAgo = new Date(Date.now() - 29 * 60 * 1000).toISOString();

    store.agentRuns.set('run-recent', {
      runId: 'run-recent',
      projectId: 'proj-a',
      taskArn: MOCK_TASK_ARN,
      workerType: 'writer',
      nodeId: 'node-1',
      status: 'RUNNING',
      startedAt: twentyNineMinutesAgo,
    });

    await reconcileEnqueuerHandler(undefined);

    expect(pendingQueue).toHaveLength(0);
  });

  it('handles a large number of stalled runs', async () => {
    for (let i = 0; i < 20; i++) {
      store.agentRuns.set(`run-${i}`, {
        runId: `run-${i}`,
        projectId: `proj-${i}`,
        taskArn: MOCK_TASK_ARN,
        workerType: 'writer',
        nodeId: `node-${i}`,
        status: 'RUNNING',
        startedAt: THIRTY_FIVE_MINUTES_AGO,
      });
    }

    await reconcileEnqueuerHandler(undefined);

    expect(pendingQueue).toHaveLength(20);
  });
});
