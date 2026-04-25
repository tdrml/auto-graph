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

export class AutoGraphFunctions extends Construct {
  public readonly webhookHandler: NodejsFunction;
  public readonly reconcileEnqueuer: NodejsFunction;
  public readonly reconcileFn: NodejsFunction;
  public readonly recoveryFn: NodejsFunction;
  public readonly dispatcherFn: NodejsFunction;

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
      SQS_QUEUE_URL: queues.queue.queueUrl,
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

    // Create reconcile-enqueuer — triggered via EventBridge schedule.
    // Timeout is 180s because Sweep 0 may need up to ~60s to disable an SQS
    // Event Source Mapping when recovering from a dispatcher stall.
    this.reconcileEnqueuer = new NodejsFunction(this, 'ReconcileEnqueuerFn', {
      entry: path.join(handlersDir, 'reconcile-enqueuer.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_20_X,
      timeout: Duration.seconds(180),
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

    // Create single dispatcher Lambda — routes SQS messages by workItem.type
    // and handles Step Functions direct invocations for reconcile polling.
    // Uses the maximum timeout (600s) across all handler types.
    this.dispatcherFn = new NodejsFunction(this, 'DispatcherFn', {
      entry: path.join(handlersDir, 'dispatcher.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_20_X,
      timeout: Duration.seconds(600),
      memorySize: 256,
      bundling,
      environment: commonEnv,
    });

    // Wire dispatcher to the single consolidated queue
    this.dispatcherFn.addEventSource(
      new SqsEventSource(queues.queue, {
        batchSize: 1,
        reportBatchItemFailures: true,
      }),
    );

    // The dispatcher also serves as the reconcile function for Step Functions
    // orchestration (it detects SQS vs direct invocation and routes accordingly)
    this.reconcileFn = this.dispatcherFn;

    // Sweep 0 of the reconcile-enqueuer needs the dispatcher function name to
    // detect stalls and to identify the ESMs to reset.
    this.reconcileEnqueuer.addEnvironment(
      'DISPATCHER_FUNCTION_NAME',
      this.dispatcherFn.functionName,
    );

    // Permissions for Sweep 0: detect dispatcher stall + reset its SQS ESM.
    // - cloudwatch:GetMetricStatistics has no resource-level permission, must
    //   be `*`.
    // - lambda:ListEventSourceMappings is also resource-`*`; AWS does not
    //   support scoping it by FunctionArn at deploy time.
    // - lambda:GetEventSourceMapping / lambda:UpdateEventSourceMapping are
    //   scoped by ARN pattern + a FunctionArn condition, so the enqueuer can
    //   only act on ESMs that target the dispatcher.
    this.reconcileEnqueuer.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cloudwatch:GetMetricStatistics'],
        resources: ['*'],
      }),
    );
    this.reconcileEnqueuer.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['lambda:ListEventSourceMappings'],
        resources: ['*'],
      }),
    );
    const stack = Stack.of(this);
    this.reconcileEnqueuer.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['lambda:GetEventSourceMapping', 'lambda:UpdateEventSourceMapping'],
        resources: [
          `arn:aws:lambda:${stack.region}:${stack.account}:event-source-mapping:*`,
        ],
        conditions: {
          StringEquals: {
            'lambda:FunctionArn': this.dispatcherFn.functionArn,
          },
        },
      }),
    );

    // Grant permissions to all Lambda functions
    const allFunctions: lambda.IFunction[] = [
      this.webhookHandler,
      this.reconcileEnqueuer,
      this.recoveryFn,
      this.dispatcherFn,
    ];

    for (const fn of allFunctions) {
      this.grantPermissions(fn, database, queues, compute);
      githubTokenSecret.grantRead(fn);
    }
  }

  /**
   * Sets the ENSURE_NAT_LAMBDA_ARN environment variable on the dispatcher
   * Lambda (which handles all ECS-launching work item types) and grants
   * lambda:InvokeFunction permission.
   */
  public setEnsureNatLambdaArn(arn: string): void {
    this.dispatcherFn.addEnvironment('ENSURE_NAT_LAMBDA_ARN', arn);
    this.dispatcherFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['lambda:InvokeFunction'],
        resources: [arn],
      }),
    );
  }

  /**
   * Sets the STATE_MACHINE_ARN environment variable on the dispatcher Lambda,
   * enabling it to start Step Functions executions for ECS task polling.
   *
   * The dispatcher is also the reconcileFn invoked by the SFN, so referencing
   * the SFN's ARN token would create a CFn cyclic dependency. We break the
   * cycle by constructing the ARN from the known state machine name.
   */
  public setStateMachineArn(stateMachineName: string): void {
    const stack = Stack.of(this);
    const arn = stack.formatArn({
      service: 'states',
      resource: 'stateMachine',
      resourceName: stateMachineName,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });
    this.dispatcherFn.addEnvironment('STATE_MACHINE_ARN', arn);
    this.dispatcherFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['states:StartExecution'],
        resources: [arn],
      }),
    );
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
    // Reconcile (dispatcher) Lambda — safe to use the token; reconcile isn't
    // referenced by the waiter SFN.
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

    // SQS send messages — single consolidated queue
    queues.queue.grantSendMessages(fn);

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
