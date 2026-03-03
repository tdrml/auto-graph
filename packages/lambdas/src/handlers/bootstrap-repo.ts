import { createDynamoClient, ProjectService, createGitHubClient, enqueue } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 6);
}

function isNameCollisionError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'status' in err &&
    (err as { status: unknown }).status === 422
  );
}

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'BOOTSTRAP_REPO') {
    logger.warn('Unexpected work item type', { type: workItem.type });
    return;
  }

  const { projectId } = workItem;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const org = config.GITHUB_ORG;
  const description = `Auto-generated repository for: ${project.config.title}`;

  let createdRepo;
  try {
    createdRepo = await github.createRepo(org, project.repoName, description);
  } catch (err) {
    if (!isNameCollisionError(err)) {
      throw err;
    }
    const repoNameWithSuffix = `${project.repoName}-${randomSuffix()}`;
    logger.warn('Repo name collision, retrying with suffix', {
      projectId,
      originalName: project.repoName,
      newName: repoNameWithSuffix,
    });
    createdRepo = await github.createRepo(org, repoNameWithSuffix, description);
  }

  const repoUrl = createdRepo.html_url;
  const repoName = createdRepo.name;

  await github.createScaffold({ owner: org, repo: repoName }, project.config);

  logger.info('Repo scaffolded', { projectId, repoUrl });

  await projectService.updateRepo(projectId, repoUrl, 'OUTLINING');

  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'GENERATE_OUTLINE',
    projectId,
  });

  logger.info('Bootstrap repo complete', { projectId, repoUrl });
});
