import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { ECSClient, RunTaskCommand, DescribeTasksCommand } from '@aws-sdk/client-ecs';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { launchECSTask, getECSTaskStatus } from '../ecs-launcher.js';
import type { EnvironmentConfig } from '@auto-graph/core';

const ecsMock = mockClient(ECSClient);
const lambdaMock = mockClient(LambdaClient);
const sfnMock = mockClient(SFNClient);

beforeEach(() => {
  ecsMock.reset();
  lambdaMock.reset();
  sfnMock.reset();
});

const config: EnvironmentConfig = {
  AWS_REGION: 'us-east-1',
  DYNAMODB_TABLE_PREFIX: 'test',
  SQS_QUEUE_URL_PREFIX: 'https://sqs.us-east-1.amazonaws.com/123',
  ECS_CLUSTER_ARN: 'arn:aws:ecs:us-east-1:123:cluster/main',
  ECS_SUBNETS: 'subnet-aaa, subnet-bbb',
  ECS_SECURITY_GROUPS: 'sg-aaa',
  GITHUB_TOKEN: 'ghp_test',
  GITHUB_ORG: 'test-org',
  ORCHESTRATION_REPO: 'test-repo',
  LOG_LEVEL: 'info',
};

const client = new ECSClient({ region: 'us-east-1' });

