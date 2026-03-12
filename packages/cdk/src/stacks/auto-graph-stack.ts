import { Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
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

    this.database = new Database(this, 'Database', { prefix });
    this.queues = new QueueConstruct(this, 'Queues', { prefix });
    this.registry = new Registry(this, 'Registry', { prefix });

    this.secrets = new Secrets(this, 'Secrets', { prefix });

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
    });

    // Propagate the state machine ARN to all ECS-launching Lambda functions
    this.functions.setStateMachineArn(this.orchestration.stateMachine.stateMachineArn);

    this.monitoring = new Monitoring(this, 'Monitoring', {
      prefix,
      queues: this.queues,
      stateMachine: this.orchestration.stateMachine,
      compute: this.compute,
      projectsTable: this.database.projectsTable,
    });
  }
}
