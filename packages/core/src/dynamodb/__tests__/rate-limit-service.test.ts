import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBClient, ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { RateLimitService } from '../rate-limit-service.js';

const ddbMock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));

const prefix = 'test';
const tableName = 'test-projects';

beforeEach(() => {
  ddbMock.reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// getBackoff
// ---------------------------------------------------------------------------

describe('RateLimitService.getBackoff', () => {
  it('returns undefined when no item exists', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    const svc = new RateLimitService(client, prefix);
    expect(await svc.getBackoff()).toBeUndefined();
  });

  it('returns backoff state when item exists', async () => {
    ddbMock.on(GetCommand).resolves({
      Item: {
        projectId: '__RATE_LIMIT__',
        backoffUntil: '2024-01-01T02:00:00.000Z',
        consecutiveFailures: 3,
        lastFailureAt: '2024-01-01T01:00:00.000Z',
      },
    });
    const svc = new RateLimitService(client, prefix);
    const result = await svc.getBackoff();
    expect(result).toEqual({
      backoffUntil: '2024-01-01T02:00:00.000Z',
      consecutiveFailures: 3,
      lastFailureAt: '2024-01-01T01:00:00.000Z',
    });
  });

  it('reads from the projects table with sentinel key', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    const svc = new RateLimitService(client, prefix);
    await svc.getBackoff();

    const calls = ddbMock.commandCalls(GetCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
    expect(calls[0]!.args[0].input.Key).toEqual({ projectId: '__RATE_LIMIT__' });
  });
});

// ---------------------------------------------------------------------------
// isActive
// ---------------------------------------------------------------------------

describe('RateLimitService.isActive', () => {
  it('returns false when no backoff exists', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    const svc = new RateLimitService(client, prefix);
    expect(await svc.isActive()).toBe(false);
  });

  it('returns true when backoffUntil is in the future', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({
      Item: {
        projectId: '__RATE_LIMIT__',
        backoffUntil: '2024-01-01T01:00:00.000Z',
        consecutiveFailures: 1,
        lastFailureAt: '2024-01-01T00:00:00.000Z',
      },
    });
    const svc = new RateLimitService(client, prefix);
    expect(await svc.isActive()).toBe(true);
  });

  it('returns false when backoffUntil is in the past', async () => {
    const now = new Date('2024-01-01T02:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({
      Item: {
        projectId: '__RATE_LIMIT__',
        backoffUntil: '2024-01-01T01:00:00.000Z',
        consecutiveFailures: 1,
        lastFailureAt: '2024-01-01T00:00:00.000Z',
      },
    });
    const svc = new RateLimitService(client, prefix);
    expect(await svc.isActive()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// tripBreaker
// ---------------------------------------------------------------------------

describe('RateLimitService.tripBreaker', () => {
  it('creates a new record on first trip (no existing backoff)', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(PutCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString());

    expect(result.consecutiveFailures).toBe(1);
    expect(result.isFirstTrip).toBe(true);
    expect(result.exhausted).toBe(false);

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.ConditionExpression).toBe('attribute_not_exists(projectId)');
  });

  it('updates existing record on subsequent trip', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({
      Item: {
        projectId: '__RATE_LIMIT__',
        backoffUntil: '2024-01-01T01:00:00.000Z',
        consecutiveFailures: 2,
        lastFailureAt: '2024-01-01T00:00:00.000Z',
      },
    });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString());

    expect(result.consecutiveFailures).toBe(3);
    expect(result.isFirstTrip).toBe(false);
    expect(result.exhausted).toBe(false);

    const calls = ddbMock.commandCalls(UpdateCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.ConditionExpression).toBe('consecutiveFailures = :currentCf');
    expect(calls[0]!.args[0].input.ExpressionAttributeValues![':currentCf']).toBe(2);
  });

  it('computes correct backoff: 1h for first failure', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(PutCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString());

    const backoffTime = new Date(result.backoffUntil).getTime();
    const expectedTime = now.getTime() + 1 * 3_600_000; // 1 hour
    expect(backoffTime).toBe(expectedTime);
  });

  it('computes correct backoff: 4h for third failure', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({
      Item: {
        projectId: '__RATE_LIMIT__',
        backoffUntil: '2024-01-01T02:00:00.000Z',
        consecutiveFailures: 2,
        lastFailureAt: '2024-01-01T00:00:00.000Z',
      },
    });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString());

    const backoffTime = new Date(result.backoffUntil).getTime();
    const expectedTime = now.getTime() + 4 * 3_600_000; // 4 hours = 2^(3-1)
    expect(backoffTime).toBe(expectedTime);
  });

  it('caps backoff at 24h', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({
      Item: {
        projectId: '__RATE_LIMIT__',
        backoffUntil: '2024-01-01T16:00:00.000Z',
        consecutiveFailures: 6,
        lastFailureAt: '2024-01-01T00:00:00.000Z',
      },
    });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString());

    const backoffTime = new Date(result.backoffUntil).getTime();
    const expectedTime = now.getTime() + 24 * 3_600_000; // capped at 24h
    expect(backoffTime).toBe(expectedTime);
  });

  it('uses the reset-time hint plus buffer instead of exponential backoff', async () => {
    const now = new Date('2026-06-10T09:17:53.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(PutCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString(), '2026-06-10T12:40:00.000Z');

    // reset hint + 2 min buffer, not now + 1h
    expect(result.backoffUntil).toBe('2026-06-10T12:42:00.000Z');
  });

  it('ignores a reset-time hint in the past', async () => {
    const now = new Date('2026-06-10T09:17:53.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(PutCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString(), '2026-06-10T08:00:00.000Z');

    // falls back to exponential: 1h for first failure
    expect(new Date(result.backoffUntil).getTime()).toBe(now.getTime() + 3_600_000);
  });

  it('ignores a reset-time hint more than 24h out', async () => {
    const now = new Date('2026-06-10T09:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(PutCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString(), '2026-06-12T09:00:00.000Z');

    expect(new Date(result.backoffUntil).getTime()).toBe(now.getTime() + 3_600_000);
  });

  it('ignores an unparseable reset-time hint', async () => {
    const now = new Date('2026-06-10T09:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(PutCommand).resolves({});

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString(), 'not-a-date');

    expect(new Date(result.backoffUntil).getTime()).toBe(now.getTime() + 3_600_000);
  });

  it('returns exhausted when max failures exceeded', async () => {
    ddbMock.on(GetCommand).resolves({
      Item: {
        projectId: '__RATE_LIMIT__',
        backoffUntil: '2024-01-02T00:00:00.000Z',
        consecutiveFailures: 7,
        lastFailureAt: '2024-01-01T00:00:00.000Z',
      },
    });

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker('2024-01-01T00:00:00.000Z');

    expect(result.exhausted).toBe(true);
    expect(result.consecutiveFailures).toBe(8);
    expect(result.isFirstTrip).toBe(false);

    // Should NOT write to DynamoDB
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('handles ConditionalCheckFailedException on concurrent trip', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    // First getBackoff returns no item; second (re-read after conflict) returns
    // another worker's state.
    ddbMock.on(GetCommand)
      .resolvesOnce({ Item: undefined })
      .resolves({
        Item: {
          projectId: '__RATE_LIMIT__',
          backoffUntil: '2024-01-01T01:00:00.000Z',
          consecutiveFailures: 1,
          lastFailureAt: '2024-01-01T00:00:00.000Z',
        },
      });
    // PutCommand fails due to concurrent write
    ddbMock.on(PutCommand).rejects(
      new ConditionalCheckFailedException({ message: 'condition failed', $metadata: {} }),
    );

    const svc = new RateLimitService(client, prefix);
    const result = await svc.tripBreaker(now.toISOString());

    expect(result.isFirstTrip).toBe(false);
    expect(result.consecutiveFailures).toBe(1);
    expect(result.backoffUntil).toBe('2024-01-01T01:00:00.000Z');
  });

  it('rethrows non-conditional errors', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(PutCommand).rejects(new Error('network error'));

    const svc = new RateLimitService(client, prefix);
    await expect(svc.tripBreaker('2024-01-01T00:00:00.000Z')).rejects.toThrow('network error');
  });
});

// ---------------------------------------------------------------------------
// resetBackoff
// ---------------------------------------------------------------------------

describe('RateLimitService.resetBackoff', () => {
  it('writes zeroed state to DynamoDB', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new RateLimitService(client, prefix);
    await svc.resetBackoff();

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    const item = calls[0]!.args[0].input.Item!;
    expect(item['projectId']).toBe('__RATE_LIMIT__');
    expect(item['consecutiveFailures']).toBe(0);
    expect(item['lastFailureAt']).toBe('');
  });
});

