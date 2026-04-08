import { Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { Database } from '../constructs/database.js';
import { QueueConstruct } from '../constructs/queue.js';
import { Registry } from '../constructs/registry.js';
import { Secrets } from '../constructs/secrets.js';
import { ComputeCluster } from '../constructs/compute.js';
import { AutoGraphFunctions } from '../constructs/functions.js';
import { AutoGraphApi } from '../constructs/api.js';
import { Orchestration } from '../constructs/orchestration.js';
import { Monitoring } from '../constructs/monitoring.js';

export interface AutoGraphStackProps extends StackProps {
  prefix: string;
  githubOrg?: string;
  orchestrationRepo?: string;
  logLevel?: string;
}

export class AutoGraphStack extends Stack {
  public readonly database: Database;
  public readonly queues: QueueConstruct;
  public readonly registry: Registry;
  public readonly secrets: Secrets;
  public readonly compute: ComputeCluster;
  public readonly functions: AutoGraphFunctions;
  public readonly api: AutoGraphApi;
  public readonly orchestration: Orchestration;
  public readonly monitoring: Monitoring;
  public readonly rateLimitAlertsTopic: sns.Topic;

  constructor(scope: Construct, id: string, props: AutoGraphStackProps) {
    super(scope, id, props);

    const { prefix } = props;
    const githubOrg = props.githubOrg ?? '';
    const orchestrationRepo = props.orchestrationRepo ?? '';
    const logLevel = props.logLevel ?? 'info';

    // Import shared VPC from agentic-sdlc via SSM parameters
    const vpcId = ssm.StringParameter.valueFromLookup(this, '/asdlc/vpc-id');
    const privateSubnetIdsRaw = ssm.StringParameter.valueFromLookup(this, '/asdlc/private-subnet-ids');
    const availabilityZones = ['us-east-1a', 'us-east-1b'];
    const privateSubnetIds = privateSubnetIdsRaw.split(',');
    // Pad to match AZ count during CDK's dummy-value synthesis pass
    while (privateSubnetIds.length < availabilityZones.length) {
      privateSubnetIds.push(privateSubnetIds[0]!);
    }

    const vpc = ec2.Vpc.fromVpcAttributes(this, 'SharedVpc', {
      vpcId,
      availabilityZones,
      privateSubnetIds,
    });

    // Create the rate-limit alerts SNS topic BEFORE Functions and Orchestration
    // so both can reference it without creating cyclic dependencies.
    this.rateLimitAlertsTopic = new sns.Topic(this, 'RateLimitAlertsTopic', {
      topicName: `${prefix}-rate-limit-alerts`,
    });

    this.database = new Database(this, 'Database', { prefix });
    this.queues = new QueueConstruct(this, 'Queues', { prefix });
    this.registry = new Registry(this, 'Registry', { prefix });

    this.secrets = new Secrets(this, 'Secrets', {
      githubTokenSecretName: 'auto-graph/github-token',
      claudeOAuthSecretName: 'agentic-sdlc/dev/claude-oauth',
      webhookSecretName: 'dev/github/webhook-secret',
    });

    this.compute = new ComputeCluster(this, 'Compute', {
      prefix,
      vpc,
      workersRepository: this.registry.workersRepository,
      githubTokenSecret: this.secrets.githubToken,
      claudeOAuthTokenSecret: this.secrets.claudeOAuthToken,
      githubOrg,
      taskOutputsTable: this.database.taskOutputsTable,
    });

    this.functions = new AutoGraphFunctions(this, 'Functions', {
      prefix,
      vpc,
      database: this.database,
      queues: this.queues,
      compute: this.compute,
      githubTokenSecret: this.secrets.githubToken,
      webhookSecret: this.secrets.webhookSecret,
      githubOrg,
      orchestrationRepo,
      logLevel,
    });

    this.api = new AutoGraphApi(this, 'Api', {
      prefix,
      webhookHandler: this.functions.webhookHandler,
    });

    this.orchestration = new Orchestration(this, 'Orchestration', {
      prefix,
      reconcileFn: this.functions.reconcileFn,
      recoveryFn: this.functions.recoveryFn,
    });

    // Ensure the shared NAT instance is running before ECS tasks launch.
    // The Lambda ARN is exported by the agentic-sdlc ECS stack via SSM.
    const ensureNatLambdaArn = ssm.StringParameter.valueForStringParameter(
      this, '/asdlc/dev/ensure-nat-running-lambda-arn',
    );
    this.functions.setEnsureNatLambdaArn(ensureNatLambdaArn);

    // Propagate the state machine ARN to the dispatcher Lambda.
    // Pass the known name (not the ARN token) to avoid a CFn cyclic dependency
    // — the dispatcher is both the SFN-invoked reconcile function and the
    // SFN-referencing ECS-launcher.
    const ecsPollerName = `${prefix}-ecs-poller`;
    this.functions.setStateMachineArn(ecsPollerName);

    // Wire the rate-limit circuit breaker ARNs to reconcile + recovery Lambdas.
    // Pass the literal waiter name to avoid a CFn cyclic dependency — the
    // recovery Lambda is invoked BY the waiter SFN, so we must not reference
    // the SFN resource from the Lambda's environment/IAM.
    const waiterName = `${prefix}-rate-limit-waiter`;
    this.functions.setRateLimitArns(
      this.orchestration.rateLimitWaiter.stateMachineArn,
      waiterName,
      this.rateLimitAlertsTopic.topicArn,
    );

    this.monitoring = new Monitoring(this, 'Monitoring', {
      prefix,
      queues: this.queues,
      stateMachine: this.orchestration.stateMachine,
      compute: this.compute,
      projectsTable: this.database.projectsTable,
    });
  }
}
