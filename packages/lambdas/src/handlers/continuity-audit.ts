import { ulid } from 'ulid';
import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  buildAuditorPrompt,
  enqueue,
} from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'CONTINUITY_AUDIT') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { projectId } = workItem;

  const auditorTaskDefArn = process.env['AUDITOR_TASK_DEF_ARN'];
  if (!auditorTaskDefArn) {
    throw new Error('AUDITOR_TASK_DEF_ARN environment variable is not set');
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const taskGraph = await taskGraphService.getLatest(projectId);
  if (!taskGraph) {
    throw new Error(`Task graph not found for project: ${projectId}`);
  }

  const chapterCount = taskGraph.nodes.length;

  const systemPrompt = buildAuditorPrompt({
    chapterCount,
    repoName: project.repoName,
    projectType: project.config.projectType,
    seriesBookNumber: project.config.series?.bookNumber,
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
    taskDefinition: auditorTaskDefArn,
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
    workerType: 'auditor',
    status: 'RUNNING',
    startedAt: now,
  });

  await enqueue(config.SQS_QUEUE_URL, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Auditor ECS task launched', {
    projectId,
    chapterCount,
    runId,
    taskArn,
  });
}

export const handler = withSQSHandler(handle);
