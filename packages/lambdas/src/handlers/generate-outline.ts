import { randomUUID } from 'node:crypto';
import {
  createDynamoClient,
  ProjectService,
  AgentRunService,
  TaskOutputService,
  buildOutlinerPrompt,
  enqueue,
} from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'GENERATE_OUTLINE') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { projectId } = workItem;

  const outlinerTaskDefArn = process.env['OUTLINER_TASK_DEF_ARN'];
  if (!outlinerTaskDefArn) {
    throw new Error('OUTLINER_TASK_DEF_ARN environment variable is not set');
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const systemPrompt = buildOutlinerPrompt({
    title: project.config.title,
    premise: project.config.premise,
    genre: project.config.genre,
    projectType: project.config.projectType,
    targetWordCount: project.config.targetWordCount,
    chapterCount: project.config.chapterCount,
    style: project.config.style,
    series: project.config.series,
  });

  const runId = randomUUID();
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
    taskDefinition: outlinerTaskDefArn,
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
    workerType: 'outliner',
    status: 'RUNNING',
    startedAt: now,
  });

  await projectService.updateStatus(projectId, 'OUTLINING');

  await enqueue(config.SQS_QUEUE_URL, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Generate outline launched', { projectId, runId, taskArn });
}

export const handler = withSQSHandler(handle);
