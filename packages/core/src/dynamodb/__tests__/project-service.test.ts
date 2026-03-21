import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { ProjectService } from '../project-service.js';
import { ProjectType } from '../../config/schemas.js';
import type { ProjectItem } from '../types.js';

const ddbMock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));

const prefix = 'test';
const tableName = 'test-projects';

const baseConfig = {
  projectId: 'proj-001',
  projectType: ProjectType.NOVEL,
  title: 'Test Novel',
  premise: 'A test premise',
  genre: 'Fiction',
  targetWordCount: 90000,
  chapterCount: 30,
  style: { voice: 'third-person', tense: 'past' as const, pov: 'third-limited' as const },
  maxRevisionRounds: 5,
  concurrencyLimit: 3,
  author: 'Quinn Halbrook',
};

const baseItem: ProjectItem = {
  projectId: 'proj-001',
  status: 'BOOTSTRAPPING',
  config: baseConfig,
  repoName: 'my-org/my-book',
  repoUrl: 'https://github.com/my-org/my-book',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
};

beforeEach(() => {
  ddbMock.reset();
});

describe('ProjectService.create', () => {
  it('sends PutCommand with the correct table and item', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new ProjectService(client, prefix);
    await svc.create(baseItem);

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
    expect(calls[0]!.args[0].input.Item).toEqual(baseItem);
  });
});

describe('ProjectService.get', () => {
  it('returns the item when found', async () => {
    ddbMock.on(GetCommand).resolves({ Item: baseItem });
    const svc = new ProjectService(client, prefix);
    const result = await svc.get('proj-001');
    expect(result).toEqual(baseItem);
  });

  it('returns undefined when item is not found', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    const svc = new ProjectService(client, prefix);
    const result = await svc.get('missing');
    expect(result).toBeUndefined();
  });

  it('queries the correct table and key', async () => {
    ddbMock.on(GetCommand).resolves({ Item: baseItem });
    const svc = new ProjectService(client, prefix);
    await svc.get('proj-001');

    const calls = ddbMock.commandCalls(GetCommand);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
    expect(calls[0]!.args[0].input.Key).toEqual({ projectId: 'proj-001' });
  });
});

describe('ProjectService.updateStatus', () => {
  it('sends UpdateCommand with correct status', async () => {
    ddbMock.on(UpdateCommand).resolves({});
    const svc = new ProjectService(client, prefix);
    await svc.updateStatus('proj-001', 'WRITING');

    const calls = ddbMock.commandCalls(UpdateCommand);
    expect(calls).toHaveLength(1);
    const input = calls[0]!.args[0].input;
    expect(input.TableName).toBe(tableName);
    expect(input.Key).toEqual({ projectId: 'proj-001' });
    expect(input.ExpressionAttributeValues![':status']).toBe('WRITING');
  });
});

describe('ProjectService.updateWordCount', () => {
  it('sends UpdateCommand with totalWordCount', async () => {
    ddbMock.on(UpdateCommand).resolves({});
    const svc = new ProjectService(client, prefix);
    await svc.updateWordCount('proj-001', 45000);

    const calls = ddbMock.commandCalls(UpdateCommand);
    const input = calls[0]!.args[0].input;
    expect(input.ExpressionAttributeValues![':wc']).toBe(45000);
  });
});

describe('ProjectService.setComplete', () => {
  it('sets status to COMPLETE and records completedAt, wordCount, chapterCount', async () => {
    ddbMock.on(UpdateCommand).resolves({});
    const svc = new ProjectService(client, prefix);
    await svc.setComplete('proj-001', 90000, 30);

    const calls = ddbMock.commandCalls(UpdateCommand);
    const values = calls[0]!.args[0].input.ExpressionAttributeValues!;
    expect(values[':status']).toBe('COMPLETE');
    expect(values[':wc']).toBe(90000);
    expect(values[':cc']).toBe(30);
    expect(typeof values[':completedAt']).toBe('string');
  });
});

describe('ProjectService.listActive', () => {
  it('scans for projects in WRITING or REVIEWING status', async () => {
    const writingProject = { ...baseItem, projectId: 'proj-w', status: 'WRITING' };
    const reviewingProject = { ...baseItem, projectId: 'proj-r', status: 'REVIEWING' };
    ddbMock.on(ScanCommand).resolves({ Items: [writingProject, reviewingProject] });

    const svc = new ProjectService(client, prefix);
    const result = await svc.listActive();

    expect(result).toEqual([writingProject, reviewingProject]);

    const calls = ddbMock.commandCalls(ScanCommand);
    const input = calls[0]!.args[0].input;
    expect(input.TableName).toBe(tableName);
    expect(input.ExpressionAttributeNames!['#status']).toBe('status');
    expect(input.ExpressionAttributeValues![':s1']).toBe('WRITING');
    expect(input.ExpressionAttributeValues![':s2']).toBe('REVIEWING');
  });

  it('returns empty array when no active projects', async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [] });

    const svc = new ProjectService(client, prefix);
    const result = await svc.listActive();

    expect(result).toEqual([]);
  });
});
