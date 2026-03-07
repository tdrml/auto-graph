import { ulid } from 'ulid';
import {
  createDynamoClient,
  AgentRunService,
  TaskOutputService,
  createGitHubClient,
  buildRefinerPrompt,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'REFINE_ISSUE') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { repoOwner, repoName, issueNumber } = workItem;

  const refinerTaskDefArn = process.env['REFINER_TASK_DEF_ARN'];
  if (!refinerTaskDefArn) {
    throw new Error('REFINER_TASK_DEF_ARN environment variable is not set');
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: repoOwner, repo: repoName };

  const issue = await github.getIssue(repo, issueNumber);

  const systemPrompt = buildRefinerPrompt({
    issueTitle: issue.title,
    issueBody: issue.body ?? '',
    issueNumber,
    repoOwner,
    repoName,
    repoTree: '(explore the cloned repo to discover files)',
  });

  const projectId = `adhoc:${repoOwner}/${repoName}`;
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
    taskDefinition: refinerTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: repoName,
      ISSUE_NUMBER: String(issueNumber),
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
    workerType: 'refiner',
    nodeId: `issue-${issueNumber}`,
    status: 'RUNNING',
    startedAt: now,
  });

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Refiner ECS task launched', {
    repoOwner,
    repoName,
    issueNumber,
    runId,
    taskArn,
  });
});
