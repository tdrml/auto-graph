import { Construct } from 'constructs';
import { Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

export interface ComputeProps {
  prefix: string;
  vpc: ec2.IVpc;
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
  { name: 'auditor', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 120 },
  { name: 'fixer', cpu: 2048, memoryLimitMiB: 8192, timeoutMinutes: 60 },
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

      // Grant read/write access to task outputs table (worker fetches system
      // prompt from DynamoDB and saves the rate-limit reset hint on limit hits)
      taskOutputsTable.grantReadWriteData(taskDef.taskRole);

      // Grant read access to this worker's model- and effort-selection SSM
      // parameters. Values are managed out-of-band via `aws ssm put-parameter`
      // so operators can tune model (e.g. sonnet for planner, opus for writer)
      // and reasoning effort (e.g. low for continuity-checker, xhigh for
      // writer) per worker type without a CDK redeploy.
      const stack = Stack.of(this);
      taskDef.taskRole.addToPrincipalPolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [
            `arn:aws:ssm:${stack.region}:${stack.account}:parameter/auto-graph/worker-model/${config.name}`,
            `arn:aws:ssm:${stack.region}:${stack.account}:parameter/auto-graph/worker-effort/${config.name}`,
          ],
        }),
      );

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
