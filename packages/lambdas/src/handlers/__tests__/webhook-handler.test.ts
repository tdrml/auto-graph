import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { createHmac } from 'node:crypto';

vi.mock('@auto-graph/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@auto-graph/core')>();
  return {
    ...actual,
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
});

import { enqueue } from '@auto-graph/core';
import { handler } from '../webhook-handler.js';

const WEBHOOK_SECRET = 'test-secret';
const QUEUE_URL_PREFIX = 'https://sqs.us-east-1.amazonaws.com/123/test';

function makeSignature(body: string, secret = WEBHOOK_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function makeEvent(
  eventType: string,
  payload: unknown,
  overrideHeaders: Record<string, string> = {},
): APIGatewayProxyEvent {
  const body = JSON.stringify(payload);
  return {
    body,
    headers: {
      'X-GitHub-Event': eventType,
      'X-Hub-Signature-256': makeSignature(body),
      ...overrideHeaders,
    },
    multiValueHeaders: {},
    httpMethod: 'POST',
    isBase64Encoded: false,
    path: '/webhook',
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as never,
    resource: '',
  };
}

const validIssueBody = `title: The Lost Meridian
premise: A cartographer discovers a map that leads to a place outside of time.
genre: Fantasy
projectType: NOVEL
targetWordCount: 80000
chapterCount: 20
style:
  voice: intimate and precise
  tense: past
  pov: third-limited`;

beforeEach(() => {
  process.env['GITHUB_WEBHOOK_SECRET'] = WEBHOOK_SECRET;
  process.env['SQS_QUEUE_URL_PREFIX'] = QUEUE_URL_PREFIX;
  vi.mocked(enqueue).mockClear();
});

// ---------------------------------------------------------------------------
// Signature validation
// ---------------------------------------------------------------------------

describe('signature validation', () => {
  it('returns 400 for an invalid signature', async () => {
    const event = makeEvent('ping', {}, {
      'X-Hub-Signature-256': 'sha256=invalidsignature',
    });
    const result = await handler(event, {} as never, () => {});
    expect(result?.statusCode).toBe(400);
    expect(JSON.parse(result?.body ?? '{}')).toMatchObject({ error: expect.stringContaining('signature') });
  });

  it('returns 400 when X-Hub-Signature-256 header is missing', async () => {
    const body = JSON.stringify({ action: 'ping' });
    const event: APIGatewayProxyEvent = {
      body,
      headers: { 'X-GitHub-Event': 'ping' },
      multiValueHeaders: {},
      httpMethod: 'POST',
      isBase64Encoded: false,
      path: '/webhook',
      pathParameters: null,
      queryStringParameters: null,
      multiValueQueryStringParameters: null,
      stageVariables: null,
      requestContext: {} as never,
      resource: '',
    };
    const result = await handler(event, {} as never, () => {});
    expect(result?.statusCode).toBe(400);
  });

  it('returns 400 when X-GitHub-Event header is missing', async () => {
    const body = JSON.stringify({ action: 'ping' });
    const event: APIGatewayProxyEvent = {
      body,
      headers: { 'X-Hub-Signature-256': makeSignature(body) },
      multiValueHeaders: {},
      httpMethod: 'POST',
      isBase64Encoded: false,
      path: '/webhook',
      pathParameters: null,
      queryStringParameters: null,
      multiValueQueryStringParameters: null,
      stageVariables: null,
      requestContext: {} as never,
      resource: '',
    };
    const result = await handler(event, {} as never, () => {});
    expect(result?.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// issues event
// ---------------------------------------------------------------------------

describe('issues event — kickoff', () => {
  it('enqueues BOOTSTRAP_PROJECT and returns 202 when kickoff label is added', async () => {
    const payload = {
      action: 'labeled',
      label: { name: 'kickoff' },
      issue: {
        number: 42,
        body: validIssueBody,
        labels: [{ name: 'kickoff' }],
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(202);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [calledQueueUrl, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledQueueUrl).toBe(QUEUE_URL_PREFIX);
    expect(calledItem.type).toBe('BOOTSTRAP_PROJECT');
    if (calledItem.type === 'BOOTSTRAP_PROJECT') {
      expect(calledItem.issueNumber).toBe(42);
      expect(calledItem.issueBody).toBe(validIssueBody);
      expect(typeof calledItem.projectId).toBe('string');
      expect(calledItem.projectId.length).toBeGreaterThan(0);
    }
  });

  it('returns 200 and does not enqueue when a non-kickoff label is added', async () => {
    const payload = {
      action: 'labeled',
      label: { name: 'bug' },
      issue: {
        number: 1,
        body: validIssueBody,
        labels: [{ name: 'bug' }],
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns 200 and does not enqueue for opened action (uses labeled only)', async () => {
    const payload = {
      action: 'opened',
      issue: {
        number: 1,
        body: validIssueBody,
        labels: [{ name: 'kickoff' }],
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns 200 and does not enqueue for closed action', async () => {
    const payload = {
      action: 'closed',
      issue: {
        number: 1,
        body: validIssueBody,
        labels: [{ name: 'kickoff' }],
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns 400 for malformed YAML in issue body', async () => {
    const payload = {
      action: 'labeled',
      label: { name: 'kickoff' },
      issue: {
        number: 5,
        body: 'invalid: yaml: [unclosed bracket',
        labels: [{ name: 'kickoff' }],
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(400);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns 400 when YAML parses but fails ProjectConfig validation', async () => {
    const invalidYaml = `title: My Novel
genre: Fantasy`;
    const payload = {
      action: 'labeled',
      label: { name: 'kickoff' },
      issue: {
        number: 7,
        body: invalidYaml,
        labels: [{ name: 'kickoff' }],
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(400);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// pull_request_review event
// ---------------------------------------------------------------------------

describe('pull_request_review event — approved', () => {
  it('enqueues MERGE_CHAPTER and returns 200 for an approved review', async () => {
    const payload = {
      action: 'submitted',
      review: { state: 'approved', body: 'Looks great!' },
      pull_request: {
        number: 10,
        labels: [
          { name: 'project:proj-abc' },
          { name: 'chapter:node-xyz' },
        ],
      },
    };
    const event = makeEvent('pull_request_review', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledItem.type).toBe('MERGE_CHAPTER');
    if (calledItem.type === 'MERGE_CHAPTER') {
      expect(calledItem.projectId).toBe('proj-abc');
      expect(calledItem.nodeId).toBe('node-xyz');
      expect(calledItem.prNumber).toBe(10);
    }
  });

  it('returns 400 when project label is missing on approved review', async () => {
    const payload = {
      action: 'submitted',
      review: { state: 'approved', body: '' },
      pull_request: {
        number: 11,
        labels: [{ name: 'chapter:node-xyz' }],
      },
    };
    const event = makeEvent('pull_request_review', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(400);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});

describe('pull_request_review event — changes_requested', () => {
  it('enqueues REVISE_CHAPTER and returns 200 for a changes_requested review', async () => {
    const payload = {
      action: 'submitted',
      review: { state: 'changes_requested', body: 'Please revise the ending.' },
      pull_request: {
        number: 12,
        labels: [
          { name: 'project:proj-abc' },
          { name: 'chapter:node-xyz' },
        ],
      },
    };
    const event = makeEvent('pull_request_review', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledItem.type).toBe('REVISE_CHAPTER');
    if (calledItem.type === 'REVISE_CHAPTER') {
      expect(calledItem.projectId).toBe('proj-abc');
      expect(calledItem.nodeId).toBe('node-xyz');
      expect(calledItem.prNumber).toBe(12);
      expect(calledItem.reviewComments).toBe('Please revise the ending.');
      expect(calledItem.revisionRound).toBe(1);
    }
  });

  it('extracts revisionRound from revision: label when present', async () => {
    const payload = {
      action: 'submitted',
      review: { state: 'changes_requested', body: 'Still needs work.' },
      pull_request: {
        number: 15,
        labels: [
          { name: 'project:proj-abc' },
          { name: 'chapter:node-xyz' },
          { name: 'revision:3' },
        ],
      },
    };
    const event = makeEvent('pull_request_review', payload);
    await handler(event, {} as never, () => {});

    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    if (calledItem.type === 'REVISE_CHAPTER') {
      expect(calledItem.revisionRound).toBe(3);
    }
  });

  it('returns 400 when chapter label is missing on changes_requested review', async () => {
    const payload = {
      action: 'submitted',
      review: { state: 'changes_requested', body: 'Fix this.' },
      pull_request: {
        number: 13,
        labels: [{ name: 'project:proj-abc' }],
      },
    };
    const event = makeEvent('pull_request_review', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(400);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns 200 without enqueueing for non-submitted review actions', async () => {
    const payload = {
      action: 'dismissed',
      review: { state: 'approved', body: '' },
      pull_request: {
        number: 14,
        labels: [
          { name: 'project:proj-abc' },
          { name: 'chapter:node-xyz' },
        ],
      },
    };
    const event = makeEvent('pull_request_review', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// pull_request event — merged
// ---------------------------------------------------------------------------

describe('pull_request event — merged', () => {
  it('enqueues CONTINUITY_CHECK and returns 200 when a PR is merged', async () => {
    const payload = {
      action: 'closed',
      pull_request: {
        number: 20,
        merged: true,
        labels: [
          { name: 'project:proj-abc' },
          { name: 'chapter:node-xyz' },
        ],
      },
    };
    const event = makeEvent('pull_request', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledItem.type).toBe('CONTINUITY_CHECK');
    if (calledItem.type === 'CONTINUITY_CHECK') {
      expect(calledItem.projectId).toBe('proj-abc');
      expect(calledItem.nodeId).toBe('node-xyz');
    }
  });

  it('returns 200 without enqueueing when PR is closed but not merged', async () => {
    const payload = {
      action: 'closed',
      pull_request: {
        number: 21,
        merged: false,
        labels: [
          { name: 'project:proj-abc' },
          { name: 'chapter:node-xyz' },
        ],
      },
    };
    const event = makeEvent('pull_request', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns 400 when labels are missing on a merged PR', async () => {
    const payload = {
      action: 'closed',
      pull_request: {
        number: 22,
        merged: true,
        labels: [],
      },
    };
    const event = makeEvent('pull_request', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(400);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// issues event — refine+edit workflow
// ---------------------------------------------------------------------------

describe('issues event — refine label', () => {
  it('enqueues REFINE_ISSUE and returns 202 when refine label is added', async () => {
    const payload = {
      action: 'labeled',
      label: { name: 'refine' },
      issue: {
        number: 5,
        body: 'Fix the timeline inconsistency in chapter 3',
        labels: [{ name: 'refine' }],
      },
      repository: {
        name: 'the-house-knows',
        full_name: 'tdrml/the-house-knows',
        owner: { login: 'tdrml' },
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(202);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledItem.type).toBe('REFINE_ISSUE');
    if (calledItem.type === 'REFINE_ISSUE') {
      expect(calledItem.repoOwner).toBe('tdrml');
      expect(calledItem.repoName).toBe('the-house-knows');
      expect(calledItem.issueNumber).toBe(5);
    }
  });
});

describe('issues event — edit label', () => {
  it('enqueues EDIT_ISSUE and returns 202 when edit label is added', async () => {
    const payload = {
      action: 'labeled',
      label: { name: 'edit' },
      issue: {
        number: 5,
        body: 'Refined issue body with detailed plan',
        labels: [{ name: 'refine' }, { name: 'edit' }],
      },
      repository: {
        name: 'the-house-knows',
        full_name: 'tdrml/the-house-knows',
        owner: { login: 'tdrml' },
      },
    };
    const event = makeEvent('issues', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(202);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledItem.type).toBe('EDIT_ISSUE');
    if (calledItem.type === 'EDIT_ISSUE') {
      expect(calledItem.repoOwner).toBe('tdrml');
      expect(calledItem.repoName).toBe('the-house-knows');
      expect(calledItem.issueNumber).toBe(5);
    }
  });
});

// ---------------------------------------------------------------------------
// pull_request_review event — edit PRs
// ---------------------------------------------------------------------------

describe('pull_request_review event — edit PR approved', () => {
  it('enqueues MERGE_EDIT when an edit PR review is approved', async () => {
    const payload = {
      action: 'submitted',
      review: { state: 'approved', body: 'VERDICT: APPROVE' },
      pull_request: {
        number: 30,
        labels: [{ name: 'edit-issue:5' }],
      },
      repository: {
        name: 'the-house-knows',
        full_name: 'tdrml/the-house-knows',
        owner: { login: 'tdrml' },
      },
    };
    const event = makeEvent('pull_request_review', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledItem.type).toBe('MERGE_EDIT');
    if (calledItem.type === 'MERGE_EDIT') {
      expect(calledItem.repoOwner).toBe('tdrml');
      expect(calledItem.repoName).toBe('the-house-knows');
      expect(calledItem.issueNumber).toBe(5);
      expect(calledItem.prNumber).toBe(30);
    }
  });
});

describe('pull_request_review event — edit PR changes requested', () => {
  it('enqueues REVISE_EDIT when an edit PR review requests changes', async () => {
    const payload = {
      action: 'submitted',
      review: { state: 'changes_requested', body: 'Fix the naming.' },
      pull_request: {
        number: 30,
        labels: [{ name: 'edit-issue:5' }],
      },
      repository: {
        name: 'the-house-knows',
        full_name: 'tdrml/the-house-knows',
        owner: { login: 'tdrml' },
      },
    };
    const event = makeEvent('pull_request_review', payload);
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).toHaveBeenCalledOnce();
    const [, calledItem] = vi.mocked(enqueue).mock.calls[0]!;
    expect(calledItem.type).toBe('REVISE_EDIT');
    if (calledItem.type === 'REVISE_EDIT') {
      expect(calledItem.repoOwner).toBe('tdrml');
      expect(calledItem.repoName).toBe('the-house-knows');
      expect(calledItem.issueNumber).toBe(5);
      expect(calledItem.prNumber).toBe(30);
      expect(calledItem.branchName).toBe('edit/issue-5');
      expect(calledItem.reviewComments).toBe('Fix the naming.');
      expect(calledItem.revisionRound).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------
// Unrecognized events
// ---------------------------------------------------------------------------

describe('unrecognized events', () => {
  it('returns 200 with no action for unknown event types', async () => {
    const event = makeEvent('ping', { zen: 'Keep it logically awesome.' });
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });

  it('returns 200 with no action for push events', async () => {
    const event = makeEvent('push', { ref: 'refs/heads/main' });
    const result = await handler(event, {} as never, () => {});

    expect(result?.statusCode).toBe(200);
    expect(vi.mocked(enqueue)).not.toHaveBeenCalled();
  });
});
