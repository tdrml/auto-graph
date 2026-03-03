import { randomUUID } from 'node:crypto';
import {
  createDynamoClient,
  ProjectService,
  AgentRunService,
  TaskOutputService,
  buildOutlinerPrompt,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'GENERATE_OUTLINE') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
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
  });

  const systemPromptBase64 = Buffer.from(systemPrompt).toString('base64');

  const runId = randomUUID();
  const taskArn = await launchECSTask({
    taskDefinition: outlinerTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: project.repoName,
      GITHUB_TOKEN: config.GITHUB_TOKEN,
      ANTHROPIC_API_KEY: config.ANTHROPIC_API_KEY,
      SYSTEM_PROMPT: systemPromptBase64,
    },
    config,
    stateMachineArn: process.env['STATE_MACHINE_ARN'],
    runId,
    projectId,
  });
  const now = new Date().toISOString();

  await agentRunService.create({
    runId,
    projectId,
    taskArn,
    workerType: 'outliner',
    status: 'RUNNING',
    startedAt: now,
  });

  await taskOutputService.save({
    runId,
    outputType: 'system-prompt',
    projectId,
    content: systemPrompt,
    contentLength: systemPrompt.length,
    createdAt: now,
  });

  await projectService.updateStatus(projectId, 'OUTLINING');

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Generate outline launched', { projectId, runId, taskArn });
});
