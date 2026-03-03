import { ulid } from 'ulid';
import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  RepoLockService,
  createGitHubClient,
  buildWriterPrompt,
  enqueue,
} from '@auto-graph/core';
import type { ContinuityState } from '@auto-graph/core';
import { withSQSHandler, launchECSTask } from '../shared/index.js';

const EMPTY_CONTINUITY_STATE: ContinuityState = {
  characters: [],
  timeline: [],
  plotThreads: [],
  worldState: {},
};

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'TRIGGER_CHAPTER') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
  }

  const { projectId, nodeId, chapterNumber } = workItem;

  const writerTaskDefArn = process.env['WRITER_TASK_DEF_ARN'];
  if (!writerTaskDefArn) {
    throw new Error('WRITER_TASK_DEF_ARN environment variable is not set');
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

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

  const [masterOutlineFile, characterBibleFile, worldBibleFile] = await Promise.all([
    github.getFileContent(repo, 'outline/master-outline.md', 'main'),
    github.getFileContent(repo, 'outline/character-bible.md', 'main'),
    github.getFileContent(repo, 'outline/world-bible.md', 'main'),
  ]);

  const chapterOutline = Buffer.from(masterOutlineFile.content, 'base64').toString('utf-8');
  const characterBible = Buffer.from(characterBibleFile.content, 'base64').toString('utf-8');
  const worldBible = Buffer.from(worldBibleFile.content, 'base64').toString('utf-8');

  // Load continuity state from previous chapter node
  let continuityState: ContinuityState = EMPTY_CONTINUITY_STATE;
  if (chapterNumber > 1) {
    const prevNode = taskGraph.nodes.find((n) => n.chapterNumber === chapterNumber - 1);
    if (prevNode?.continuityState) {
      try {
        continuityState = JSON.parse(prevNode.continuityState) as ContinuityState;
      } catch {
        logger.warn('Failed to parse previous chapter continuity state, using empty state', {
          prevNodeId: prevNode.nodeId,
        });
      }
    }
  }

  // Fetch previous chapter content as summary if it exists
  let previousChapterSummary = '';
  if (chapterNumber > 1) {
    const paddedPrev = String(chapterNumber - 1).padStart(2, '0');
    try {
      const prevChapterFile = await github.getFileContent(
        repo,
        `manuscript/chapter-${paddedPrev}.md`,
        'main',
      );
      previousChapterSummary = Buffer.from(prevChapterFile.content, 'base64').toString('utf-8');
    } catch {
      logger.info('Previous chapter content not found, using empty summary', {
        prevChapterNumber: chapterNumber - 1,
      });
    }
  }

  const wordCountTarget = Math.floor(
    project.config.targetWordCount / project.config.chapterCount,
  );

  const systemPrompt = buildWriterPrompt({
    chapterNumber,
    chapterOutline,
    previousChapterSummary,
    continuityState,
    characterBible,
    worldBible,
    style: project.config.style,
    wordCountTarget,
  });

  // Acquire repo lock — only one writer may push at a time
  const lockHolder = `writer-${nodeId}`;
  const acquired = await repoLockService.acquire(project.repoName, lockHolder);
  if (!acquired) {
    logger.info('Repo lock not acquired, re-enqueuing TRIGGER_CHAPTER', {
      projectId,
      nodeId,
      repoName: project.repoName,
    });
    await enqueue(
      config.SQS_QUEUE_URL_PREFIX,
      { type: 'TRIGGER_CHAPTER', projectId, nodeId, chapterNumber },
      { delaySeconds: 60 },
    );
    return;
  }

  const systemPromptBase64 = Buffer.from(systemPrompt).toString('base64');
  const paddedChapter = String(chapterNumber).padStart(2, '0');

  const runId = ulid();
  const taskArn = await launchECSTask({
    taskDefinition: writerTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: project.repoName,
      CHAPTER_NUMBER: String(chapterNumber),
      BRANCH_NAME: `chapter-${paddedChapter}`,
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
    workerType: 'writer',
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

  await taskGraphService.updateNodeStatus(projectId, taskGraph.version, nodeId, 'WRITING', runId);

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Writer ECS task launched', {
    projectId,
    nodeId,
    chapterNumber,
    runId,
    taskArn,
  });
});
