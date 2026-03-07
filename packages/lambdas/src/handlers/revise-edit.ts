import { ulid } from 'ulid';
import {
  createDynamoClient,
  AgentRunService,
  TaskOutputService,
  RepoLockService,
  createGitHubClient,
  buildEditReviserPrompt,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

const MAX_REVISION_ROUNDS = 3;

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'REVISE_EDIT') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { repoOwner, repoName, issueNumber, prNumber, branchName, reviewComments, revisionRound } = workItem;

  const reviserTaskDefArn = process.env['REVISER_TASK_DEF_ARN'];
  if (!reviserTaskDefArn) {
    throw new Error('REVISER_TASK_DEF_ARN environment variable is not set');
  }

  if (revisionRound > MAX_REVISION_ROUNDS) {
    const github = createGitHubClient(config.GITHUB_TOKEN, logger);
    const repo = { owner: repoOwner, repo: repoName };

    await github.addPRComment(
      repo,
      prNumber,
      `⚠️ Edit for issue #${issueNumber} has exceeded the maximum revision rounds (${MAX_REVISION_ROUNDS}). Manual intervention required.`,
    );

    logger.warn('Edit exceeded max revision rounds', {
      repoOwner,
      repoName,
      issueNumber,
      prNumber,
      revisionRound,
    });
    return;
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const repoLockService = new RepoLockService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: repoOwner, repo: repoName };

  const issue = await github.getIssue(repo, issueNumber);

  const systemPrompt = buildEditReviserPrompt({
    issueTitle: issue.title,
    issueBody: issue.body ?? '',
    reviewComments,
    revisionRound,
    branchName,
  });

  // Acquire repo lock
  const lockHolder = `edit-reviser-${issueNumber}`;
  const acquired = await repoLockService.acquire(repoName, lockHolder);
  if (!acquired) {
    logger.info('Repo lock not acquired, re-enqueuing REVISE_EDIT', {
      repoOwner,
      repoName,
      issueNumber,
    });
    await enqueue(
      config.SQS_QUEUE_URL_PREFIX,
      { type: 'REVISE_EDIT', repoOwner, repoName, issueNumber, prNumber, branchName, reviewComments, revisionRound },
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
    taskDefinition: reviserTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    containerName: 'reviser',
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: repoName,
      BRANCH_NAME: branchName,
      PR_NUMBER: String(prNumber),
      ISSUE_NUMBER: String(issueNumber),
      WORKER_TYPE: 'edit-reviser',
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
    workerType: 'edit-reviser',
    nodeId: `issue-${issueNumber}`,
    status: 'RUNNING',
    startedAt: now,
  });

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Edit reviser ECS task launched', {
    repoOwner,
    repoName,
    issueNumber,
    prNumber,
    branchName,
    revisionRound,
    runId,
    taskArn,
  });
});
