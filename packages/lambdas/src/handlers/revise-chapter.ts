import { ulid } from 'ulid';
import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  RepoLockService,
  createGitHubClient,
  buildReviserPrompt,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'REVISE_CHAPTER') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
  }

  const { projectId, nodeId, prNumber, reviewComments, revisionRound } = workItem;

  const reviserTaskDefArn = process.env['REVISER_TASK_DEF_ARN'];
  if (!reviserTaskDefArn) {
    throw new Error('REVISER_TASK_DEF_ARN environment variable is not set');
  }

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskOutputService = new TaskOutputService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const repoLockService = new RepoLockService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const taskGraph = await taskGraphService.getLatest(projectId);
  if (!taskGraph) {
    throw new Error(`Task graph not found for project: ${projectId}`);
  }

  const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
  if (!node) {
    throw new Error(`Node not found: ${nodeId}`);
  }

  const maxRevisionRounds = project.config.maxRevisionRounds;

  // Check if revisionRound exceeds maxRevisionRounds — escalate if so
  if (revisionRound > maxRevisionRounds) {
    const escalationComment = `⚠️ Chapter ${node.chapterNumber} has exceeded the maximum revision rounds (${maxRevisionRounds}). Manual intervention required.`;

    const github = createGitHubClient(config.GITHUB_TOKEN, logger);
    const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

    await github.addPRComment(repo, prNumber, escalationComment);
    await taskGraphService.updateNodeStatus(projectId, taskGraph.version, nodeId, 'FAILED');
    await projectService.updateStatus(projectId, 'FAILED');

    logger.warn('Chapter exceeded max revision rounds, escalated', {
      projectId,
      nodeId,
      chapterNumber: node.chapterNumber,
      revisionRound,
      maxRevisionRounds,
      prNumber,
    });
    return;
  }

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

  const paddedChapter = String(node.chapterNumber).padStart(2, '0');
  const branchName = `chapter-${paddedChapter}`;

  const [chapterFile, masterOutlineFile] = await Promise.all([
    github.getFileContent(repo, `manuscript/chapter-${paddedChapter}.md`, branchName),
    github.getFileContent(repo, 'outline/master-outline.md', 'main'),
  ]);

  const chapterContent = Buffer.from(chapterFile.content, 'base64').toString('utf-8');
  const chapterOutline = Buffer.from(masterOutlineFile.content, 'base64').toString('utf-8');

  const wordCountTarget = Math.floor(
    project.config.targetWordCount / project.config.chapterCount,
  );

  const systemPrompt = buildReviserPrompt({
    chapterContent,
    reviewComments,
    chapterOutline,
    style: project.config.style,
    wordCountTarget,
    revisionRound,
    chapterNumber: node.chapterNumber,
  });

  // Acquire repo lock — only one reviser may push at a time
  const lockHolder = `reviser-${nodeId}`;
  const acquired = await repoLockService.acquire(project.repoName, lockHolder);
  if (!acquired) {
    logger.info('Repo lock not acquired, re-enqueuing REVISE_CHAPTER', {
      projectId,
      nodeId,
      repoName: project.repoName,
    });
    await enqueue(
      config.SQS_QUEUE_URL_PREFIX,
      { type: 'REVISE_CHAPTER', projectId, nodeId, prNumber, reviewComments, revisionRound },
      { delaySeconds: 60 },
    );
    return;
  }

  const systemPromptBase64 = Buffer.from(systemPrompt).toString('base64');

  const runId = ulid();
  const taskArn = await launchECSTask({
    taskDefinition: reviserTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: project.repoName,
      CHAPTER_NUMBER: String(node.chapterNumber),
      BRANCH_NAME: branchName,
      PR_NUMBER: String(prNumber),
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
    workerType: 'reviser',
    nodeId,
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

  await taskGraphService.updateNodeStatus(
    projectId,
    taskGraph.version,
    nodeId,
    'REVISING',
    runId,
    revisionRound,
  );

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Reviser ECS task launched', {
    projectId,
    nodeId,
    chapterNumber: node.chapterNumber,
    prNumber,
    revisionRound,
    runId,
    taskArn,
  });
});