// ---------------------------------------------------------------------------
// listRateLimitedRuns
// ---------------------------------------------------------------------------

describe('RateLimitService.listRateLimitedRuns', () => {
  it('returns matching items from scan', async () => {
    const runs = [
      { runId: 'run-1', status: 'RATE_LIMITED' },
      { runId: 'run-2', status: 'RATE_LIMITED' },
    ];
    ddbMock.on(ScanCommand).resolves({ Items: runs });

    const svc = new RateLimitService(client, prefix);
    const result = await svc.listRateLimitedRuns('test-agent-runs');

    expect(result).toHaveLength(2);
    expect(result[0]!.runId).toBe('run-1');
  });

  it('scans with correct filter expression', async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [] });

    const svc = new RateLimitService(client, prefix);
    await svc.listRateLimitedRuns('test-agent-runs');

    const calls = ddbMock.commandCalls(ScanCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe('test-agent-runs');
    expect(calls[0]!.args[0].input.ExpressionAttributeValues![':status']).toBe('RATE_LIMITED');
  });

  it('paginates through multiple scan pages', async () => {
    ddbMock
      .on(ScanCommand)
      .resolvesOnce({
        Items: [{ runId: 'run-1', status: 'RATE_LIMITED' }],
        LastEvaluatedKey: { runId: 'run-1' },
      })
      .resolvesOnce({
        Items: [{ runId: 'run-2', status: 'RATE_LIMITED' }],
      });

    const svc = new RateLimitService(client, prefix);
    const result = await svc.listRateLimitedRuns('test-agent-runs');

    expect(result).toHaveLength(2);
    expect(ddbMock.commandCalls(ScanCommand)).toHaveLength(2);

    // Second call should have ExclusiveStartKey
    const secondCall = ddbMock.commandCalls(ScanCommand)[1]!;
    expect(secondCall.args[0].input.ExclusiveStartKey).toEqual({ runId: 'run-1' });
  });

  it('returns empty array when no items match', async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [] });
    const svc = new RateLimitService(client, prefix);
    expect(await svc.listRateLimitedRuns('test-agent-runs')).toEqual([]);
  });
});
