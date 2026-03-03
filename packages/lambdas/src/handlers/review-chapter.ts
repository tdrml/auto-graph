import { ulid } from 'ulid';
import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  AgentRunService,
  TaskOutputService,
  createGitHubClient,
  buildEditorPrompt,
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

  if (workItem.type !== 'REVIEW_CHAPTER') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
  }

  const { projectId, nodeId, prNumber } = workItem;

  const editorTaskDefArn = process.env['EDITOR_TASK_DEF_ARN'];
  if (!editorTaskDefArn) {
    throw new Error('EDITOR_TASK_DEF_ARN environment variable is not set');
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
  const branchName = `chapter-${paddedChapter}`;

  const [chapterFile, masterOutlineFile] = await Promise.all([
    github.getFileContent(repo, `manuscript/chapter-${paddedChapter}.md`, branchName),
    github.getFileContent(repo, 'outline/master-outline.md', 'main'),
  ]);

  const chapterContent = Buffer.from(chapterFile.content, 'base64').toString('utf-8');
  const chapterOutline = Buffer.from(masterOutlineFile.content, 'base64').toString('utf-8');

  // Load continuity state from previous chapter node
  let continuityState: ContinuityState = EMPTY_CONTINUITY_STATE;
  if (node.chapterNumber > 1) {
    const prevNode = taskGraph.nodes.find((n) => n.chapterNumber === node.chapterNumber - 1);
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

  const wordCountTarget = Math.floor(
    project.config.targetWordCount / project.config.chapterCount,
  );

  const systemPrompt = buildEditorPrompt({
    chapterContent,
    chapterOutline,
    style: project.config.style,
    wordCountTarget,
    continuityState,
    prNumber,
  });

  const systemPromptBase64 = Buffer.from(systemPrompt).toString('base64');

  const runId = ulid();
  const taskArn = await launchECSTask({
    taskDefinition: editorTaskDefArn,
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
    workerType: 'editor',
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

  await taskGraphService.updateNodeStatus(projectId, taskGraph.version, nodeId, 'REVIEWING', runId);

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId,
    runId,
  });

  logger.info('Editor ECS task launched', {
    projectId,
    nodeId,
    chapterNumber: node.chapterNumber,
    prNumber,
    runId,
    taskArn,
  });
});
