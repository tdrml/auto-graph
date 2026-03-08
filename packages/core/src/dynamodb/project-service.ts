import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { ProjectConfig } from '../config/index.js';
import type { ProjectItem, ProjectStatus } from './types.js';

const ACTIVE_STATUSES: ProjectStatus[] = ['WRITING', 'REVIEWING'];

export class ProjectService {
  private readonly tableName: string;

  constructor(
    private readonly client: DynamoDBDocumentClient,
    prefix: string,
  ) {
    this.tableName = `${prefix}-projects`;
  }

  async create(item: ProjectItem): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: item,
      }),
    );
  }

  async get(projectId: string): Promise<ProjectItem | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { projectId },
      }),
    );
    return result.Item as ProjectItem | undefined;
  }

  async updateStatus(projectId: string, status: ProjectStatus): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId },
        UpdateExpression: 'SET #status = :status, updatedAt = :updatedAt',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':status': status,
          ':updatedAt': new Date().toISOString(),
        },
      }),
    );
  }

  async updateWordCount(projectId: string, totalWordCount: number): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId },
        UpdateExpression: 'SET totalWordCount = :wc, updatedAt = :updatedAt',
        ExpressionAttributeValues: {
          ':wc': totalWordCount,
          ':updatedAt': new Date().toISOString(),
        },
      }),
    );
  }

  async setComplete(
    projectId: string,
    totalWordCount: number,
    chapterCount: number,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId },
        UpdateExpression:
          'SET #status = :status, completedAt = :completedAt, totalWordCount = :wc, chapterCount = :cc, updatedAt = :updatedAt',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':status': 'COMPLETE' as ProjectStatus,
          ':completedAt': now,
          ':wc': totalWordCount,
          ':cc': chapterCount,
          ':updatedAt': now,
        },
      }),
    );
  }

  async updateConfig(projectId: string, config: ProjectConfig): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId },
        UpdateExpression: 'SET config = :config, updatedAt = :updatedAt',
        ExpressionAttributeValues: {
          ':config': config,
          ':updatedAt': new Date().toISOString(),
        },
      }),
    );
  }

  async listActive(): Promise<ProjectItem[]> {
    const result = await this.client.send(
      new ScanCommand({
        TableName: this.tableName,
        FilterExpression: '#status IN (:s1, :s2)',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':s1': ACTIVE_STATUSES[0],
          ':s2': ACTIVE_STATUSES[1],
        },
      }),
    );
    return (result.Items ?? []) as ProjectItem[];
  }

  async updateRepo(projectId: string, repoUrl: string, status: ProjectStatus): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { projectId },
        UpdateExpression: 'SET repoUrl = :repoUrl, #status = :status, updatedAt = :updatedAt',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':repoUrl': repoUrl,
          ':status': status,
          ':updatedAt': new Date().toISOString(),
        },
      }),
    );
  }
}
