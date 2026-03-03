import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { TaskGraphService } from '../task-graph-service.js';
import type { TaskGraphItem, TaskNode } from '../types.js';

const ddbMock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));

const prefix = 'test';
const tableName = 'test-task-graphs';

function makeNode(nodeId: string, status: TaskNode['status'], deps: string[] = []): TaskNode {
  return {
    nodeId,
    chapterNumber: 1,
    title: `Chapter ${nodeId}`,
    status,
    dependencies: deps,
    revisionRound: 0,
  };
}

const baseGraph: TaskGraphItem = {
  projectId: 'proj-001',
  version: 1,
  nodes: [
    makeNode('node-1', 'PENDING', []),
    makeNode('node-2', 'PENDING', ['node-1']),
    makeNode('node-3', 'MERGED', []),
  ],
  edges: [{ from: 'node-1', to: 'node-2' }],
  createdAt: '2024-01-01T00:00:00.000Z',
};

beforeEach(() => {
  ddbMock.reset();
});

describe('TaskGraphService.create', () => {
  it('sends PutCommand to the correct table', async () => {
    ddbMock.on(PutCommand).resolves({});
    const svc = new TaskGraphService(client, prefix);
    await svc.create(baseGraph);

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TableName).toBe(tableName);
    expect(calls[0]!.args[0].input.Item).toEqual(baseGraph);
  });
});

describe('TaskGraphService.getLatest', () => {
  it('queries with ScanIndexForward=false and Limit=1', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [baseGraph] });
    const svc = new TaskGraphService(client, prefix);
    const result = await svc.getLatest('proj-001');

    expect(result).toEqual(baseGraph);
    const calls = ddbMock.commandCalls(QueryCommand);
    const input = calls[0]!.args[0].input;
    expect(input.TableName).toBe(tableName);
    expect(input.ScanIndexForward).toBe(false);
    expect(input.Limit).toBe(1);
  });

  it('returns undefined when no graph exists', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const svc = new TaskGraphService(client, prefix);
    const result = await svc.getLatest('unknown');
    expect(result).toBeUndefined();
  });
});

describe('TaskGraphService.getReadyNodes', () => {
  it('returns PENDING nodes whose dependencies are all MERGED', async () => {
    const graph: TaskGraphItem = {
      ...baseGraph,
      nodes: [
        makeNode('node-1', 'MERGED', []),
        makeNode('node-2', 'PENDING', ['node-1']),
        makeNode('node-3', 'PENDING', ['node-2']),
      ],
    };
    ddbMock.on(QueryCommand).resolves({ Items: [graph] });
    const svc = new TaskGraphService(client, prefix);
    const ready = await svc.getReadyNodes('proj-001');

    expect(ready).toHaveLength(1);
    expect(ready[0]!.nodeId).toBe('node-2');
  });

  it('returns multiple ready nodes when they have no dependencies', async () => {
    const graph: TaskGraphItem = {
      ...baseGraph,
      nodes: [
        makeNode('node-a', 'PENDING', []),
        makeNode('node-b', 'PENDING', []),
        makeNode('node-c', 'WRITING', []),
      ],
    };
    ddbMock.on(QueryCommand).resolves({ Items: [graph] });
    const svc = new TaskGraphService(client, prefix);
    const ready = await svc.getReadyNodes('proj-001');

    expect(ready).toHaveLength(2);
    const ids = ready.map((n) => n.nodeId);
    expect(ids).toContain('node-a');
    expect(ids).toContain('node-b');
  });

  it('returns empty array when no graph exists', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const svc = new TaskGraphService(client, prefix);
    const ready = await svc.getReadyNodes('unknown');
    expect(ready).toHaveLength(0);
  });

  it('does not return nodes with unresolved dependencies', async () => {
    const graph: TaskGraphItem = {
      ...baseGraph,
      nodes: [
        makeNode('node-1', 'WRITING', []),
        makeNode('node-2', 'PENDING', ['node-1']),
      ],
    };
    ddbMock.on(QueryCommand).resolves({ Items: [graph] });
    const svc = new TaskGraphService(client, prefix);
    const ready = await svc.getReadyNodes('proj-001');
    expect(ready).toHaveLength(0);
  });
});

describe('TaskGraphService.updateNodeStatus', () => {
  it('updates the status of the specified node', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [baseGraph] });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new TaskGraphService(client, prefix);
    await svc.updateNodeStatus('proj-001', 1, 'node-1', 'MERGED');

    const updateCalls = ddbMock.commandCalls(UpdateCommand);
    expect(updateCalls).toHaveLength(1);
    const nodes = updateCalls[0]!.args[0].input.ExpressionAttributeValues![':nodes'] as TaskNode[];
    const updated = nodes.find((n) => n.nodeId === 'node-1');
    expect(updated?.status).toBe('MERGED');
  });

  it('sets assignedRunId when provided', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [baseGraph] });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new TaskGraphService(client, prefix);
    await svc.updateNodeStatus('proj-001', 1, 'node-1', 'IN_PROGRESS', 'run-abc');

    const updateCalls = ddbMock.commandCalls(UpdateCommand);
    const nodes = updateCalls[0]!.args[0].input.ExpressionAttributeValues![':nodes'] as TaskNode[];
    const updated = nodes.find((n) => n.nodeId === 'node-1');
    expect(updated?.assignedRunId).toBe('run-abc');
  });

  it('sets revisionRound when provided', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [baseGraph] });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new TaskGraphService(client, prefix);
    await svc.updateNodeStatus('proj-001', 1, 'node-1', 'REVISING', 'run-xyz', 2);

    const updateCalls = ddbMock.commandCalls(UpdateCommand);
    const nodes = updateCalls[0]!.args[0].input.ExpressionAttributeValues![':nodes'] as TaskNode[];
    const updated = nodes.find((n) => n.nodeId === 'node-1');
    expect(updated?.status).toBe('REVISING');
    expect(updated?.assignedRunId).toBe('run-xyz');
    expect(updated?.revisionRound).toBe(2);
  });

  it('does not modify revisionRound of other nodes', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [baseGraph] });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new TaskGraphService(client, prefix);
    await svc.updateNodeStatus('proj-001', 1, 'node-1', 'REVISING', undefined, 3);

    const updateCalls = ddbMock.commandCalls(UpdateCommand);
    const nodes = updateCalls[0]!.args[0].input.ExpressionAttributeValues![':nodes'] as TaskNode[];
    const untouched = nodes.find((n) => n.nodeId === 'node-2');
    expect(untouched?.revisionRound).toBe(0);
  });
});

describe('TaskGraphService.updateNodeContinuityState', () => {
  it('updates continuityState of the specified node', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [baseGraph] });
    ddbMock.on(UpdateCommand).resolves({});

    const svc = new TaskGraphService(client, prefix);
    await svc.updateNodeContinuityState('proj-001', 1, 'node-1', 'some-state');

    const updateCalls = ddbMock.commandCalls(UpdateCommand);
    const nodes = updateCalls[0]!.args[0].input.ExpressionAttributeValues![':nodes'] as TaskNode[];
    const updated = nodes.find((n) => n.nodeId === 'node-1');
    expect(updated?.continuityState).toBe('some-state');
  });
});
