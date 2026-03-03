import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { AutoGraphStack } from '../stacks/auto-graph-stack.js';

describe('AutoGraphStack', () => {
  let template: Template;

  beforeAll(() => {
    const app = new App();
    const stack = new AutoGraphStack(app, 'TestStack', { prefix: 'test' });
    template = Template.fromStack(stack);
  });

  it('matches snapshot', () => {
    expect(template.toJSON()).toMatchSnapshot();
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
    it('creates exactly 2 FIFO queues', () => {
      template.resourceCountIs('AWS::SQS::Queue', 2);
    });

    it('creates the main work queue with correct properties', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-work-queue.fifo',
        FifoQueue: true,
        VisibilityTimeout: 900,
        ContentBasedDeduplication: false,
      });
    });

    it('creates the dead letter queue', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-work-dlq.fifo',
        FifoQueue: true,
      });
    });

    it('configures DLQ redrive policy with maxReceiveCount 3', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'test-work-queue.fifo',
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
});
