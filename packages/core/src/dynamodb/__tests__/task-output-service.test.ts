import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { TaskOutputService } from '../task-output-service.js';
import type { TaskOutputItem } from '../types.js';

const ddbMock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));

const prefix = 'test';
const tableName = 'test-task-outputs';

const baseOutput: TaskOutputItem = {
  runId: 'run-001',
  outputType: 'output',
  projectId: 'proj-001',
  content: 'Chapter content here...',
  contentLength: 22,
  createdAt: '2024-01-01T00:00:00.000Z',
};

beforeEach(() => {
  ddbMock.reset();
});

describe('TaskOutputService.save', () => {
  it('sends PutCommand to the correct table', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new TaskOutputService(client, prefix);
    await svc.save(baseOutput);

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
    expect(calls[0]!.args[0].input.Item).toEqual(baseOutput);
  });

  it('accepts all output types', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new TaskOutputService(client, prefix);

    const types: TaskOutputItem['outputType'][] = ['input', 'output', 'system-prompt'];
    for (const outputType of types) {
      await svc.save({ ...baseOutput, outputType });
    }

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(3);
  });
});

describe('TaskOutputService.getByRun', () => {
  it('queries by runId and returns all items', async () => {
    const items = [
      { ...baseOutput, outputType: 'input' as const },
      { ...baseOutput, outputType: 'output' as const },
      { ...baseOutput, outputType: 'system-prompt' as const },
    ];
    ddbMock.on(QueryCommand).resolves({ Items: items });
    const svc = new TaskOutputService(client, prefix);
    const result = await svc.getByRun('run-001');

    expect(result).toEqual(items);
    const calls = ddbMock.commandCalls(QueryCommand);
    const input = calls[0]!.args[0].input;
    expect(input.TableName).toBe(tableName);
    expect(input.ExpressionAttributeValues![':runId']).toBe('run-001');
  });

  it('returns empty array when no outputs exist', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const svc = new TaskOutputService(client, prefix);
    const result = await svc.getByRun('run-missing');
    expect(result).toEqual([]);
  });
});
