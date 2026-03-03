import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';

export interface DatabaseProps {
  prefix: string;
}

export class Database extends Construct {
  public readonly projectsTable: dynamodb.TableV2;
  public readonly taskGraphsTable: dynamodb.TableV2;
  public readonly agentRunsTable: dynamodb.TableV2;
  public readonly taskOutputsTable: dynamodb.TableV2;
  public readonly repoLocksTable: dynamodb.TableV2;

  constructor(scope: Construct, id: string, props: DatabaseProps) {
    super(scope, id);

    const { prefix } = props;

    this.projectsTable = new dynamodb.TableV2(this, 'ProjectsTable', {
      tableName: `${prefix}-projects`,
      partitionKey: { name: 'projectId', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
    });

    this.taskGraphsTable = new dynamodb.TableV2(this, 'TaskGraphsTable', {
      tableName: `${prefix}-task-graphs`,
      partitionKey: { name: 'projectId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'version', type: dynamodb.AttributeType.NUMBER },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
    });

    this.agentRunsTable = new dynamodb.TableV2(this, 'AgentRunsTable', {
      tableName: `${prefix}-agent-runs`,
      partitionKey: { name: 'runId', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      globalSecondaryIndexes: [
        {
          indexName: 'byProject',
          partitionKey: { name: 'projectId', type: dynamodb.AttributeType.STRING },
        },
      ],
    });

    this.taskOutputsTable = new dynamodb.TableV2(this, 'TaskOutputsTable', {
      tableName: `${prefix}-task-outputs`,
      partitionKey: { name: 'runId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'outputType', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      globalSecondaryIndexes: [
        {
          indexName: 'byProject',
          partitionKey: { name: 'projectId', type: dynamodb.AttributeType.STRING },
        },
      ],
    });

    this.repoLocksTable = new dynamodb.TableV2(this, 'RepoLocksTable', {
      tableName: `${prefix}-repo-locks`,
      partitionKey: { name: 'repoName', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'ttl',
    });
  }
}
