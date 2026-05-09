import { ulid } from 'ulid';
import {
  createDynamoClient,
  ProjectService,
  AgentRunService,
  TaskOutputService,
  buildPlannerPrompt,
  enqueue,
} from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'PLAN_CHAPTERS') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { projectId } = workItem;

  const plannerTaskDefArn = process.env['PLANNER_TASK_DEF_ARN'];
  if (!plannerTaskDefArn) {
    throw new Error('PLANNER_TASK_DEF_ARN environment variable is not set');
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const systemPrompt = buildPlannerPrompt({
    chapterCount: project.config.chapterCount,
    projectType: project.config.projectType,
  });

  const runId = ulid();
  const now = new Date().toISOString();

  await taskOutputService.save({
    runId,
    outputType: 'system-prompt',
    projectId,
    content: systemPrompt,
    contentLength: systemPrompt.length,
    createdAt: now,
  });

  const taskArn = await launchECSTask({
    taskDefinition: plannerTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: project.repoName,
      RUN_ID: runId,
      AWS_REGION: config.AWS_REGION,
      DYNAMODB_TABLE_PREFIX: config.DYNAMODB_TABLE_PREFIX,
    },
    config,
    stateMachineArn: process.env['STATE_MACHINE_ARN'],
    runId,
    projectId,
  });

  await agentRunService.create({
    runId,
    projectId,
    taskArn,
    workerType: 'planner',
    status: 'RUNNING',
    startedAt: now,
  });

  await projectService.updateStatus(projectId, 'PLANNING');

  await enqueue(config.SQS_QUEUE_URL, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Plan chapters launched', { projectId, runId, taskArn });
}

export const handler = withSQSHandler(handle);
