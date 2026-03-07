import { ulid } from 'ulid';
import {
  createDynamoClient,
  AgentRunService,
  TaskOutputService,
  RepoLockService,
  createGitHubClient,
  buildIssueEditorPrompt,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'EDIT_ISSUE') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { repoOwner, repoName, issueNumber } = workItem;

  const issueEditorTaskDefArn = process.env['ISSUE_EDITOR_TASK_DEF_ARN'];
  if (!issueEditorTaskDefArn) {
    throw new Error('ISSUE_EDITOR_TASK_DEF_ARN environment variable is not set');
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const repoLockService = new RepoLockService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: repoOwner, repo: repoName };

  const issue = await github.getIssue(repo, issueNumber);

  const branchName = `edit/issue-${issueNumber}`;

  const systemPrompt = buildIssueEditorPrompt({
    issueTitle: issue.title,
    issueBody: issue.body ?? '',
    issueNumber,
    repoOwner,
    repoName,
    branchName,
  });

  // Acquire repo lock — only one editor may push at a time
  const lockHolder = `issue-editor-${issueNumber}`;
  const acquired = await repoLockService.acquire(repoName, lockHolder);
  if (!acquired) {
    logger.info('Repo lock not acquired, re-enqueuing EDIT_ISSUE', {
      repoOwner,
      repoName,
      issueNumber,
    });
    await enqueue(
      config.SQS_QUEUE_URL_PREFIX,
      { type: 'EDIT_ISSUE', repoOwner, repoName, issueNumber },
      { delaySeconds: 60 },
    );
    return;
  }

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
    taskDefinition: issueEditorTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: repoName,
      ISSUE_NUMBER: String(issueNumber),
      BRANCH_NAME: branchName,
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
    workerType: 'issue-editor',
    nodeId: `issue-${issueNumber}`,
    status: 'RUNNING',
    startedAt: now,
  });

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Issue editor ECS task launched', {
    repoOwner,
    repoName,
    issueNumber,
    branchName,
    runId,
    taskArn,
  });
});
