import {
  createDynamoClient,
  RepoLockService,
  createGitHubClient,
} from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';

export const handler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'MERGE_EDIT') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { repoOwner, repoName, issueNumber, prNumber } = workItem;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const repoLockService = new RepoLockService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: repoOwner, repo: repoName };

  // Merge the PR with squash merge
  await github.mergePR(repo, prNumber, 'squash');

  // Close the issue
  await github.closeIssue(repo, issueNumber);

  // Release any repo lock
  await repoLockService.release(repoName);

  logger.info('Edit PR merged and issue closed', {
    repoOwner,
    repoName,
    issueNumber,
    prNumber,
  });
});
