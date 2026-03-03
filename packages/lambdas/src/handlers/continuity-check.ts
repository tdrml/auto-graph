import { ulid } from 'ulid';
import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  createGitHubClient,
  buildContinuityCheckerPrompt,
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

  if (workItem.type !== 'CONTINUITY_CHECK') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
  }

  const { projectId, nodeId } = workItem;

  const continuityCheckerTaskDefArn = process.env['CONTINUITY_CHECKER_TASK_DEF_ARN'];
  if (!continuityCheckerTaskDefArn) {
    throw new Error('CONTINUITY_CHECKER_TASK_DEF_ARN environment variable is not set');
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

  const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
  if (!node) {
    throw new Error(`Node not found: ${nodeId}`);
  }

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

  const paddedChapter = String(node.chapterNumber).padStart(2, '0');

  const [chapterFile, characterBibleFile] = await Promise.all([
    github.getFileContent(repo, `manuscript/chapter-${paddedChapter}.md`, 'main'),
    github.getFileContent(repo, 'outline/character-bible.md', 'main'),
  ]);

  const chapterContent = Buffer.from(chapterFile.content, 'base64').toString('utf-8');
  const characterBible = Buffer.from(characterBibleFile.content, 'base64').toString('utf-8');

  // Build accumulated continuity state from all previously merged chapters in order
  const mergedPrevNodes = taskGraph.nodes
    .filter((n) => n.status === 'MERGED' && n.chapterNumber < node.chapterNumber)
    .sort((a, b) => a.chapterNumber - b.chapterNumber);

  let existingContinuityState: ContinuityState = EMPTY_CONTINUITY_STATE;
  for (const prevNode of mergedPrevNodes) {
    if (prevNode.continuityState) {
      try {
        existingContinuityState = JSON.parse(prevNode.continuityState) as ContinuityState;
      } catch {
        logger.warn('Failed to parse continuity state for node, skipping', {
          prevNodeId: prevNode.nodeId,
          chapterNumber: prevNode.chapterNumber,
        });
      }
    }
  }

  const systemPrompt = buildContinuityCheckerPrompt({
    chapterContent,
    chapterNumber: node.chapterNumber,
    existingContinuityState,
    characterBible,
  });

  const systemPromptBase64 = Buffer.from(systemPrompt).toString('base64');

  const runId = ulid();
  const taskArn = await launchECSTask({
    taskDefinition: continuityCheckerTaskDefArn,
    command: ['claude', '-p', '$SYSTEM_PROMPT'],
    environment: {
      PROJECT_ID: projectId,
      REPO_NAME: project.repoName,
      CHAPTER_NUMBER: String(node.chapterNumber),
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
    workerType: 'continuity-checker',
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

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Continuity-checker ECS task launched', {
    projectId,
    nodeId,
    chapterNumber: node.chapterNumber,
    runId,
    taskArn,
  });
});
