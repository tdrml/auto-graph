import { DeleteCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { RepoLockItem } from './types.js';

const TTL_MINUTES = 15;

export class RepoLockService {
  private readonly tableName: string;

  constructor(
    private readonly client: DynamoDBDocumentClient,
    prefix: string,
  ) {
    this.tableName = `${prefix}-repo-locks`;
  }

  async acquire(repoName: string, lockHolder: string): Promise<boolean> {
    const now = Math.floor(Date.now() / 1000);
    const ttl = now + TTL_MINUTES * 60;

    const item: RepoLockItem = {
      repoName,
      lockHolder,
      acquiredAt: new Date().toISOString(),
      ttl,
    };

    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: item,
          ConditionExpression: 'attribute_not_exists(repoName) OR #ttl < :now',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':now': now },
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalCheckFailed(err)) {
        return false;
      }
      throw err;
    }
  }

  async release(repoName: string): Promise<void> {
    await this.client.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { repoName },
      }),
    );
  }

  async isLocked(repoName: string): Promise<boolean> {
    const now = Math.floor(Date.now() / 1000);
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { repoName },
      }),
    );

    if (result.Item === undefined) {
      return false;
    }

    const item = result.Item as RepoLockItem;
    return item.ttl > now;
  }
}

function isConditionalCheckFailed(err: unknown): boolean {
  if (err instanceof Error && err.name === 'ConditionalCheckFailedException') {
    return true;
  }
  return false;
}