describe('launchECSTask', () => {
  it('calls RunTask with FARGATE launch type and correct config', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/abc';
    ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

    const result = await launchECSTask({
      taskDefinition: 'worker:1',
      command: ['claude', '--help'],
      environment: { PROJECT_ID: 'proj-1' },
      config,
      ecsClient: client,
    });

    expect(result).toBe(taskArn);

    const calls = ecsMock.commandCalls(RunTaskCommand);
    expect(calls).toHaveLength(1);
    const input = calls[0]!.args[0].input;
    expect(input.launchType).toBe('FARGATE');
    expect(input.cluster).toBe(config.ECS_CLUSTER_ARN);
    expect(input.taskDefinition).toBe('worker:1');
    expect(input.networkConfiguration?.awsvpcConfiguration?.subnets).toEqual([
      'subnet-aaa',
      'subnet-bbb',
    ]);
    expect(input.networkConfiguration?.awsvpcConfiguration?.securityGroups).toEqual(['sg-aaa']);
    expect(input.networkConfiguration?.awsvpcConfiguration?.assignPublicIp).toBe('DISABLED');
  });

  it('passes command and environment overrides to the worker container', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/xyz';
    ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

    await launchECSTask({
      taskDefinition: 'worker:2',
      command: ['claude', '--task', 'write'],
      environment: { PROJECT_ID: 'proj-2', NODE_ID: 'node-5' },
      config,
      ecsClient: client,
    });

    const calls = ecsMock.commandCalls(RunTaskCommand);
    const overrides = calls[0]!.args[0].input.overrides?.containerOverrides?.[0];
    expect(overrides?.name).toBe('worker');
    expect(overrides?.command).toEqual(['claude', '--task', 'write']);
    expect(overrides?.environment).toContainEqual({ name: 'PROJECT_ID', value: 'proj-2' });
    expect(overrides?.environment).toContainEqual({ name: 'NODE_ID', value: 'node-5' });
  });

  it('derives container name from task definition ARN', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/derived';
    ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

    await launchECSTask({
      taskDefinition: 'arn:aws:ecs:us-east-1:123:task-definition/auto-graph-outliner:1',
      command: ['claude'],
      environment: {},
      config,
      ecsClient: client,
    });

    const calls = ecsMock.commandCalls(RunTaskCommand);
    const overrides = calls[0]!.args[0].input.overrides?.containerOverrides?.[0];
    expect(overrides?.name).toBe('outliner');
  });

  it('uses explicit containerName when provided', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/explicit';
    ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

    await launchECSTask({
      taskDefinition: 'arn:aws:ecs:us-east-1:123:task-definition/auto-graph-outliner:1',
      command: ['claude'],
      environment: {},
      config,
      ecsClient: client,
      containerName: 'my-custom-container',
    });

    const calls = ecsMock.commandCalls(RunTaskCommand);
    const overrides = calls[0]!.args[0].input.overrides?.containerOverrides?.[0];
    expect(overrides?.name).toBe('my-custom-container');
  });

  it('throws when RunTask returns no task ARN', async () => {
    ecsMock.on(RunTaskCommand).resolves({
      tasks: [],
      failures: [{ arn: 'arn:xxx', reason: 'capacity' }],
    });

    await expect(
      launchECSTask({
        taskDefinition: 'worker:1',
        command: [],
        environment: {},
        config,
        ecsClient: client,
      }),
    ).rejects.toThrow('ECS RunTask did not return a task ARN');
  });

  it('starts a Step Functions execution when stateMachineArn, runId, and projectId are provided', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/sfn-test';
    ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });
    sfnMock.on(StartExecutionCommand).resolves({ executionArn: 'arn:aws:states:us-east-1:123:execution/sm/run-1' });

    const sfnClient = new SFNClient({ region: 'us-east-1' });
    const result = await launchECSTask({
      taskDefinition: 'worker:1',
      command: ['claude'],
      environment: {},
      config,
      ecsClient: client,
      stateMachineArn: 'arn:aws:states:us-east-1:123:stateMachine/test-ecs-poller',
      runId: 'run-abc',
      projectId: 'proj-xyz',
      sfnClient,
    });

    expect(result).toBe(taskArn);

    const sfnCalls = sfnMock.commandCalls(StartExecutionCommand);
    expect(sfnCalls).toHaveLength(1);
    const sfnInput = sfnCalls[0]!.args[0].input;
    expect(sfnInput.stateMachineArn).toBe('arn:aws:states:us-east-1:123:stateMachine/test-ecs-poller');
    expect(sfnInput.name).toBe('run-abc');
    expect(JSON.parse(sfnInput.input!)).toEqual({
      runId: 'run-abc',
      taskArn,
      projectId: 'proj-xyz',
    });
  });

  it('does not start Step Functions when stateMachineArn is not provided', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/no-sfn';
    ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

    await launchECSTask({
      taskDefinition: 'worker:1',
      command: [],
      environment: {},
      config,
      ecsClient: client,
    });

    expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
  });

  it('does not start Step Functions when runId or projectId is missing', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/partial-sfn';
    ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

    await launchECSTask({
      taskDefinition: 'worker:1',
      command: [],
      environment: {},
      config,
      ecsClient: client,
      stateMachineArn: 'arn:aws:states:us-east-1:123:stateMachine/test-ecs-poller',
      // runId and projectId intentionally omitted
    });

    expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
  });

  describe('ensure-nat-running', () => {
    const natLambdaArn = 'arn:aws:lambda:us-east-1:123:function:asdlc-dev-ensure-nat-running';
    const lambdaClient = new LambdaClient({ region: 'us-east-1' });

    afterEach(() => {
      delete process.env['ENSURE_NAT_LAMBDA_ARN'];
    });

    it('invokes ensure-nat-running Lambda before RunTask when env var is set', async () => {
      process.env['ENSURE_NAT_LAMBDA_ARN'] = natLambdaArn;
      const taskArn = 'arn:aws:ecs:us-east-1:123:task/nat-test';
      lambdaMock.on(InvokeCommand).resolves({ StatusCode: 200 });
      ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

      await launchECSTask({
        taskDefinition: 'worker:1',
        command: [],
        environment: {},
        config,
        ecsClient: client,
        lambdaClient,
      });

      const lambdaCalls = lambdaMock.commandCalls(InvokeCommand);
      expect(lambdaCalls).toHaveLength(1);
      expect(lambdaCalls[0]!.args[0].input.FunctionName).toBe(natLambdaArn);
      // Verify ECS RunTask was also called (after NAT ensure)
      expect(ecsMock.commandCalls(RunTaskCommand)).toHaveLength(1);
    });

    it('does not invoke ensure-nat-running when env var is not set', async () => {
      const taskArn = 'arn:aws:ecs:us-east-1:123:task/no-nat';
      ecsMock.on(RunTaskCommand).resolves({ tasks: [{ taskArn }], failures: [] });

      await launchECSTask({
        taskDefinition: 'worker:1',
        command: [],
        environment: {},
        config,
        ecsClient: client,
        lambdaClient,
      });

      expect(lambdaMock.commandCalls(InvokeCommand)).toHaveLength(0);
    });

    it('throws when ensure-nat-running Lambda returns FunctionError', async () => {
      process.env['ENSURE_NAT_LAMBDA_ARN'] = natLambdaArn;
      lambdaMock.on(InvokeCommand).resolves({
        StatusCode: 200,
        FunctionError: 'Unhandled',
        Payload: Buffer.from('{"errorMessage":"timeout"}') as never,
      });

      await expect(
        launchECSTask({
          taskDefinition: 'worker:1',
          command: [],
          environment: {},
          config,
          ecsClient: client,
          lambdaClient,
        }),
      ).rejects.toThrow('ensure-nat-running Lambda failed');

      // ECS RunTask should NOT have been called
      expect(ecsMock.commandCalls(RunTaskCommand)).toHaveLength(0);
    });
  });
});

