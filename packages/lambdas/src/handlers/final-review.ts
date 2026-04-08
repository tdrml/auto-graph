import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  createGitHubClient,
  validateWordCount,
  buildBookWorkflow,
} from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'FINAL_REVIEW') {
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

  // Sum word counts from all merged chapters on main branch
  let totalWordCount = 0;
  for (const node of taskGraph.nodes) {
    if (node.wordCount !== undefined) {
      totalWordCount += node.wordCount;
      continue;
    }

    // Fallback: read the chapter file from main and count words
    const paddedChapter = String(node.chapterNumber).padStart(2, '0');
    try {
      const file = await github.getFileContent(
        repo,
        `manuscript/chapter-${paddedChapter}.md`,
        'main',
      );
      const text = Buffer.from(file.content, 'base64').toString('utf-8');
      const { wordCount } = validateWordCount(text, { min: 0, max: Infinity });
      totalWordCount += wordCount;
    } catch {
      logger.info('Could not read chapter file, skipping word count', {
        chapterNumber: node.chapterNumber,
      });
    }
  }

  const chapterCount = taskGraph.nodes.length;

  await projectService.setComplete(projectId, totalWordCount, chapterCount);

  // Enable the build-book workflow push trigger now that the book is complete
  const workflowContent = buildBookWorkflow(project.repoName, true);
  await github.createOrUpdateFile(
    repo,
    '.github/workflows/build-book.yml',
    workflowContent,
    'ci: enable build-book workflow push trigger',
  );

  logger.info('Final review complete, project marked COMPLETE', {
    projectId,
    totalWordCount,
    chapterCount,
  });
}

export const handler = withSQSHandler(handle);
