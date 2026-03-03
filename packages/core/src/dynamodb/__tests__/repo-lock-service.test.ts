import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBClient, ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { RepoLockService } from '../repo-lock-service.js';
import type { RepoLockItem } from '../types.js';

const ddbMock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));

const prefix = 'test';
const tableName = 'test-repo-locks';

beforeEach(() => {
  ddbMock.reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RepoLockService.acquire', () => {
  it('returns true on successful conditional put', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new RepoLockService(client, prefix);
    const result = await svc.acquire('my-org/my-book', 'run-001');
    expect(result).toBe(true);
  });

  it('sends PutCommand to the correct table', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new RepoLockService(client, prefix);
    await svc.acquire('my-org/my-book', 'run-001');

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
  });

  it('uses conditional expression to prevent lock conflicts', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new RepoLockService(client, prefix);
    await svc.acquire('my-org/my-book', 'run-001');

    const calls = ddbMock.commandCalls(PutCommand);
    const input = calls[0]!.args[0].input;
    expect(input.ConditionExpression).toBe(
      'attribute_not_exists(repoName) OR #ttl < :now',
    );
    expect(input.ExpressionAttributeNames!['#ttl']).toBe('ttl');
  });

  it('sets TTL to 15 minutes from now', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    ddbMock.on(PutCommand).resolves({});
    const svc = new RepoLockService(client, prefix);
    await svc.acquire('my-org/my-book', 'run-001');

    const calls = ddbMock.commandCalls(PutCommand);
    const item = calls[0]!.args[0].input.Item as RepoLockItem;
    const expectedTtl = Math.floor(now.getTime() / 1000) + 15 * 60;
    expect(item.ttl).toBe(expectedTtl);
  });

  it('sets lockHolder to the provided value', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new RepoLockService(client, prefix);
    await svc.acquire('my-org/my-book', 'run-xyz');

    const calls = ddbMock.commandCalls(PutCommand);
    const item = calls[0]!.args[0].input.Item as RepoLockItem;
    expect(item.lockHolder).toBe('run-xyz');
    expect(item.repoName).toBe('my-org/my-book');
  });

  it('returns false when ConditionalCheckFailedException is thrown', async () => {
    ddbMock.on(PutCommand).rejects(
      new ConditionalCheckFailedException({ message: 'condition failed', $metadata: {} }),
    );
    const svc = new RepoLockService(client, prefix);
    const result = await svc.acquire('my-org/my-book', 'run-001');
    expect(result).toBe(false);
  });

  it('rethrows non-conditional errors', async () => {
    ddbMock.on(PutCommand).rejects(new Error('network error'));
    const svc = new RepoLockService(client, prefix);
    await expect(svc.acquire('my-org/my-book', 'run-001')).rejects.toThrow('network error');
  });
});

describe('RepoLockService.release', () => {
  it('sends DeleteCommand with the correct key', async () => {
    ddbMock.on(DeleteCommand).resolves({});
    const svc = new RepoLockService(client, prefix);
    await svc.release('my-org/my-book');

    const calls = ddbMock.commandCalls(DeleteCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
    expect(calls[0]!.args[0].input.Key).toEqual({ repoName: 'my-org/my-book' });
  });
});

describe('RepoLockService.isLocked', () => {
  it('returns false when no item exists', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    const svc = new RepoLockService(client, prefix);
    const result = await svc.isLocked('my-org/my-book');
    expect(result).toBe(false);
  });

  it('returns true when item exists with future TTL', async () => {
    const now = new Date('2024-01-01T00:00:00.000Z');
    vi.setSystemTime(now);

    const futureTtl = Math.floor(now.getTime() / 1000) + 600;
    ddbMock.on(GetCommand).resolves({
      Item: {
        repoName: 'my-org/my-book',
        lockHolder: 'run-001',
        acquiredAt: '2024-01-01T00:00:00.000Z',
        ttl: futureTtl,
      },
    });

    const svc = new RepoLockService(client, prefix);
    const result = await svc.isLocked('my-org/my-book');
    expect(result).toBe(true);
  });

  it('returns false when item exists but TTL has expired', async () => {
    const now = new Date('2024-01-01T01:00:00.000Z');
    vi.setSystemTime(now);

    const pastTtl = Math.floor(now.getTime() / 1000) - 60;
    ddbMock.on(GetCommand).resolves({
      Item: {
        repoName: 'my-org/my-book',
        lockHolder: 'run-001',
        acquiredAt: '2024-01-01T00:00:00.000Z',
        ttl: pastTtl,
      },
    });

    const svc = new RepoLockService(client, prefix);
    const result = await svc.isLocked('my-org/my-book');
    expect(result).toBe(false);
  });
});
