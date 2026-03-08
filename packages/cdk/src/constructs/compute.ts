import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

export interface ComputeProps {
  prefix: string;
  vpc: ec2.Vpc;
  workersRepository: ecr.Repository;
  githubTokenSecret: secretsmanager.ISecret;
  claudeOAuthTokenSecret: secretsmanager.ISecret;
  githubOrg: string;
  taskOutputsTable: dynamodb.ITableV2;
}

interface TaskConfig {
  name: string;
  cpu: number;
  memoryLimitMiB: number;
  timeoutMinutes: number;
}

const TASK_CONFIGS: TaskConfig[] = [
  { name: 'outliner', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 45 },
  { name: 'planner', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 45 },
  { name: 'writer', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 45 },
  { name: 'editor', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 15 },
  { name: 'reviser', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 45 },
  { name: 'continuity-checker', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 15 },
  { name: 'refiner', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 15 },
  { name: 'issue-editor', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 45 },
];

function toPascalCase(str: string): string {
  return str
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export class ComputeCluster extends Construct {
  public readonly cluster: ecs.Cluster;
  public readonly taskSecurityGroup: ec2.SecurityGroup;
  public readonly taskDefinitions: Map<string, ecs.FargateTaskDefinition>;

  constructor(scope: Construct, id: string, props: ComputeProps) {
    super(scope, id);

    const { prefix, vpc, workersRepository, githubTokenSecret, claudeOAuthTokenSecret, githubOrg, taskOutputsTable } = props;

    this.cluster = new ecs.Cluster(this, 'Cluster', {
      clusterName: `${prefix}-cluster`,
      vpc,
      enableFargateCapacityProviders: true,
    });

    this.taskSecurityGroup = new ec2.SecurityGroup(this, 'TaskSecurityGroup', {
      vpc,
      description: 'Security group for ECS worker tasks',
      allowAllOutbound: true,
    });

    this.taskDefinitions = new Map();

    for (const config of TASK_CONFIGS) {
      const taskDef = new ecs.FargateTaskDefinition(
        this,
        `${toPascalCase(config.name)}TaskDef`,
        {
          family: `${prefix}-${config.name}`,
          cpu: config.cpu,
          memoryLimitMiB: config.memoryLimitMiB,
        },
      );

      // Grant read access to secrets for the task role (runtime access by container code)
      githubTokenSecret.grantRead(taskDef.taskRole);
      claudeOAuthTokenSecret.grantRead(taskDef.taskRole);

      // Grant read access to task outputs table (worker fetches system prompt from DynamoDB)
      taskOutputsTable.grantReadData(taskDef.taskRole);

      taskDef.addContainer(toPascalCase(config.name), {
        containerName: config.name,
        image: ecs.ContainerImage.fromEcrRepository(workersRepository),
        environment: {
          WORKER_TYPE: config.name,
          TASK_TIMEOUT_MINUTES: String(config.timeoutMinutes),
          GITHUB_ORG: githubOrg,
        },
        secrets: {
          GITHUB_TOKEN: ecs.Secret.fromSecretsManager(githubTokenSecret),
          CLAUDE_CODE_OAUTH_TOKEN: ecs.Secret.fromSecretsManager(claudeOAuthTokenSecret),
        },
        logging: ecs.LogDrivers.awsLogs({
          streamPrefix: config.name,
        }),
      });

      this.taskDefinitions.set(config.name, taskDef);
    }
  }
}
