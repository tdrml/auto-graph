import { Duration, Fn, SecretValue, Stack, ArnFormat } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Database } from './database.js';
import type { QueueConstruct } from './queue.js';
import type { ComputeCluster } from './compute.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 4 levels up from packages/cdk/src/constructs/ → repo root
const repoRoot = path.resolve(__dirname, '../../../..');
const handlersDir = path.join(repoRoot, 'packages', 'lambdas', 'src', 'handlers');

export interface FunctionsProps {
  prefix: string;
  vpc: ec2.IVpc;
  database: Database;
  queues: QueueConstruct;
  compute: ComputeCluster;
  githubTokenSecret: secretsmanager.ISecret;
  webhookSecret: secretsmanager.ISecret;
  githubOrg: string;
  orchestrationRepo: string;
  logLevel: string;
}

interface SqsHandlerConfig {
  name: string;
  timeout: number;
}

const SQS_HANDLERS: SqsHandlerConfig[] = [
  { name: 'bootstrap-project', timeout: 60 },
  { name: 'bootstrap-repo', timeout: 60 },
  { name: 'generate-outline', timeout: 60 },
  { name: 'plan-chapters', timeout: 60 },
  { name: 'create-issues', timeout: 600 },
  { name: 'trigger-chapter', timeout: 60 },
  { name: 'trigger-next-chapter', timeout: 60 },
  { name: 'reconcile', timeout: 120 },
  { name: 'review-chapter', timeout: 60 },
  { name: 'revise-chapter', timeout: 60 },
  { name: 'merge-chapter', timeout: 60 },
  { name: 'continuity-check', timeout: 60 },
  { name: 'continuity-audit', timeout: 60 },
  { name: 'final-review', timeout: 60 },
];

