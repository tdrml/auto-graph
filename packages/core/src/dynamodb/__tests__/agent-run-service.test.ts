import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { AgentRunService } from '../agent-run-service.js';
import type { AgentRunItem } from '../types.js';

const ddbMock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));

const prefix = 'test';
const tableName = 'test-agent-runs';

const baseRun: AgentRunItem = {
  runId: 'run-001',
  projectId: 'proj-001',
  taskArn: 'arn:aws:ecs:us-east-1:123:task/run-001',
  workerType: 'writer',
  status: 'RUNNING',
  startedAt: '2024-01-01T00:00:00.000Z',
};

beforeEach(() => {
  ddbMock.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AgentRunService.create', () => {
  it('sends PutCommand to the correct table', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new AgentRunService(client, prefix);
    await svc.create(baseRun);

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
    expect(calls[0]!.args[0].input.Item).toEqual(baseRun);
  });
});

describe('AgentRunService.get', () => {
  it('returns the run when found', async () => {
    ddbMock.on(GetCommand).resolves({ Item: baseRun });
    const svc = new AgentRunService(client, prefix);
    const result = await svc.get('run-001');
    expect(result).toEqual(baseRun);
  });

  it('returns undefined when not found', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    const svc = new AgentRunService(client, prefix);
    const result = await svc.get('missing');
    expect(result).toBeUndefined();
  });
});

describe('AgentRunService.updateStatus', () => {
  it('updates status only', async () => {
    ddbMock.on(UpdateCommand).resolves({});
    const svc = new AgentRunService(client, prefix);
    await svc.updateStatus('run-001', 'SUCCEEDED');

    const calls = ddbMock.commandCalls(UpdateCommand);
    const values = calls[0]!.args[0].input.ExpressionAttributeValues!;
    expect(values[':status']).toBe('SUCCEEDED');
  });

  it('includes completedAt, exitCode, errorMessage when provided', async () => {
    ddbMock.on(UpdateCommand).resolves({});
    const svc = new AgentRunService(client, prefix);
    await svc.updateStatus('run-001', 'FAILED', {
      completedAt: '2024-01-01T01:00:00.000Z',
      exitCode: 1,
      errorMessage: 'OOM',
    });

    const calls = ddbMock.commandCalls(UpdateCommand);
    const values = calls[0]!.args[0].input.ExpressionAttributeValues!;
    expect(values[':status']).toBe('FAILED');
    expect(values[':completedAt']).toBe('2024-01-01T01:00:00.000Z');
    expect(values[':exitCode']).toBe(1);
    expect(values[':errorMessage']).toBe('OOM');
  });
});

describe('AgentRunService.listByProject', () => {
  it('queries the GSI with projectId', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [baseRun] });
    const svc = new AgentRunService(client, prefix);
    const result = await svc.listByProject('proj-001');

    expect(result).toEqual([baseRun]);
    const calls = ddbMock.commandCalls(QueryCommand);
    const input = calls[0]!.args[0].input;
    expect(input.TableName).toBe(tableName);
    expect(input.IndexName).toBe('projectId-index');
    expect(input.ExpressionAttributeValues![':projectId']).toBe('proj-001');
  });

  it('returns empty array when no runs found', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const svc = new AgentRunService(client, prefix);
    const result = await svc.listByProject('proj-002');
    expect(result).toEqual([]);
  });
});

describe('AgentRunService.listStalled', () => {
  it('scans for RUNNING runs started more than 30 minutes ago', async () => {
    const stalledRun: AgentRunItem = {
      ...baseRun,
      runId: 'run-stalled',
      startedAt: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
    };
    ddbMock.on(ScanCommand).resolves({ Items: [stalledRun] });
    const svc = new AgentRunService(client, prefix);
    const result = await svc.listStalled();

    expect(result).toEqual([stalledRun]);
    const calls = ddbMock.commandCalls(ScanCommand);
    const input = calls[0]!.args[0].input;
    expect(input.TableName).toBe(tableName);
    expect(input.ExpressionAttributeNames!['#status']).toBe('status');
    expect(input.ExpressionAttributeValues![':running']).toBe('RUNNING');
    // cutoff should be roughly 30 minutes ago
    const cutoff = new Date(input.ExpressionAttributeValues![':cutoff'] as string);
    const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000);
    expect(Math.abs(cutoff.getTime() - thirtyMinsAgo.getTime())).toBeLessThan(2000);
  });

  it('returns empty array when no stalled runs', async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [] });
    const svc = new AgentRunService(client, prefix);
    const result = await svc.listStalled();
    expect(result).toEqual([]);
  });
});
