import { PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { TaskGraphItem, TaskNode, TaskNodeStatus } from './types.js';

export class TaskGraphService {
  private readonly tableName: string;

  constructor(
    private readonly client: DynamoDBDocumentClient,
    prefix: string,
  ) {
    this.tableName = `${prefix}-task-graphs`;
  }

  async create(item: TaskGraphItem): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: item,
      }),
    );
  }

  async getLatest(projectId: string): Promise<TaskGraphItem | undefined> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'projectId = :projectId',
        ExpressionAttributeValues: { ':projectId': projectId },
        ScanIndexForward: false,
        Limit: 1,
      }),
    );
    const items = result.Items;
    if (items === undefined || items.length === 0) {
      return undefined;
    }
    return items[0] as TaskGraphItem;
  }

  async updateNodeStatus(
    projectId: string,
    version: number,
    nodeId: string,
    status: TaskNodeStatus,
    assignedRunId?: string,
    revisionRound?: number,
    wordCount?: number,
  ): Promise<void> {
    const graph = await this._getByVersion(projectId, version);
    if (graph === undefined) {
      throw new Error(`TaskGraph not found: projectId=${projectId} version=${version}`);
    }

    const nodes = graph.nodes.map((n) => {
      if (n.nodeId !== nodeId) return n;
      const updated: TaskNode = { ...n, status };
      if (assignedRunId !== undefined) {
        updated.assignedRunId = assignedRunId;
      }
      if (revisionRound !== undefined) {
        updated.revisionRound = revisionRound;
      }
      if (wordCount !== undefined) {
        updated.wordCount = wordCount;
      }
      return updated;
    });

    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId, version },
        UpdateExpression: 'SET nodes = :nodes',
        ExpressionAttributeValues: { ':nodes': nodes },
      }),
    );
  }

  async updateNodeContinuityState(
    projectId: string,
    version: number,
    nodeId: string,
    continuityState: string,
  ): Promise<void> {
    const graph = await this._getByVersion(projectId, version);
    if (graph === undefined) {
      throw new Error(`TaskGraph not found: projectId=${projectId} version=${version}`);
    }

    const nodes = graph.nodes.map((n) =>
      n.nodeId === nodeId ? { ...n, continuityState } : n,
    );

    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId, version },
        UpdateExpression: 'SET nodes = :nodes',
        ExpressionAttributeValues: { ':nodes': nodes },
      }),
    );
  }

  async updateNodesWithIssueNumbers(
    projectId: string,
    version: number,
    issueNumbers: { nodeId: string; issueNumber: number }[],
  ): Promise<void> {
    const graph = await this._getByVersion(projectId, version);
    if (graph === undefined) {
      throw new Error(`TaskGraph not found: projectId=${projectId} version=${version}`);
    }

    const issueMap = new Map(issueNumbers.map(({ nodeId, issueNumber }) => [nodeId, issueNumber]));
    const nodes = graph.nodes.map((n) => {
      const issueNumber = issueMap.get(n.nodeId);
      return issueNumber !== undefined ? { ...n, issueNumber } : n;
    });

    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId, version },
        UpdateExpression: 'SET nodes = :nodes',
        ExpressionAttributeValues: { ':nodes': nodes },
      }),
    );
  }

  async getReadyNodes(projectId: string): Promise<TaskNode[]> {
    const graph = await this.getLatest(projectId);
    if (graph === undefined) {
      return [];
    }

    const mergedIds = new Set(
      graph.nodes.filter((n) => n.status === 'MERGED').map((n) => n.nodeId),
    );

    return graph.nodes.filter(
      (n) =>
        n.status === 'PENDING' && n.dependencies.every((dep) => mergedIds.has(dep)),
    );
  }

  private async _getByVersion(
    projectId: string,
    version: number,
  ): Promise<TaskGraphItem | undefined> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'projectId = :projectId AND #version = :version',
        ExpressionAttributeNames: { '#version': 'version' },
        ExpressionAttributeValues: {
          ':projectId': projectId,
          ':version': version,
        },
      }),
    );
    const items = result.Items;
    if (items === undefined || items.length === 0) {
      return undefined;
    }
    return items[0] as TaskGraphItem;
  }
}
