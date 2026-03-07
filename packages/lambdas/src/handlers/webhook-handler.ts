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

interface IssuePayload {
  action: string;
  label?: GitHubLabel;
  issue: {
    number: number;
    body: string | null;
    labels: GitHubLabel[];
  };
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
  // Only trigger on the 'labeled' action when the 'kickoff' label is added.
  // The 'opened' action fires before labels are attached (GitHub race condition),
  // while 'labeled' reliably includes the label even when created atomically
  // via `gh issue create --label kickoff`.
  if (payload.action !== 'labeled' || payload.label?.name !== 'kickoff') {
    return success({});
  }

  const { issue } = payload;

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
