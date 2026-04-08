import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  createGitHubClient,
  enqueue,
} from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'CREATE_ISSUES') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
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

  // Idempotency: skip if issues were already created for this task graph
  const alreadyCreated = taskGraph.nodes.every((n) => n.issueNumber !== undefined);
  if (alreadyCreated) {
    logger.info('Issues already created, skipping to trigger phase', { projectId });

    const readyNodes = await taskGraphService.getReadyNodes(projectId);
    const concurrencyLimit = project.config.concurrencyLimit ?? 1;
    const firstBatch = readyNodes.slice(0, concurrencyLimit);

    for (const node of firstBatch) {
      await enqueue(config.SQS_QUEUE_URL, {
        type: 'TRIGGER_CHAPTER',
        projectId,
        nodeId: node.nodeId,
        chapterNumber: node.chapterNumber,
      });
    }

    await projectService.updateStatus(projectId, 'WRITING');
    return;
  }

  // Fetch existing issues from GitHub to handle retries after partial creation.
  // A previous invocation may have created issues but timed out before persisting
  // the issue numbers to DynamoDB, so we match by title to avoid duplicates.
  const projectLabel = `project:${projectId}`;
  const existingIssues = await github.listIssues(repo, [projectLabel]);
  const existingByTitle = new Map(
    existingIssues.map((i) => [i.title, i.number]),
  );

  // Create GitHub issues sequentially to respect rate limits
  const issueNumbers: { nodeId: string; issueNumber: number }[] = [];

  for (const node of taskGraph.nodes) {
    // Skip nodes that already have an issue number (partial retry)
    if (node.issueNumber !== undefined) {
      issueNumbers.push({ nodeId: node.nodeId, issueNumber: node.issueNumber });
      continue;
    }

    const title = `Chapter ${node.chapterNumber}: ${node.title}`;

    // Reuse existing GitHub issue if one was already created in a previous attempt
    const existingNumber = existingByTitle.get(title);
    if (existingNumber !== undefined) {
      issueNumbers.push({ nodeId: node.nodeId, issueNumber: existingNumber });
      logger.info('Reusing existing GitHub issue', {
        nodeId: node.nodeId,
        chapterNumber: node.chapterNumber,
        issueNumber: existingNumber,
      });
      continue;
    }

    const labels = ['chapter', projectLabel, 'status:pending'];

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
  const concurrencyLimit = project.config.concurrencyLimit ?? 1;
  const firstBatch = readyNodes.slice(0, concurrencyLimit);

  for (const node of firstBatch) {
    await enqueue(config.SQS_QUEUE_URL, {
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
}

export const handler = withSQSHandler(handle);