function toPascalCase(str: string): string {
  return str
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

// Handlers that launch ECS tasks — receive STATE_MACHINE_ARN env var
const ECS_LAUNCHING_HANDLERS = new Set([
  'generate-outline',
  'plan-chapters',
  'trigger-chapter',
  'review-chapter',
  'revise-chapter',
  'continuity-check',
  'continuity-audit',
]);

export class AutoGraphFunctions extends Construct {
  public readonly webhookHandler: NodejsFunction;
  public readonly reconcileEnqueuer: NodejsFunction;
  public readonly reconcileFn: NodejsFunction;
  public readonly recoveryFn: NodejsFunction;
  private readonly ecsLaunchingFunctions: NodejsFunction[] = [];

  constructor(scope: Construct, id: string, props: FunctionsProps) {
    super(scope, id);

    const {
      prefix,
      vpc,
      database,
      queues,
      compute,
      githubTokenSecret,
      webhookSecret,
      githubOrg,
      orchestrationRepo,
      logLevel,
    } = props;

    // Build task definition ARN environment variables
    const taskDefEnvVars: Record<string, string> = {};
    for (const [name, taskDef] of compute.taskDefinitions) {
      const envKey = `${name.toUpperCase().replace(/-/g, '_')}_TASK_DEF_ARN`;
      taskDefEnvVars[envKey] = taskDef.taskDefinitionArn;
    }

    // Common environment variables for all Lambda functions
    const commonEnv: Record<string, string> = {
      DYNAMODB_TABLE_PREFIX: prefix,
      SQS_QUEUE_URL_PREFIX: queues.queueUrlPrefix,
      ECS_CLUSTER_ARN: compute.cluster.clusterArn,
      ECS_SUBNETS: Fn.join(',', vpc.privateSubnets.map((s) => s.subnetId)),
      ECS_SECURITY_GROUPS: compute.taskSecurityGroup.securityGroupId,
      GITHUB_TOKEN: SecretValue.secretsManager(githubTokenSecret.secretName).unsafeUnwrap(),
      GITHUB_ORG: githubOrg,
      ORCHESTRATION_REPO: orchestrationRepo,
      LOG_LEVEL: logLevel,
      ...taskDefEnvVars,
    };

    // Shared bundling configuration
    const bundling = {
      projectRoot: repoRoot,
      depsLockFilePath: path.join(repoRoot, 'pnpm-lock.yaml'),
      externalModules: ['@aws-sdk/*'],
    };

    // Create webhook handler — triggered via API Gateway
    this.webhookHandler = new NodejsFunction(this, 'WebhookHandlerFn', {
      entry: path.join(handlersDir, 'webhook-handler.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_20_X,
      timeout: Duration.seconds(60),
      memorySize: 256,
      bundling,
      environment: {
        ...commonEnv,
        GITHUB_WEBHOOK_SECRET: SecretValue.secretsManager(webhookSecret.secretName).unsafeUnwrap(),
      },
    });

    // Create reconcile-enqueuer — triggered via EventBridge schedule
    this.reconcileEnqueuer = new NodejsFunction(this, 'ReconcileEnqueuerFn', {
      entry: path.join(handlersDir, 'reconcile-enqueuer.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_20_X,
      timeout: Duration.seconds(60),
      memorySize: 256,
      bundling,
      environment: commonEnv,
    });

    // EventBridge rule: trigger reconcile-enqueuer every 5 minutes
    const scheduleRule = new events.Rule(this, 'ReconcileScheduleRule', {
      schedule: events.Schedule.rate(Duration.minutes(5)),
    });
    scheduleRule.addTarget(new targets.LambdaFunction(this.reconcileEnqueuer));

    // Create rate-limit recovery handler — invoked by the rate-limit-waiter
    // Step Functions state machine (not SQS-triggered)
    this.recoveryFn = new NodejsFunction(this, 'RateLimitRecoveryFn', {
      entry: path.join(handlersDir, 'rate-limit-recovery.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_20_X,
      timeout: Duration.seconds(120),
      memorySize: 256,
      bundling,
      environment: commonEnv,
    });

    // Create SQS-triggered handlers — each wired to its own dedicated queue
    const sqsFunctions: NodejsFunction[] = [];
    let reconcileFn: NodejsFunction | undefined;
    for (const config of SQS_HANDLERS) {
      const fn = new NodejsFunction(this, `${toPascalCase(config.name)}Fn`, {
        entry: path.join(handlersDir, `${config.name}.ts`),
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_20_X,
        timeout: Duration.seconds(config.timeout),
        memorySize: 256,
        bundling,
        environment: commonEnv,
      });

      // Wire to per-handler queue (1:1 mapping)
      const handlerQueue = queues.queues.get(config.name as Parameters<typeof queues.queues.get>[0]);
      if (!handlerQueue) {
        throw new Error(`No queue found for handler: ${config.name}`);
      }

      fn.addEventSource(
        new SqsEventSource(handlerQueue, {
          batchSize: 1,
          reportBatchItemFailures: true,
        }),
      );

      if (config.name === 'reconcile') {
        reconcileFn = fn;
      }

      if (ECS_LAUNCHING_HANDLERS.has(config.name)) {
        this.ecsLaunchingFunctions.push(fn);
      }

      sqsFunctions.push(fn);
    }

    if (reconcileFn === undefined) {
      throw new Error('reconcile function was not created');
    }
    this.reconcileFn = reconcileFn;

    // Grant permissions to all Lambda functions
    const allFunctions: lambda.IFunction[] = [
      this.webhookHandler,
      this.reconcileEnqueuer,
      this.recoveryFn,
      ...sqsFunctions,
    ];

    for (const fn of allFunctions) {
      this.grantPermissions(fn, database, queues, compute);
      githubTokenSecret.grantRead(fn);
    }
  }

  /**
   * Sets the ENSURE_NAT_LAMBDA_ARN environment variable on all Lambda functions
   * that launch ECS tasks and grants lambda:InvokeFunction permission so each
   * handler can start the shared NAT instance before running Fargate tasks.
   */
  public setEnsureNatLambdaArn(arn: string): void {
    for (const fn of this.ecsLaunchingFunctions) {
      fn.addEnvironment('ENSURE_NAT_LAMBDA_ARN', arn);
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['lambda:InvokeFunction'],
          resources: [arn],
        }),
      );
    }
  }

  /**
   * Sets the STATE_MACHINE_ARN environment variable on all Lambda functions that
   * launch ECS tasks, enabling them to start Step Functions executions.
   * Also grants the necessary states:StartExecution permission.
   */
  public setStateMachineArn(arn: string): void {
    for (const fn of this.ecsLaunchingFunctions) {
      fn.addEnvironment('STATE_MACHINE_ARN', arn);
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['states:StartExecution'],
          resources: [arn],
        }),
      );
    }
  }

  /**
   * Wires the rate-limit circuit breaker infrastructure to the reconcile and
   * recovery Lambdas.
   *
   * The recovery Lambda is invoked BY the waiter SFN, so referencing the
   * waiter's ARN token in its environment would create a circular CFn
   * dependency. We break the cycle by constructing the ARN from the known
   * state machine name instead.
   */
  public setRateLimitArns(
    waiterArn: string,
    waiterName: string,
    alertsTopicArn: string,
  ): void {
    // Reconcile Lambda — safe to use the token; reconcile isn't referenced by the waiter SFN.
    this.reconcileFn.addEnvironment('RATE_LIMIT_WAITER_ARN', waiterArn);
    this.reconcileFn.addEnvironment('ALERTS_TOPIC_ARN', alertsTopicArn);
    this.reconcileFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['states:StartExecution'],
        resources: [waiterArn],
      }),
    );
    this.reconcileFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['sns:Publish'],
        resources: [alertsTopicArn],
      }),
    );

    // Recovery Lambda — construct the ARN from the known name to avoid CFn cycle.
    const stack = Stack.of(this);
    const recoveryWaiterArn = stack.formatArn({
      service: 'states',
      resource: 'stateMachine',
      resourceName: waiterName,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });
    this.recoveryFn.addEnvironment('RATE_LIMIT_WAITER_ARN', recoveryWaiterArn);
    this.recoveryFn.addEnvironment('ALERTS_TOPIC_ARN', alertsTopicArn);
    this.recoveryFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['states:StartExecution'],
        resources: [recoveryWaiterArn],
      }),
    );
    this.recoveryFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['sns:Publish'],
        resources: [alertsTopicArn],
      }),
    );
  }

  private grantPermissions(
    fn: lambda.IFunction,
    database: Database,
    queues: QueueConstruct,
    compute: ComputeCluster,
  ): void {
    // DynamoDB read/write access to all tables
    database.projectsTable.grantReadWriteData(fn);
    database.taskGraphsTable.grantReadWriteData(fn);
    database.agentRunsTable.grantReadWriteData(fn);
    database.taskOutputsTable.grantReadWriteData(fn);
    database.repoLocksTable.grantReadWriteData(fn);

    // SQS send messages — grant on all queues (handlers enqueue to any type)
    for (const queue of queues.queues.values()) {
      queue.grantSendMessages(fn);
    }

    const taskDefArns = [...compute.taskDefinitions.values()].map(
      (td) => td.taskDefinitionArn,
    );

    // ECS run tasks
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ecs:RunTask'],
        resources: taskDefArns,
      }),
    );

    // ECS describe tasks
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ecs:DescribeTasks'],
        resources: ['*'],
        conditions: {
          ArnEquals: {
            'ecs:cluster': compute.cluster.clusterArn,
          },
        },
      }),
    );

    // IAM PassRole for ECS task and execution roles
    const roleArns = [...compute.taskDefinitions.values()].flatMap((td) => {
      const arns = [td.taskRole.roleArn];
      if (td.executionRole !== undefined) {
        arns.push(td.executionRole.roleArn);
      }
      return arns;
    });

    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['iam:PassRole'],
        resources: roleArns,
        conditions: {
          StringLike: {
            'iam:PassedToService': 'ecs-tasks.amazonaws.com',
          },
        },
      }),
    );
  }
}