describe('getECSTaskStatus', () => {
  it('returns status for a running task', async () => {
    ecsMock.on(DescribeTasksCommand).resolves({
      tasks: [{ lastStatus: 'RUNNING' }],
    });

    const result = await getECSTaskStatus(
      'arn:aws:ecs:us-east-1:123:task/abc',
      config.ECS_CLUSTER_ARN,
      config,
      client,
    );

    expect(result).toEqual({ status: 'RUNNING' });
  });

  it('returns status and exit code for a stopped task', async () => {
    ecsMock.on(DescribeTasksCommand).resolves({
      tasks: [
        {
          lastStatus: 'STOPPED',
          containers: [{ exitCode: 0 }],
        },
      ],
    });

    const result = await getECSTaskStatus(
      'arn:aws:ecs:us-east-1:123:task/stopped',
      config.ECS_CLUSTER_ARN,
      config,
      client,
    );

    expect(result).toEqual({ status: 'STOPPED', exitCode: 0 });
  });

  it('returns exit code 1 for a failed stopped task', async () => {
    ecsMock.on(DescribeTasksCommand).resolves({
      tasks: [
        {
          lastStatus: 'STOPPED',
          containers: [{ exitCode: 1 }],
        },
      ],
    });

    const result = await getECSTaskStatus(
      'arn:aws:ecs:us-east-1:123:task/failed',
      config.ECS_CLUSTER_ARN,
      config,
      client,
    );

    expect(result).toEqual({ status: 'STOPPED', exitCode: 1 });
  });

  it('returns STOPPED with exitCode 0 when task is not found (expired metadata)', async () => {
    ecsMock.on(DescribeTasksCommand).resolves({ tasks: [] });

    const result = await getECSTaskStatus(
      'arn:aws:ecs:us-east-1:123:task/missing', config.ECS_CLUSTER_ARN, config, client,
    );
    expect(result).toEqual({ status: 'STOPPED', exitCode: 0 });
  });

  it('passes cluster ARN and task ARN to DescribeTasks', async () => {
    const taskArn = 'arn:aws:ecs:us-east-1:123:task/check';
    ecsMock.on(DescribeTasksCommand).resolves({
      tasks: [{ lastStatus: 'PENDING' }],
    });

    await getECSTaskStatus(taskArn, config.ECS_CLUSTER_ARN, config, client);

    const calls = ecsMock.commandCalls(DescribeTasksCommand);
    expect(calls[0]!.args[0].input.cluster).toBe(config.ECS_CLUSTER_ARN);
    expect(calls[0]!.args[0].input.tasks).toEqual([taskArn]);
  });
});
