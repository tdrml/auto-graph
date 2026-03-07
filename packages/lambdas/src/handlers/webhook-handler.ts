import type { APIGatewayProxyHandler, APIGatewayProxyResult } from 'aws-lambda';
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { load as yamlLoad } from 'js-yaml';
import { validateProjectConfig, enqueue } from '@auto-graph/core';
import { success, accepted, badRequest, serverError } from '../shared/responses.js';

function verifySignature(rawBody: string, signatureHeader: string, secret: string): boolean {
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const expectedBuf = Buffer.from(expected);
  const receivedBuf = Buffer.from(signatureHeader);
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, receivedBuf);
}

type GitHubLabel = { name: string };

function extractLabel(labels: GitHubLabel[], prefix: string): string | undefined {
  const label = labels.find((l) => l.name.startsWith(`${prefix}:`));
  return label?.name.slice(prefix.length + 1);
}

interface RepositoryPayload {
  name: string;
  full_name: string;
  owner: { login: string };
}

interface IssuePayload {
  action: string;
  label?: GitHubLabel;
  issue: {
    number: number;
    body: string | null;
    labels: GitHubLabel[];
  };
  repository: RepositoryPayload;
}

interface PullRequestReviewPayload {
  action: string;
  review: {
    state: string;
    body: string | null;
  };
  pull_request: {
    number: number;
    labels: GitHubLabel[];
  };
  repository: RepositoryPayload;
}

interface PullRequestPayload {
  action: string;
  pull_request: {
    number: number;
    merged: boolean;
    labels: GitHubLabel[];
  };
}

