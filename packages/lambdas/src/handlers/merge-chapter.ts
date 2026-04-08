import {
  createDynamoClient,
  ProjectService,
  TaskGraphService,
  RepoLockService,
  createGitHubClient,
  evaluateMergeReadiness,
  validateWordCount,
  enqueue,
} from '@auto-graph/core';
import type { PRReview, PRComment, WorkItem } from '@auto-graph/core';
import { withSQSHandler } from '../shared/index.js';
import type { HandlerContext } from '../shared/index.js';

const WORD_COUNT_TOLERANCE = 0.2;

function determineEditorialVerdict(
  reviews: PRReview[],
  prComments?: PRComment[],
): 'APPROVED' | 'CHANGES_REQUESTED' | 'PENDING' {
  // Check for formal APPROVED / CHANGES_REQUESTED review states first
  const actionable = reviews
    .filter((r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED')
    .sort((a, b) => {
      const timeA = a.submitted_at ?? '';
      const timeB = b.submitted_at ?? '';
      return timeB.localeCompare(timeA);
    });

  if (actionable.length > 0) {
    return actionable[0]!.state as 'APPROVED' | 'CHANGES_REQUESTED';
  }

  // Fallback: GitHub blocks self-approval, so the editor may submit the
  // verdict as a COMMENTED review with text-based verdict markers.
  const commented = reviews
    .filter((r) => r.state === 'COMMENTED' && r.body)
    .sort((a, b) => {
      const timeA = a.submitted_at ?? '';
      const timeB = b.submitted_at ?? '';
      return timeB.localeCompare(timeA);
    });

  for (const cr of commented) {
    if (cr.body.includes('VERDICT: APPROVE')) return 'APPROVED';
    if (cr.body.includes('VERDICT: REQUEST_CHANGES')) return 'CHANGES_REQUESTED';
  }

  // Third fallback: check PR comments (issue comments) for verdict markers.
  // When GitHub blocks self-approval, the editor may post via `gh pr comment`
  // instead of `gh pr review`, creating an issue comment not visible in reviews.
  if (prComments) {
    for (let i = prComments.length - 1; i >= 0; i--) {
      const body = prComments[i]!.body;
      if (body.includes('VERDICT: APPROVE')) return 'APPROVED';
      if (body.includes('VERDICT: REQUEST_CHANGES')) return 'CHANGES_REQUESTED';
    }
  }

  return 'PENDING';
}

export async function handle(workItem: WorkItem, context: HandlerContext): Promise<void> {
  const { logger, config } = context;

  if (workItem.type !== 'MERGE_CHAPTER') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { projectId, nodeId, prNumber } = workItem;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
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

  const paddedChapter = String(node.chapterNumber).padStart(2, '0');
  const branchName = `chapter-${paddedChapter}`;

  const [chapterFile, reviews, prComments] = await Promise.all([
    github.getFileContent(repo, `manuscript/chapter-${paddedChapter}.md`, branchName),
    github.listPRReviews(repo, prNumber),
    github.listPRComments(repo, prNumber),
  ]);

  const chapterContent = Buffer.from(chapterFile.content, 'base64').toString('utf-8');

  const perChapterTarget = Math.floor(
    project.config.targetWordCount / project.config.chapterCount,
  );
  const wordCountTarget = {
    min: Math.floor(perChapterTarget * (1 - WORD_COUNT_TOLERANCE)),
    max: Math.floor(perChapterTarget * (1 + WORD_COUNT_TOLERANCE)),
  };

  const { wordCount } = validateWordCount(chapterContent, wordCountTarget);

  const editorialVerdict = determineEditorialVerdict(reviews, prComments);

  const readiness = evaluateMergeReadiness({
    chapterContent,
    wordCountTarget,
    editorialVerdict,
    continuityStatus: 'PENDING',
  });

  if (!readiness.ready) {
    const blockingReasons = readiness.reasons.join('\n- ');
    const comment = `❌ Chapter not ready to merge:\n\n- ${blockingReasons}`;
    await github.addPRComment(repo, prNumber, comment);

    if (editorialVerdict === 'PENDING') {
      await enqueue(config.SQS_QUEUE_URL, {
        type: 'REVIEW_CHAPTER',
        projectId,
        nodeId,
        prNumber,
      });
    } else {
      const reviewComments = readiness.reasons.join('\n');
      await enqueue(config.SQS_QUEUE_URL, {
        type: 'REVISE_CHAPTER',
        projectId,
        nodeId,
        prNumber,
        reviewComments,
        revisionRound: node.revisionRound + 1,
      });
    }

    logger.info('Chapter not ready to merge, re-enqueued', {
      projectId,
      nodeId,
      prNumber,
      editorialVerdict,
      reasons: readiness.reasons,
    });
    return;
  }

  // Merge the PR with squash merge
  await github.mergePR(repo, prNumber, 'squash');

  // Update task graph node status to MERGED with actual word count
  await taskGraphService.updateNodeStatus(
    projectId,
    taskGraph.version,
    nodeId,
    'MERGED',
    undefined,
    undefined,
    wordCount,
  );

  // Close the corresponding GitHub issue
  if (node.issueNumber !== undefined) {
    await github.closeIssue(repo, node.issueNumber);
  }

  // Update project totalWordCount (sum of all merged chapters + current)
  const otherMergedWordCount = taskGraph.nodes
    .filter((n) => n.nodeId !== nodeId && n.status === 'MERGED')
    .reduce((sum, n) => sum + (n.wordCount ?? 0), 0);
  const totalWordCount = otherMergedWordCount + wordCount;
  await projectService.updateWordCount(projectId, totalWordCount);

  // Release any repo lock that might be held
  await repoLockService.release(project.repoName);

  // Enqueue CONTINUITY_CHECK
  await enqueue(config.SQS_QUEUE_URL, {
    type: 'CONTINUITY_CHECK',
    projectId,
    nodeId,
  });

  logger.info('Chapter merged successfully', {
    projectId,
    nodeId,
    chapterNumber: node.chapterNumber,
    prNumber,
    wordCount,
    totalWordCount,
  });
}

export const handler = withSQSHandler(handle);
