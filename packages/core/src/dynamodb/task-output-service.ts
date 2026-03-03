import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { TaskOutputItem } from './types.js';

export class TaskOutputService {
  private readonly tableName: string;

  constructor(
    private readonly client: DynamoDBDocumentClient,
    prefix: string,
  ) {
    this.tableName = `${prefix}-task-outputs`;
  }

  async save(item: TaskOutputItem): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: item,
      }),
    );
  }

  async getByRun(runId: string): Promise<TaskOutputItem[]> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'runId = :runId',
        ExpressionAttributeValues: { ':runId': runId },
      }),
    );
    return (result.Items ?? []) as TaskOutputItem[];
  }
}
