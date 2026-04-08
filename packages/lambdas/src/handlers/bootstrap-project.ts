import { load as yamlLoad } from 'js-yaml';
import {
  validateProjectConfig,
  createDynamoClient,
  ProjectService,
  createGitHubClient,
  enqueue,
} from '@auto-graph/core';
import type { WorkItem } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'BOOTSTRAP_PROJECT') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { projectId, issueNumber, issueBody } = workItem;

  // Parse YAML from issueBody
  let yamlData: unknown;
  try {
    yamlData = yamlLoad(issueBody);
  } catch (err) {
    logger.error('Failed to parse issueBody YAML', {
      error: err instanceof Error ? err : new Error(String(err)),
      projectId,
    });
    return;
  }

  // Validate project config
  let projectConfig;
  try {
    projectConfig = validateProjectConfig({
      ...(yamlData as Record<string, unknown>),
      projectId,
    });
  } catch (err) {
    logger.error('Invalid project config', {
      error: err instanceof Error ? err : new Error(String(err)),
      projectId,
    });
    return;
  }

  // Derive repo name from title (kebab-case)
  const repoName = projectConfig.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const now = new Date().toISOString();

  // Create project record in DynamoDB
  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  await projectService.create({
    projectId,
    status: 'BOOTSTRAPPING',
    config: projectConfig,
    repoName,
    repoUrl: '',
    createdAt: now,
    updatedAt: now,
  });

  logger.info('Project record created', { projectId, repoName });

  // Comment on the kickoff issue to acknowledge the project
  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  await github.addPRComment(
    { owner: config.GITHUB_ORG, repo: config.ORCHESTRATION_REPO },
    issueNumber,
    `Project accepted! Your project has been bootstrapped with ID: \`${projectId}\`. We'll begin setting up the repository now.`,
  );

  // Enqueue the next pipeline step
  await enqueue(config.SQS_QUEUE_URL, {
    type: 'BOOTSTRAP_REPO',
    projectId,
    issueNumber,
  });

  // Update status to confirm the write succeeded
  await projectService.updateStatus(projectId, 'BOOTSTRAPPING');

  logger.info('Bootstrap project complete', { projectId, repoName });
}

export const handler = withSQSHandler(handle);
