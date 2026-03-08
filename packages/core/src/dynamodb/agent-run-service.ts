import { GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AgentRunItem, AgentRunStatus } from './types.js';

const STALL_THRESHOLD_MS = 10 * 60 * 1000;

export class AgentRunService {
  private readonly tableName: string;
  private readonly projectIdIndex = 'projectId-index';

  constructor(
    private readonly client: DynamoDBDocumentClient,
    prefix: string,
  ) {
    this.tableName = `${prefix}-agent-runs`;
  }

  async create(item: AgentRunItem): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: item,
      }),
    );
  }

  async get(runId: string): Promise<AgentRunItem | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { runId },
      }),
    );
    return result.Item as AgentRunItem | undefined;
  }

  async updateStatus(
    runId: string,
    status: AgentRunStatus,
    extras?: {
      completedAt?: string;
      exitCode?: number;
      errorMessage?: string;
    },
  ): Promise<void> {
    let updateExpr = 'SET #status = :status';
    const names: Record<string, string> = { '#status': 'status' };
    const values: Record<string, unknown> = { ':status': status };

    if (extras?.completedAt !== undefined) {
      updateExpr += ', completedAt = :completedAt';
      values[':completedAt'] = extras.completedAt;
    }
    if (extras?.exitCode !== undefined) {
      updateExpr += ', exitCode = :exitCode';
      values[':exitCode'] = extras.exitCode;
    }
    if (extras?.errorMessage !== undefined) {
      updateExpr += ', errorMessage = :errorMessage';
      values[':errorMessage'] = extras.errorMessage;
    }

    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { runId },
        UpdateExpression: updateExpr,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );
  }

  async listByProject(projectId: string): Promise<AgentRunItem[]> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: this.projectIdIndex,
        KeyConditionExpression: 'projectId = :projectId',
        ExpressionAttributeValues: { ':projectId': projectId },
      }),
    );
    return (result.Items ?? []) as AgentRunItem[];
  }

  async listByNodeId(projectId: string, nodeId: string): Promise<AgentRunItem[]> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: this.projectIdIndex,
        KeyConditionExpression: 'projectId = :projectId',
        FilterExpression: 'nodeId = :nodeId',
        ExpressionAttributeValues: { ':projectId': projectId, ':nodeId': nodeId },
      }),
    );
    return (result.Items ?? []) as AgentRunItem[];
  }

  async listStalled(): Promise<AgentRunItem[]> {
    const cutoff = new Date(Date.now() - STALL_THRESHOLD_MS).toISOString();
    const result = await this.client.send(
      new ScanCommand({
        TableName: this.tableName,
        FilterExpression: '#status = :running AND startedAt < :cutoff',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':running': 'RUNNING',
          ':cutoff': cutoff,
        },
      }),
    );
    return (result.Items ?? []) as AgentRunItem[];
  }
}