async function handleIssueEvent(
  payload: IssuePayload,
  queueUrlPrefix: string,
): Promise<APIGatewayProxyResult> {
  if (payload.action !== 'labeled' || !payload.label?.name) {
    return success({});
  }

  const labelName = payload.label.name;
  const { issue } = payload;

  // Ad hoc refine+edit workflow: triggered by 'refine' or 'edit' labels on any book repo
  if (labelName === 'refine' || labelName === 'edit') {
    const repoOwner = payload.repository.owner.login;
    const repoName = payload.repository.name;

    if (labelName === 'refine') {
      await enqueue(queueUrlPrefix, {
        type: 'REFINE_ISSUE',
        repoOwner,
        repoName,
        issueNumber: issue.number,
      });
    } else {
      await enqueue(queueUrlPrefix, {
        type: 'EDIT_ISSUE',
        repoOwner,
        repoName,
        issueNumber: issue.number,
      });
    }

    return accepted({});
  }

  // Pipeline kickoff workflow
  if (labelName !== 'kickoff') {
    return success({});
  }

  const issueBody = issue.body ?? '';

  let yamlData: unknown;
  try {
    yamlData = yamlLoad(issueBody);
  } catch (err) {
    console.error('[webhook] YAML parse error:', err instanceof Error ? err.message : String(err));
    return badRequest('Failed to parse issue body as YAML');
  }

  const projectId = randomUUID();

  try {
    validateProjectConfig({ ...(yamlData as Record<string, unknown>), projectId });
  } catch (err) {
    console.error('[webhook] Config validation error:', err instanceof Error ? err.message : String(err));
    return badRequest(
      `Invalid project config: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  await enqueue(queueUrlPrefix, {
    type: 'BOOTSTRAP_PROJECT',
    projectId,
    issueNumber: issue.number,
    issueBody,
  });

  return accepted({});
}

async function handlePullRequestReviewEvent(
  payload: PullRequestReviewPayload,
  queueUrlPrefix: string,
): Promise<APIGatewayProxyResult> {
  if (payload.action !== 'submitted') {
    return success({});
  }

  const { review, pull_request: pr } = payload;

  // Check for ad hoc edit PRs (edit-issue:{number} label)
  const editIssueLabel = extractLabel(pr.labels, 'edit-issue');
  if (editIssueLabel) {
    const issueNumber = parseInt(editIssueLabel, 10);
    if (isNaN(issueNumber)) {
      return badRequest('Invalid edit-issue label format');
    }

    const repoOwner = payload.repository.owner.login;
    const repoName = payload.repository.name;

    if (review.state === 'approved') {
      await enqueue(queueUrlPrefix, {
        type: 'MERGE_EDIT',
        repoOwner,
        repoName,
        issueNumber,
        prNumber: pr.number,
      });
      return success({});
    }

    if (review.state === 'changes_requested') {
      const branchName = `edit/issue-${issueNumber}`;
      const revisionLabel = pr.labels.find((l) => l.name.startsWith('revision:'));
      const revisionRound = revisionLabel
        ? (parseInt(revisionLabel.name.slice('revision:'.length), 10) || 1)
        : 1;

      await enqueue(queueUrlPrefix, {
        type: 'REVISE_EDIT',
        repoOwner,
        repoName,
        issueNumber,
        prNumber: pr.number,
        branchName,
        reviewComments: review.body ?? '',
        revisionRound,
      });
      return success({});
    }

    return success({});
  }

  // Standard chapter PR review
  const projectId = extractLabel(pr.labels, 'project');
  const nodeId = extractLabel(pr.labels, 'chapter');

  if (!projectId || !nodeId) {
    return badRequest('Missing project or chapter labels on PR');
  }

  if (review.state === 'approved') {
    await enqueue(queueUrlPrefix, {
      type: 'MERGE_CHAPTER',
      projectId,
      nodeId,
      prNumber: pr.number,
    });
    return success({});
  }

  if (review.state === 'changes_requested') {
    const revisionLabel = pr.labels.find((l) => l.name.startsWith('revision:'));
    const revisionRound = revisionLabel
      ? (parseInt(revisionLabel.name.slice('revision:'.length), 10) || 1)
      : 1;

    await enqueue(queueUrlPrefix, {
      type: 'REVISE_CHAPTER',
      projectId,
      nodeId,
      prNumber: pr.number,
      reviewComments: review.body ?? '',
      revisionRound,
    });
    return success({});
  }

  return success({});
}

async function handlePullRequestEvent(
  payload: PullRequestPayload,
  queueUrlPrefix: string,
): Promise<APIGatewayProxyResult> {
  const { pull_request: pr } = payload;

  if (payload.action === 'closed' && pr.merged) {
    const projectId = extractLabel(pr.labels, 'project');
    const nodeId = extractLabel(pr.labels, 'chapter');

    if (!projectId || !nodeId) {
      return badRequest('Missing project or chapter labels on PR');
    }

    await enqueue(queueUrlPrefix, {
      type: 'CONTINUITY_CHECK',
      projectId,
      nodeId,
    });
  }

  return success({});
}

export const handler: APIGatewayProxyHandler = async (event) => {
  const rawBody = event.body ?? '';
  const signature =
    event.headers['X-Hub-Signature-256'] ?? event.headers['x-hub-signature-256'] ?? '';
  const eventType =
    event.headers['X-GitHub-Event'] ?? event.headers['x-github-event'] ?? '';

  const webhookSecret = process.env['GITHUB_WEBHOOK_SECRET'] ?? '';
  const queueUrlPrefix = process.env['SQS_QUEUE_URL_PREFIX'] ?? '';

  if (!signature || !eventType) {
    return badRequest('Missing required headers');
  }

  if (!webhookSecret || !queueUrlPrefix) {
    return serverError('Server misconfigured');
  }

  if (!verifySignature(rawBody, signature, webhookSecret)) {
    return badRequest('Invalid signature');
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return badRequest('Invalid JSON payload');
  }

  if (eventType === 'issues') {
    return handleIssueEvent(payload as IssuePayload, queueUrlPrefix);
  }

  if (eventType === 'pull_request_review') {
    return handlePullRequestReviewEvent(payload as PullRequestReviewPayload, queueUrlPrefix);
  }

  if (eventType === 'pull_request') {
    return handlePullRequestEvent(payload as PullRequestPayload, queueUrlPrefix);
  }

  return success({});
};
