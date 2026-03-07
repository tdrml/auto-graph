import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { AutoGraphStack } from '../stacks/auto-graph-stack.js';

describe('AutoGraphStack', () => {
  let template: Template;

  beforeAll(() => {
    const app = new App({
      context: {
        // Disable Lambda bundling in tests — we verify template structure, not bundled code
        'aws:cdk:bundling-stacks': [],
      },
    });
    const stack = new AutoGraphStack(app, 'TestStack', { prefix: 'test' });
    template = Template.fromStack(stack);
  });

  it('synthesizes without errors', () => {
    expect(template.toJSON()).toBeDefined();
  });

  describe('VPC', () => {
    it('creates exactly one VPC', () => {
      template.resourceCountIs('AWS::EC2::VPC', 1);
    });

    it('creates 4 subnets (2 public + 2 private across 2 AZs)', () => {
      template.resourceCountIs('AWS::EC2::Subnet', 4);
    });

    it('creates exactly 1 NAT gateway', () => {
      template.resourceCountIs('AWS::EC2::NatGateway', 1);
    });

    it('creates an internet gateway', () => {
      template.resourceCountIs('AWS::EC2::InternetGateway', 1);
    });
  });

  describe('DynamoDB tables', () => {
    it('creates exactly 5 DynamoDB tables', () => {
      template.resourceCountIs('AWS::DynamoDB::GlobalTable', 5);
    });

    it('creates the projects table with correct partition key', () => {
      template.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
        TableName: 'test-projects',
        KeySchema: [{ AttributeName: 'projectId', KeyType: 'HASH' }],
      });
    });

    it('creates the task-graphs table with composite key', () => {
      template.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
        TableName: 'test-task-graphs',
        KeySchema: [
          { AttributeName: 'projectId', KeyType: 'HASH' },
          { AttributeName: 'version', KeyType: 'RANGE' },
        ],
      });
    });

    it('creates the agent-runs table with GSI byProject', () => {
      template.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
        TableName: 'test-agent-runs',
        KeySchema: [{ AttributeName: 'runId', KeyType: 'HASH' }],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'byProject',
            KeySchema: [{ AttributeName: 'projectId', KeyType: 'HASH' }],
          },
        ],
      });
    });

    it('creates the task-outputs table with composite key and GSI byProject', () => {
      template.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
        TableName: 'test-task-outputs',
        KeySchema: [
          { AttributeName: 'runId', KeyType: 'HASH' },
          { AttributeName: 'outputType', KeyType: 'RANGE' },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'byProject',
            KeySchema: [{ AttributeName: 'projectId', KeyType: 'HASH' }],
          },
        ],
      });
    });

    it('creates the repo-locks table with TTL', () => {
      template.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
        TableName: 'test-repo-locks',
        KeySchema: [{ AttributeName: 'repoName', KeyType: 'HASH' }],
        TimeToLiveSpecification: {
          AttributeName: 'ttl',
          Enabled: true,
        },
      });
    });
  });

  describe('SQS queues', () => {
    it('creates 36 FIFO queues (18 work queues + 18 DLQs)', () => {
      template.resourceCountIs('AWS::SQS::Queue', 36);
    });

    it('creates per-type work queues with correct properties', () => {
      const types = [
        'bootstrap-project',
        'bootstrap-repo',
        'generate-outline',
        'plan-chapters',
        'trigger-chapter',
        'trigger-next-chapter',
        'review-chapter',
        'revise-chapter',
        'merge-chapter',
        'continuity-check',
        'final-review',
      ];

      for (const type of types) {
        template.hasResourceProperties('AWS::SQS::Queue', {
          QueueName: `test-${type}.fifo`,
          FifoQueue: true,
          VisibilityTimeout: 90,
          ContentBasedDeduplication: false,
        });
      }
    });

    it('creates the create-issues queue with 660s visibility timeout', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-create-issues.fifo',
        FifoQueue: true,
        VisibilityTimeout: 660,
        ContentBasedDeduplication: false,
      });
    });

    it('creates the reconcile queue with 120s visibility timeout', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-reconcile.fifo',
        FifoQueue: true,
        VisibilityTimeout: 120,
        ContentBasedDeduplication: false,
      });
    });

    it('creates per-type dead letter queues', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-bootstrap-project-dlq.fifo',
        FifoQueue: true,
      });
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-reconcile-dlq.fifo',
        FifoQueue: true,
      });
    });

    it('configures DLQ redrive policy with maxReceiveCount 3', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-bootstrap-project.fifo',
        RedrivePolicy: {
          maxReceiveCount: 3,
        },
      });
    });
  });

  describe('ECR repository', () => {
    it('creates exactly 1 ECR repository', () => {
      template.resourceCountIs('AWS::ECR::Repository', 1);
    });

    it('creates the workers repository with correct name', () => {
      template.hasResourceProperties('AWS::ECR::Repository', {
        RepositoryName: 'test-workers',
      });
    });

    it('has a lifecycle policy keeping last 10 images', () => {
      template.hasResourceProperties('AWS::ECR::Repository', {
        LifecyclePolicy: {
          LifecyclePolicyText: Match.serializedJson(
            Match.objectLike({
              rules: Match.arrayWith([
                Match.objectLike({
                  selection: Match.objectLike({ countNumber: 10 }),
                }),
              ]),
            }),
          ),
        },
      });
    });
  });

  describe('ECS Cluster', () => {
    it('creates exactly 1 ECS cluster', () => {
      template.resourceCountIs('AWS::ECS::Cluster', 1);
    });

    it('creates the cluster with Fargate capacity providers enabled', () => {
      template.hasResourceProperties('AWS::ECS::ClusterCapacityProviderAssociations', {
        CapacityProviders: Match.arrayWith(['FARGATE', 'FARGATE_SPOT']),
      });
    });

    it('names the cluster with the prefix', () => {
      template.hasResourceProperties('AWS::ECS::Cluster', {
        ClusterName: 'test-cluster',
      });
    });
  });

  describe('ECS Task Definitions', () => {
    it('creates exactly 8 Fargate task definitions', () => {
      template.resourceCountIs('AWS::ECS::TaskDefinition', 8);
    });

    it('creates outliner task def with 1 vCPU / 4 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-outliner',
        Cpu: '1024',
        Memory: '4096',
        RequiresCompatibilities: ['FARGATE'],
        NetworkMode: 'awsvpc',
      });
    });

    it('creates planner task def with 0.5 vCPU / 2 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-planner',
        Cpu: '512',
        Memory: '2048',
        RequiresCompatibilities: ['FARGATE'],
      });
    });

    it('creates writer task def with 1 vCPU / 4 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-writer',
        Cpu: '1024',
        Memory: '4096',
        RequiresCompatibilities: ['FARGATE'],
      });
    });

    it('creates editor task def with 0.5 vCPU / 2 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-editor',
        Cpu: '512',
        Memory: '2048',
        RequiresCompatibilities: ['FARGATE'],
      });
    });

    it('creates reviser task def with 1 vCPU / 4 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-reviser',
        Cpu: '1024',
        Memory: '4096',
        RequiresCompatibilities: ['FARGATE'],
      });
    });

    it('creates continuity-checker task def with 0.5 vCPU / 2 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-continuity-checker',
        Cpu: '512',
        Memory: '2048',
        RequiresCompatibilities: ['FARGATE'],
      });
    });

    it('creates refiner task def with 0.5 vCPU / 2 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-refiner',
        Cpu: '512',
        Memory: '2048',
        RequiresCompatibilities: ['FARGATE'],
      });
    });

    it('creates issue-editor task def with 1 vCPU / 4 GB', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Family: 'test-issue-editor',
        Cpu: '1024',
        Memory: '4096',
        RequiresCompatibilities: ['FARGATE'],
      });
    });
  });

  describe('Lambda functions', () => {
    it('creates 20 Lambda functions', () => {
      template.resourceCountIs('AWS::Lambda::Function', 20);
    });

    it('webhook-handler has correct runtime and memory', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        Runtime: 'nodejs20.x',
        MemorySize: 256,
        Timeout: 60,
        Handler: 'index.handler',
      });
    });

    it('reconcile function has 120 second timeout', () => {
      // reconcile function has a longer timeout than the others
      template.hasResourceProperties('AWS::Lambda::Function', {
        Runtime: 'nodejs20.x',
        MemorySize: 256,
        Timeout: 120,
      });
    });

    it('creates 18 SQS event source mappings (one per handler)', () => {
      template.resourceCountIs('AWS::Lambda::EventSourceMapping', 18);
    });

    it('SQS event sources use batch size 1', () => {
      template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
        BatchSize: 1,
        FunctionResponseTypes: ['ReportBatchItemFailures'],
      });
    });
  });

  describe('EventBridge schedule', () => {
    it('creates an EventBridge rule for reconcile-enqueuer', () => {
      template.hasResourceProperties('AWS::Events::Rule', {
        ScheduleExpression: 'rate(5 minutes)',
        State: 'ENABLED',
      });
    });
  });

  describe('Step Functions', () => {
    it('creates exactly 1 state machine', () => {
      template.resourceCountIs('AWS::StepFunctions::StateMachine', 1);
    });

    it('names the state machine with the prefix', () => {
      template.hasResourceProperties('AWS::StepFunctions::StateMachine', {
        StateMachineName: 'test-ecs-poller',
      });
    });

    it('state machine definition includes Wait, LambdaInvoke, and Choice states', () => {
      // DefinitionString is an Fn::Join intrinsic (not a plain string) because it
      // contains token references to the Lambda ARN. Extract the joined parts and
      // parse the resulting JSON to verify the state machine structure.
      const machines = template.findResources('AWS::StepFunctions::StateMachine');
      const machine = Object.values(machines)[0]!;
      const defParts = machine.Properties.DefinitionString['Fn::Join'];
      expect(defParts).toBeDefined();
      const jsonStr = defParts[1]
        .map((part: unknown) => (typeof part === 'string' ? part : '__TOKEN__'))
        .join(defParts[0]);
      const definition = JSON.parse(jsonStr);
      expect(definition.States.WaitBeforeCheck).toMatchObject({ Type: 'Wait', Seconds: 30 });
      expect(definition.States.InvokeReconcile).toMatchObject({ Type: 'Task' });
      expect(definition.States.CheckTaskStatus).toMatchObject({ Type: 'Choice' });
      expect(definition.States.TaskSucceeded).toMatchObject({ Type: 'Succeed' });
      expect(definition.States.TaskFailed).toMatchObject({ Type: 'Fail' });
    });
  });

  describe('SNS', () => {
    it('creates exactly 1 SNS topic for alerts', () => {
      template.resourceCountIs('AWS::SNS::Topic', 1);
    });

    it('names the topic with the prefix', () => {
      template.hasResourceProperties('AWS::SNS::Topic', {
        TopicName: 'test-alerts',
      });
    });
  });

  describe('CloudWatch alarms', () => {
    it('creates 21 CloudWatch alarms (18 per-type DLQ + 3 operational)', () => {
      template.resourceCountIs('AWS::CloudWatch::Alarm', 21);
    });

    it('creates a composite alarm for any DLQ messages', () => {
      template.resourceCountIs('AWS::CloudWatch::CompositeAlarm', 1);
    });

    it('creates per-type DLQ alarms', () => {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'test-dlq-bootstrap-project',
        MetricName: 'ApproximateNumberOfMessagesVisible',
        Namespace: 'AWS/SQS',
        Threshold: 0,
        ComparisonOperator: 'GreaterThanThreshold',
      });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'test-dlq-reconcile',
        MetricName: 'ApproximateNumberOfMessagesVisible',
        Namespace: 'AWS/SQS',
        Threshold: 0,
        ComparisonOperator: 'GreaterThanThreshold',
      });
    });

    it('creates a Lambda error rate alarm', () => {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'test-lambda-error-rate',
        Threshold: 5,
      });
    });

    it('creates an ECS task failure alarm', () => {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'test-ecs-task-failures',
        Namespace: 'AutoGraph',
        MetricName: 'ECSTaskFailures',
        Threshold: 3,
        ComparisonOperator: 'GreaterThanThreshold',
      });
    });

    it('creates a Step Functions execution failure alarm', () => {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'test-sfn-execution-failure',
        Namespace: 'AWS/States',
        Threshold: 0,
        ComparisonOperator: 'GreaterThanThreshold',
      });
    });
  });

  describe('CloudWatch dashboard', () => {
    it('creates exactly 1 dashboard', () => {
      template.resourceCountIs('AWS::CloudWatch::Dashboard', 1);
    });

    it('names the dashboard with the prefix', () => {
      template.hasResourceProperties('AWS::CloudWatch::Dashboard', {
        DashboardName: 'test-operations',
      });
    });
  });

  describe('API Gateway', () => {
    it('creates exactly 1 HTTP API', () => {
      template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    });

    it('names the API with the prefix', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
        Name: 'test-webhook-api',
        ProtocolType: 'HTTP',
      });
    });

    it('creates a POST /webhook route', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'POST /webhook',
      });
    });

    it('creates a Lambda integration for the webhook route', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
        IntegrationType: 'AWS_PROXY',
        PayloadFormatVersion: '2.0',
      });
    });
  });
});
