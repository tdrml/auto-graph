import { ECSClient, RunTaskCommand, DescribeTasksCommand } from '@aws-sdk/client-ecs';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import type { EnvironmentConfig } from '@auto-graph/core';

export interface LaunchECSTaskParams {
  taskDefinition: string;
  command: string[];
  environment: Record<string, string>;
  config: EnvironmentConfig;
  ecsClient?: ECSClient;
  /** Override the container name for container overrides. Defaults to the task definition family with the `auto-graph-` prefix stripped. */
  containerName?: string | undefined;
  /** If provided along with runId and projectId, starts a Step Functions execution. */
  stateMachineArn?: string | undefined;
  runId?: string | undefined;
  projectId?: string | undefined;
  sfnClient?: SFNClient;
}

export interface ECSTaskStatus {
  status: string;
  exitCode?: number | undefined;
}

export async function launchECSTask(params: LaunchECSTaskParams): Promise<string> {
  const { taskDefinition, command, environment, config } = params;
  const client = params.ecsClient ?? new ECSClient({ region: config.AWS_REGION });

  const subnets = config.ECS_SUBNETS.split(',').map((s) => s.trim());
  const securityGroups = config.ECS_SECURITY_GROUPS.split(',').map((s) => s.trim());

  const envOverrides = Object.entries(environment).map(([name, value]) => ({ name, value }));

  // Derive container name from task definition family.
  // Task definition can be an ARN (arn:…:task-definition/<prefix>-<name>:<rev>) or a family name.
  const familySegment = taskDefinition.includes('/')
    ? taskDefinition.split('/').pop()!.replace(/:\d+$/, '')
    : taskDefinition.replace(/:\d+$/, '');
  const containerName = params.containerName ?? familySegment.replace(/^auto-graph-/, '');

  const result = await client.send(
    new RunTaskCommand({
      cluster: config.ECS_CLUSTER_ARN,
      taskDefinition,
      launchType: 'FARGATE',
      networkConfiguration: {
        awsvpcConfiguration: {
          subnets,
          securityGroups,
          assignPublicIp: 'DISABLED',
        },
      },
      overrides: {
        containerOverrides: [
          {
            name: containerName,
            command,
            environment: envOverrides,
          },
        ],
      },
    }),
  );

  const task = result.tasks?.[0];
  if (task?.taskArn === undefined) {
    const failures = result.failures?.map((f) => `${f.arn}: ${f.reason}`).join(', ') ?? 'unknown';
    throw new Error(`ECS RunTask did not return a task ARN. Failures: ${failures}`);
  }

  const taskArn = task.taskArn;

  if (
    params.stateMachineArn !== undefined &&
    params.runId !== undefined &&
    params.projectId !== undefined
  ) {
    const sfn = params.sfnClient ?? new SFNClient({ region: config.AWS_REGION });
    await sfn.send(
      new StartExecutionCommand({
        stateMachineArn: params.stateMachineArn,
        name: params.runId,
        input: JSON.stringify({
          runId: params.runId,
          taskArn,
          projectId: params.projectId,
        }),
      }),
    );
  }

  return taskArn;
}

export async function getECSTaskStatus(
  taskArn: string,
  clusterArn: string,
  config: EnvironmentConfig,
  ecsClient?: ECSClient,
): Promise<ECSTaskStatus> {
  const client = ecsClient ?? new ECSClient({ region: config.AWS_REGION });

  const result = await client.send(
    new DescribeTasksCommand({
      cluster: clusterArn,
      tasks: [taskArn],
    }),
  );

  const task = result.tasks?.[0];
  if (task === undefined) {
    throw new Error(`Task not found: ${taskArn}`);
  }

  const lastStatus = task.lastStatus ?? 'UNKNOWN';

  if (lastStatus === 'STOPPED') {
    const container = task.containers?.[0];
    return { status: lastStatus, exitCode: container?.exitCode ?? undefined };
  }

  return { status: lastStatus };
}
