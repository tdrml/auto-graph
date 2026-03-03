import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  createGitHubClient,
  enqueue,
} from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'CREATE_ISSUES') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
  }

  const { projectId } = workItem;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const taskGraph = await taskGraphService.getLatest(projectId);
  if (!taskGraph) {
    throw new Error(`Task graph not found for project: ${projectId}`);
  }

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

  const wordCountPerChapter = Math.floor(
    project.config.targetWordCount / project.config.chapterCount,
  );

  // Create GitHub issues sequentially to respect rate limits
  const issueNumbers: { nodeId: string; issueNumber: number }[] = [];

  for (const node of taskGraph.nodes) {
    const title = `Chapter ${node.chapterNumber}: ${node.title}`;
    const labels = ['chapter', `project:${projectId}`, 'status:pending'];

    const depLines = node.dependencies.map((depId) => {
      const depNode = taskGraph.nodes.find((n) => n.nodeId === depId);
      return depNode
        ? `- Chapter ${depNode.chapterNumber}: ${depNode.title}`
        : `- ${depId}`;
    });

    const body = [
      '## Synopsis',
      '',
      node.title,
      '',
      '## Dependencies',
      '',
      depLines.length > 0 ? depLines.join('\n') : '_None_',
      '',
      '## Word Count Target',
      '',
      `${wordCountPerChapter} words`,
    ].join('\n');

    const issue = await github.createIssue(repo, title, body, labels);
    issueNumbers.push({ nodeId: node.nodeId, issueNumber: issue.number });

    logger.info('Created GitHub issue', {
      nodeId: node.nodeId,
      chapterNumber: node.chapterNumber,
      issueNumber: issue.number,
    });
  }

  // Update task graph nodes with issue numbers
  await taskGraphService.updateNodesWithIssueNumbers(projectId, taskGraph.version, issueNumbers);

  // Identify ready chapters and enqueue first batch
  const readyNodes = await taskGraphService.getReadyNodes(projectId);
  const concurrencyLimit = project.config.concurrencyLimit ?? 3;
  const firstBatch = readyNodes.slice(0, concurrencyLimit);

  for (const node of firstBatch) {
    await enqueue(config.SQS_QUEUE_URL_PREFIX, {
      type: 'TRIGGER_CHAPTER',
      projectId,
      nodeId: node.nodeId,
      chapterNumber: node.chapterNumber,
    });

    logger.info('Enqueued TRIGGER_CHAPTER', {
      nodeId: node.nodeId,
      chapterNumber: node.chapterNumber,
    });
  }

  await projectService.updateStatus(projectId, 'WRITING');

  logger.info('Create issues complete', {
    projectId,
    issueCount: issueNumbers.length,
    batchSize: firstBatch.length,
  });
});
