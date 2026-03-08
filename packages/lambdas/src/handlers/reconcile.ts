import { ulid } from 'ulid';
import {
  createDynamoClient,
  loadEnvironmentConfig,
  ProjectService,
  TaskGraphService,
  AgentRunService,
  RepoLockService,
  createGitHubClient,
  enqueue,
  validateWordCount,
} from '@auto-graph/core';
import type { TaskNode, TaskGraphEdge } from '@auto-graph/core';
import type { SQSEvent, SQSBatchResponse } from 'aws-lambda';
import { withSQSHandler, getECSTaskStatus } from '../shared/index.js';

// ---------------------------------------------------------------------------
// Parser for notes/task-graph.json produced by the planner ECS task
// ---------------------------------------------------------------------------

interface TaskGraphChapterNode {
  chapterId: string;
  chapterNumber: number;
  title: string;
  dependencies: string[]; // chapterId references
}

interface TaskGraphJson {
  nodes: TaskGraphChapterNode[];
}

function parseTaskGraphJson(content: string): { nodes: TaskNode[]; edges: TaskGraphEdge[] } {
  const raw = JSON.parse(content) as TaskGraphJson;

  if (!Array.isArray(raw.nodes)) {
    throw new Error('task-graph.json must have a "nodes" array');
  }

  // Map chapterId → generated nodeId
  const chapterIdToNodeId = new Map<string, string>();
  // Map chapterId → chapterNumber for building edges
  const chapterIdToNumber = new Map<string, number>();

  for (const chapter of raw.nodes) {
    chapterIdToNodeId.set(chapter.chapterId, ulid());
    chapterIdToNumber.set(chapter.chapterId, chapter.chapterNumber);
  }

  const nodes: TaskNode[] = raw.nodes.map((chapter) => ({
    nodeId: chapterIdToNodeId.get(chapter.chapterId)!,
    chapterNumber: chapter.chapterNumber,
    title: chapter.title,
    status: 'PENDING' as const,
    dependencies: (chapter.dependencies ?? []).map((depId) => {
      const depNodeId = chapterIdToNodeId.get(depId);
      if (depNodeId === undefined) {
        throw new Error(`Chapter ${chapter.chapterId} depends on unknown chapter ${depId}`);
      }
      return depNodeId;
    }),
    revisionRound: 0,
  }));

  const edges: TaskGraphEdge[] = [];
  for (const chapter of raw.nodes) {
    const toNodeId = chapterIdToNodeId.get(chapter.chapterId)!;
    for (const depId of chapter.dependencies ?? []) {
      const fromNodeId = chapterIdToNodeId.get(depId)!;
      edges.push({ from: fromNodeId, to: toNodeId });
    }
  }

  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// Step Functions direct invocation — lightweight status check only.
// The full reconcile logic is handled by the SQS path below.
// ---------------------------------------------------------------------------

interface StepFunctionsInput {
  runId: string;
  taskArn: string;
  projectId: string;
}

async function handleStepFunctions(
  event: StepFunctionsInput,
): Promise<{ status: string }> {
  const config = loadEnvironmentConfig();
  const taskStatus = await getECSTaskStatus(
    event.taskArn,
    config.ECS_CLUSTER_ARN,
    config,
  );

  if (taskStatus.status !== 'STOPPED') {
    return { status: 'RUNNING' };
  }

  // Task completed — enqueue a RECONCILE so the SQS handler processes the result
  await enqueue(config.SQS_QUEUE_URL_PREFIX, {
    type: 'RECONCILE',
    projectId: event.projectId,
    runId: event.runId,
  });

  return { status: taskStatus.exitCode === 0 ? 'SUCCEEDED' : 'FAILED' };
}

// ---------------------------------------------------------------------------
// SQS handler — full reconcile logic
// ---------------------------------------------------------------------------

const sqsHandler = withSQSHandler(async (workItem, context) => {
  const { logger, config } = context;

  if (workItem.type !== 'RECONCILE') {
    throw new Error(`Unexpected work item type: ${workItem.type}`);
  }

  const { projectId, runId } = workItem;

  const dynamoClient = createDynamoClient(config.AWS_REGION);
  const projectService = new ProjectService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const taskGraphService = new TaskGraphService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const agentRunService = new AgentRunService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);
  const repoLockService = new RepoLockService(dynamoClient, config.DYNAMODB_TABLE_PREFIX);

  const agentRun = await agentRunService.get(runId);
  if (!agentRun) {
    throw new Error(`Agent run not found: ${runId}`);
  }

  const taskStatus = await getECSTaskStatus(agentRun.taskArn, config.ECS_CLUSTER_ARN, config);

  // Task is still running — the Step Functions state machine handles polling
  // with a proper 30-second wait. The reconcile-enqueuer (every 5 min) acts
  // as a safety net. We do NOT re-enqueue here because FIFO queues ignore
  // per-message DelaySeconds, which would create a hot polling loop.
  if (taskStatus.status !== 'STOPPED') {
    logger.info('Task still running, awaiting Step Functions poll', {
      projectId,
      runId,
      status: taskStatus.status,
    });
    return;
  }

  const now = new Date().toISOString();
  const exitCode = taskStatus.exitCode ?? -1;

  // ---------------------------------------------------------------------------
  // Failure path
  // ---------------------------------------------------------------------------
  if (exitCode !== 0) {
    const errorMessage = `ECS task exited with code ${exitCode}`;

    await agentRunService.updateStatus(runId, 'FAILED', {
      completedAt: now,
      exitCode,
      errorMessage,
    });

    const isAdHocEditFailure = projectId.startsWith('adhoc:');

    if (isAdHocEditFailure) {
      // Release repo lock for ad hoc edits
      const repoFullName = projectId.slice('adhoc:'.length);
      const adHocRepoName = repoFullName.slice(repoFullName.indexOf('/') + 1);
      await repoLockService.release(adHocRepoName);

      // Post failure comment on the issue if we have an issue number
      if (agentRun.nodeId) {
        const issueNumber = parseInt(agentRun.nodeId.replace('issue-', ''), 10);
        if (!isNaN(issueNumber)) {
          const adHocOwner = repoFullName.slice(0, repoFullName.indexOf('/'));
          const github = createGitHubClient(config.GITHUB_TOKEN, logger);
          const adHocRepo = { owner: adHocOwner, repo: adHocRepoName };
          const commentBody = [
            `## Task Failed`,
            '',
            `The \`${agentRun.workerType}\` agent run \`${runId}\` failed.`,
            '',
            `**Exit code**: ${exitCode}`,
            `**Error**: ${errorMessage}`,
          ].join('\n');
          try {
            await github.addPRComment(adHocRepo, issueNumber, commentBody);
          } catch {
            logger.warn('Failed to post failure comment on issue', { issueNumber });
          }
        }
      }
    } else {
      const project = await projectService.get(projectId);
      if (project) {
        await repoLockService.release(project.repoName);

        if (agentRun.nodeId !== undefined) {
          const taskGraph = await taskGraphService.getLatest(projectId);
          if (taskGraph) {
            const node = taskGraph.nodes.find((n) => n.nodeId === agentRun.nodeId);

            // Feed-forward workers (continuity-checker) operate on already-MERGED
            // nodes. Their failure should not regress the node status — the chapter
            // content is already in main. Instead, skip ahead and trigger the next
            // chapter so the pipeline isn't blocked.
            if (node?.status === 'MERGED') {
              logger.info('Feed-forward worker failed on MERGED node, skipping node status update', {
                projectId, runId, nodeId: agentRun.nodeId, workerType: agentRun.workerType,
              });

              if (agentRun.workerType === 'continuity-checker') {
                await enqueue(config.SQS_QUEUE_URL_PREFIX, { type: 'TRIGGER_NEXT_CHAPTER', projectId });
                logger.info('Enqueued TRIGGER_NEXT_CHAPTER despite CC failure (feed-forward)', {
                  projectId, runId,
                });
              }
            } else {
              await taskGraphService.updateNodeStatus(
                projectId,
                taskGraph.version,
                agentRun.nodeId,
                'FAILED',
              );
            }

            if (node?.issueNumber !== undefined) {
              const github = createGitHubClient(config.GITHUB_TOKEN, logger);
              const repo = { owner: config.GITHUB_ORG, repo: project.repoName };
              const commentBody = [
                `## Task Failed`,
                '',
                `The \`${agentRun.workerType}\` agent run \`${runId}\` failed.`,
                '',
                `**Exit code**: ${exitCode}`,
                `**Error**: ${errorMessage}`,
                ...(node?.status === 'MERGED'
                  ? ['', '_Node remains MERGED — pipeline continues._']
                  : []),
              ].join('\n');
              await github.addPRComment(repo, node.issueNumber, commentBody);
            }
          }
        }
      }
    }

    logger.info('Agent run failed', { projectId, runId, exitCode, workerType: agentRun.workerType });
    return;
  }

  // ---------------------------------------------------------------------------
  // Success path
  // ---------------------------------------------------------------------------

  await agentRunService.updateStatus(runId, 'SUCCEEDED', {
    completedAt: now,
    exitCode: 0,
  });

  const isAdHocEdit = projectId.startsWith('adhoc:');

  // ---------------------------------------------------------------------------
  // Ad hoc edit workflow (refine+edit)
  // ---------------------------------------------------------------------------
  if (isAdHocEdit) {
    const repoFullName = projectId.slice('adhoc:'.length);
    const slashIdx = repoFullName.indexOf('/');
    const adHocOwner = repoFullName.slice(0, slashIdx);
    const adHocRepoName = repoFullName.slice(slashIdx + 1);
    const issueNumber = agentRun.nodeId
      ? parseInt(agentRun.nodeId.replace('issue-', ''), 10)
      : 0;

    const github = createGitHubClient(config.GITHUB_TOKEN, logger);
    const adHocRepo = { owner: adHocOwner, repo: adHocRepoName };

    switch (agentRun.workerType) {
      case 'refiner': {
        // Refiner's finalize() already updated the issue and added the `edit` label.
        // The webhook will pick up the `edit` label and enqueue EDIT_ISSUE.
        logger.info('Refiner succeeded', { runId, repoFullName, issueNumber });
        break;
      }

      case 'issue-editor': {
        await repoLockService.release(adHocRepoName);

        const branchName = `edit/issue-${issueNumber}`;
        const prs = await github.listPullRequests(adHocRepo, branchName);
        if (prs.length === 0) {
          throw new Error(`No open PR found for branch: ${branchName}`);
        }
        const pr = prs[0]!;

        await enqueue(config.SQS_QUEUE_URL_PREFIX, {
          type: 'REVIEW_EDIT',
          repoOwner: adHocOwner,
          repoName: adHocRepoName,
          issueNumber,
          prNumber: pr.number,
          branchName,
        });

        logger.info('Issue editor succeeded, enqueued REVIEW_EDIT', {
          runId,
          repoFullName,
          issueNumber,
          prNumber: pr.number,
        });
        break;
      }

      case 'edit-reviewer': {
        const branchName = `edit/issue-${issueNumber}`;
        const prs = await github.listPullRequests(adHocRepo, branchName);
        if (prs.length === 0) {
          throw new Error(`No open PR found for branch: ${branchName}`);
        }
        const pr = prs[0]!;

        const reviews = await github.listPRReviews(adHocRepo, pr.number);

        // Detect verdict from reviews (same logic as editor reconcile)
        let effectiveVerdict: 'APPROVED' | 'CHANGES_REQUESTED' | undefined;
        const actionableReviews = reviews.filter(
          (r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED',
        );
        const latestReview = actionableReviews[actionableReviews.length - 1];

        if (latestReview) {
          effectiveVerdict = latestReview.state as 'APPROVED' | 'CHANGES_REQUESTED';
        } else {
          const commentedReviews = reviews
            .filter((r) => r.state === 'COMMENTED' && r.body)
            .reverse();
          for (const cr of commentedReviews) {
            if (cr.body.includes('VERDICT: APPROVE')) {
              effectiveVerdict = 'APPROVED';
              break;
            }
            if (cr.body.includes('VERDICT: REQUEST_CHANGES')) {
              effectiveVerdict = 'CHANGES_REQUESTED';
              break;
            }
          }
        }

        if (effectiveVerdict === 'APPROVED') {
          await enqueue(config.SQS_QUEUE_URL_PREFIX, {
            type: 'MERGE_EDIT',
            repoOwner: adHocOwner,
            repoName: adHocRepoName,
            issueNumber,
            prNumber: pr.number,
          });
          logger.info('Edit reviewer approved, enqueued MERGE_EDIT', {
            runId,
            repoFullName,
            issueNumber,
            prNumber: pr.number,
          });
        } else {
          const latestCommented = reviews
            .filter((r) => r.state === 'COMMENTED' && r.body && r.body.includes('VERDICT:'))
            .pop();
          const reviewBody = latestReview?.body ?? latestCommented?.body;
          const reviewComments =
            reviewBody && reviewBody.length > 0
              ? reviewBody
              : 'Changes requested by edit review.';

          await enqueue(config.SQS_QUEUE_URL_PREFIX, {
            type: 'REVISE_EDIT',
            repoOwner: adHocOwner,
            repoName: adHocRepoName,
            issueNumber,
            prNumber: pr.number,
            branchName,
            reviewComments,
            revisionRound: 1,
          });
          logger.info('Edit reviewer requested changes, enqueued REVISE_EDIT', {
            runId,
            repoFullName,
            issueNumber,
            prNumber: pr.number,
          });
        }
        break;
      }

      case 'edit-reviser': {
        await repoLockService.release(adHocRepoName);

        const branchName = `edit/issue-${issueNumber}`;
        const prs = await github.listPullRequests(adHocRepo, branchName);
        if (prs.length === 0) {
          throw new Error(`No open PR found for branch: ${branchName}`);
        }
        const pr = prs[0]!;

        await enqueue(config.SQS_QUEUE_URL_PREFIX, {
          type: 'REVIEW_EDIT',
          repoOwner: adHocOwner,
          repoName: adHocRepoName,
          issueNumber,
          prNumber: pr.number,
          branchName,
        });

        logger.info('Edit reviser succeeded, enqueued REVIEW_EDIT', {
          runId,
          repoFullName,
          issueNumber,
          prNumber: pr.number,
        });
        break;
      }
    }

    logger.info('Reconcile complete (ad hoc edit)', {
      projectId,
      runId,
      workerType: agentRun.workerType,
    });
    return;
  }

  // ---------------------------------------------------------------------------
  // Standard pipeline workflow
  // ---------------------------------------------------------------------------
  const project = await projectService.get(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  await repoLockService.release(project.repoName);

  const github = createGitHubClient(config.GITHUB_TOKEN, logger);
  const repo = { owner: config.GITHUB_ORG, repo: project.repoName };

  switch (agentRun.workerType) {
    case 'outliner': {
      // Create an initial task graph placeholder so the system knows outlining is done
      await taskGraphService.create({
        projectId,
        version: 1,
        nodes: [],
        edges: [],
        createdAt: now,
      });

      await enqueue(config.SQS_QUEUE_URL_PREFIX, { type: 'PLAN_CHAPTERS', projectId });

      logger.info('Outliner succeeded, enqueued PLAN_CHAPTERS', { projectId, runId });
      break;
    }

    case 'planner': {
      // Read notes/task-graph.json produced by the planner and create full task graph in DynamoDB
      const taskGraphFile = await github.getFileContent(
        repo,
        'notes/task-graph.json',
        'main',
      );
      const taskGraphContent = Buffer.from(taskGraphFile.content, 'base64').toString('utf-8');
      const { nodes, edges } = parseTaskGraphJson(taskGraphContent);

      const existingGraph = await taskGraphService.getLatest(projectId);
      const version = existingGraph !== undefined ? existingGraph.version + 1 : 1;

      await taskGraphService.create({
        projectId,
        version,
        nodes,
        edges,
        createdAt: now,
      });

      await enqueue(config.SQS_QUEUE_URL_PREFIX, { type: 'CREATE_ISSUES', projectId });

      logger.info('Planner succeeded, enqueued CREATE_ISSUES', {
        projectId,
        runId,
        chapterCount: nodes.length,
      });
      break;
    }

    case 'writer': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Writer run ${runId} missing nodeId`);

      const taskGraph = await taskGraphService.getLatest(projectId);
      if (!taskGraph) throw new Error(`Task graph not found for project: ${projectId}`);

      const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);

      const paddedChapter = String(node.chapterNumber).padStart(2, '0');
      const branchName = `chapter-${paddedChapter}`;

      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) throw new Error(`No open PR found for branch: ${branchName}`);
      const pr = prs[0]!;

      // Fetch chapter content from the branch
      const chapterFile = await github.getFileContent(
        repo,
        `manuscript/chapter-${paddedChapter}.md`,
        branchName,
      );
      const chapterText = Buffer.from(chapterFile.content, 'base64').toString('utf-8');

      const wordCountTarget = Math.floor(
        project.config.targetWordCount / project.config.chapterCount,
      );
      const tolerance = 0.1;
      const { valid, wordCount } = validateWordCount(chapterText, {
        min: Math.floor(wordCountTarget * (1 - tolerance)),
        max: Math.ceil(wordCountTarget * (1 + tolerance)),
      });

      const MAX_WORD_COUNT_RETRIES = 3;

      if (valid) {
        await enqueue(config.SQS_QUEUE_URL_PREFIX, {
          type: 'REVIEW_CHAPTER',
          projectId,
          nodeId,
          prNumber: pr.number,
        });
        logger.info('Writer succeeded, word count valid, enqueued REVIEW_CHAPTER', {
          projectId,
          runId,
          nodeId,
          wordCount,
          prNumber: pr.number,
        });
      } else {
        // Count previous writer attempts for this node to avoid infinite retries
        const writerRuns = await agentRunService.listByNodeId(projectId, nodeId);
        const writerAttempts = writerRuns.filter((r) => r.workerType === 'writer').length;

        if (writerAttempts >= MAX_WORD_COUNT_RETRIES) {
          // Accept the chapter despite word count — the editor will catch quality issues
          await enqueue(config.SQS_QUEUE_URL_PREFIX, {
            type: 'REVIEW_CHAPTER',
            projectId,
            nodeId,
            prNumber: pr.number,
          });
          logger.warn('Writer word count invalid but max retries reached, accepting chapter', {
            projectId,
            runId,
            nodeId,
            wordCount,
            wordCountTarget,
            writerAttempts,
            prNumber: pr.number,
          });
        } else {
          await enqueue(config.SQS_QUEUE_URL_PREFIX, {
            type: 'TRIGGER_CHAPTER',
            projectId,
            nodeId,
            chapterNumber: node.chapterNumber,
          });
          logger.info('Writer succeeded but word count invalid, re-enqueued TRIGGER_CHAPTER', {
            projectId,
            runId,
            nodeId,
            wordCount,
            wordCountTarget,
            writerAttempts,
          });
        }
      }
      break;
    }

    case 'editor': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Editor run ${runId} missing nodeId`);

      const taskGraph = await taskGraphService.getLatest(projectId);
      if (!taskGraph) throw new Error(`Task graph not found for project: ${projectId}`);

      const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);

      const paddedChapter = String(node.chapterNumber).padStart(2, '0');
      const branchName = `chapter-${paddedChapter}`;

      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) throw new Error(`No open PR found for branch: ${branchName}`);
      const pr = prs[0]!;

      const reviews = await github.listPRReviews(repo, pr.number);
      // Find the most recent actionable review (formal approval/rejection)
      const actionableReviews = reviews.filter(
        (r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED',
      );
      const latestReview = actionableReviews[actionableReviews.length - 1];

      // GitHub blocks self-approval on PRs owned by the same account, so the
      // editor may fall back to a COMMENTED review with a text-based verdict.
      // Parse the most recent COMMENTED review body as a fallback.
      let effectiveVerdict: 'APPROVED' | 'CHANGES_REQUESTED' | undefined;
      if (latestReview) {
        effectiveVerdict = latestReview.state as 'APPROVED' | 'CHANGES_REQUESTED';
      } else {
        const commentedReviews = reviews
          .filter((r) => r.state === 'COMMENTED' && r.body)
          .reverse();
        for (const cr of commentedReviews) {
          if (cr.body.includes('VERDICT: APPROVE')) {
            effectiveVerdict = 'APPROVED';
            break;
          }
          if (cr.body.includes('VERDICT: REQUEST_CHANGES')) {
            effectiveVerdict = 'CHANGES_REQUESTED';
            break;
          }
        }
      }

      if (effectiveVerdict === 'APPROVED') {
        await enqueue(config.SQS_QUEUE_URL_PREFIX, {
          type: 'MERGE_CHAPTER',
          projectId,
          nodeId,
          prNumber: pr.number,
        });
        logger.info('Editor approved, enqueued MERGE_CHAPTER', {
          projectId,
          runId,
          nodeId,
          prNumber: pr.number,
        });
      } else {
        // Use the body from either a formal review or the COMMENTED fallback
        const latestCommented = reviews
          .filter((r) => r.state === 'COMMENTED' && r.body && r.body.includes('VERDICT:'))
          .pop();
        const reviewBody = latestReview?.body ?? latestCommented?.body;
        const reviewComments =
          reviewBody && reviewBody.length > 0
            ? reviewBody
            : 'Changes requested by editor review.';
        const revisionRound = node.revisionRound + 1;

        await enqueue(config.SQS_QUEUE_URL_PREFIX, {
          type: 'REVISE_CHAPTER',
          projectId,
          nodeId,
          prNumber: pr.number,
          reviewComments,
          revisionRound,
        });
        logger.info('Editor requested changes, enqueued REVISE_CHAPTER', {
          projectId,
          runId,
          nodeId,
          prNumber: pr.number,
          revisionRound,
        });
      }
      break;
    }

    case 'reviser': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Reviser run ${runId} missing nodeId`);

      const taskGraph = await taskGraphService.getLatest(projectId);
      if (!taskGraph) throw new Error(`Task graph not found for project: ${projectId}`);

      const node = taskGraph.nodes.find((n) => n.nodeId === nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);

      const paddedChapter = String(node.chapterNumber).padStart(2, '0');
      const branchName = `chapter-${paddedChapter}`;

      const prs = await github.listPullRequests(repo, branchName);
      if (prs.length === 0) throw new Error(`No open PR found for branch: ${branchName}`);
      const pr = prs[0]!;

      await enqueue(config.SQS_QUEUE_URL_PREFIX, {
        type: 'REVIEW_CHAPTER',
        projectId,
        nodeId,
        prNumber: pr.number,
      });
      logger.info('Reviser succeeded, enqueued REVIEW_CHAPTER', {
        projectId,
        runId,
        nodeId,
        prNumber: pr.number,
      });
      break;
    }

    case 'continuity-checker': {
      const nodeId = agentRun.nodeId;
      if (!nodeId) throw new Error(`Continuity-checker run ${runId} missing nodeId`);

      // Continuity state is stored in the repo (notes/continuity-state.json) by the
      // continuity-checker worker. Consumers read it from the repo directly, avoiding
      // DynamoDB's 400KB item size limit on the task graph (which contains all nodes).

      await enqueue(config.SQS_QUEUE_URL_PREFIX, { type: 'TRIGGER_NEXT_CHAPTER', projectId });

      logger.info('Continuity checker succeeded, enqueued TRIGGER_NEXT_CHAPTER', {
        projectId,
        runId,
        nodeId,
      });
      break;
    }
  }

  logger.info('Reconcile complete', {
    projectId,
    runId,
    workerType: agentRun.workerType,
  });
});

// ---------------------------------------------------------------------------
// Dual handler: detect SQS vs Step Functions invocation
// ---------------------------------------------------------------------------

export const handler = async (
  event: SQSEvent | StepFunctionsInput,
): Promise<SQSBatchResponse | { status: string } | void> => {
  if ('Records' in event && Array.isArray(event.Records)) {
    return sqsHandler(event, {} as never, () => {});
  }
  return handleStepFunctions(event as StepFunctionsInput);
};
