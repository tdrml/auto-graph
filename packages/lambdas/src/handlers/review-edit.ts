import { ulid } from 'ulid';
import {
  createDynamoClient,
  AgentRunService,
  TaskOutputService,
  createGitHubClient,
  buildEditReviewerPrompt,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'REVIEW_EDIT') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { repoOwner, repoName, issueNumber, prNumber, branchName } = workItem;

  const editorTaskDefArn = process.env['EDITOR_TASK_DEF_ARN'];
  if (!editorTaskDefArn) {
    throw new Error('EDITOR_TASK_DEF_ARN environment variable is not set');
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: repoOwner, repo: repoName };

  const [issue, prDiff] = await Promise.all([
    github.getIssue(repo, issueNumber),
    github.getPRDiff(repo, prNumber),
  ]);

  const systemPrompt = buildEditReviewerPrompt({
    issueTitle: issue.title,
    issueBody: issue.body ?? '',
    prNumber,
    prDiff,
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
    taskDefinition: editorTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    containerName: 'editor',
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: repoName,
      BRANCH_NAME: branchName,
      PR_NUMBER: String(prNumber),
      ISSUE_NUMBER: String(issueNumber),
      WORKER_TYPE: 'edit-reviewer',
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
    workerType: 'edit-reviewer',
    nodeId: `issue-${issueNumber}`,
    status: 'RUNNING',
    startedAt: now,
  });

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Edit reviewer ECS task launched', {
    repoOwner,
    repoName,
    issueNumber,
    prNumber,
    branchName,
    runId,
    taskArn,
  });
});
