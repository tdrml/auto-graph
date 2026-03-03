import { ulid } from 'ulid';
import {
  createDynamoClient,
  ProjectService,
  AgentRunService,
  TaskOutputService,
  createGitHubClient,
  buildPlannerPrompt,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'PLAN_CHAPTERS') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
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

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

  const [masterOutlineFile, characterBibleFile, worldBibleFile] = await Promise.all([
    github.getFileContent(repo, 'outline/master-outline.md', 'main'),
    github.getFileContent(repo, 'outline/character-bible.md', 'main'),
    github.getFileContent(repo, 'outline/world-bible.md', 'main'),
  ]);

  const masterOutline = Buffer.from(masterOutlineFile.content, 'base64').toString('utf-8');
  const characterBible = Buffer.from(characterBibleFile.content, 'base64').toString('utf-8');
  const worldBible = Buffer.from(worldBibleFile.content, 'base64').toString('utf-8');

  const systemPrompt = buildPlannerPrompt({
    masterOutline,
    characterBible,
    worldBible,
    chapterCount: project.config.chapterCount,
  });

  const systemPromptBase64 = Buffer.from(systemPrompt).toString('base64');

  const runId = ulid();
  const taskArn = await launchECSTask({
    taskDefinition: plannerTaskDefArn,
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
    workerType: 'planner',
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

  await projectService.updateStatus(projectId, 'PLANNING');

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Plan chapters launched', { projectId, runId, taskArn });
});
