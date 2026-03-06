import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { enqueue } from '../enqueue.js';
import { parseWorkItem } from '../parse.js';
import type { WorkItem } from '../types.js';

const sqsMock = mockClient(SQSClient);

beforeEach(() => {
  sqsMock.reset();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// parseWorkItem
// ---------------------------------------------------------------------------

describe('parseWorkItem', () => {
  it('parses a valid BOOTSTRAP_PROJECT message', () => {
    const item: WorkItem = {
      type: 'BOOTSTRAP_PROJECT',
      projectId: 'proj-1',
      issueNumber: 42,
      issueBody: 'A new novel',
    };
    const result = parseWorkItem(JSON.stringify(item));
    expect(result).toEqual(item);
  });

  it('parses a valid RECONCILE_SWEEP message (no projectId)', () => {
    const item: WorkItem = { type: 'RECONCILE_SWEEP' };
    const result = parseWorkItem(JSON.stringify(item));
    expect(result).toEqual(item);
  });

  it('parses a valid REVISE_CHAPTER message', () => {
    const item: WorkItem = {
      type: 'REVISE_CHAPTER',
      projectId: 'proj-2',
      nodeId: 'node-5',
      prNumber: 12,
      reviewComments: 'Needs more detail',
      revisionRound: 2,
    };
    const result = parseWorkItem(JSON.stringify(item));
    expect(result).toEqual(item);
  });

  it('throws for non-JSON input', () => {
    expect(() => parseWorkItem('not json')).toThrow(
      'Failed to parse work item: body is not valid JSON',
    );
  });

  it('throws for unknown work-item type', () => {
    const body = JSON.stringify({ type: 'UNKNOWN_TYPE', projectId: 'x' });
    expect(() => parseWorkItem(body)).toThrow('Invalid work item');
  });

  it('throws for missing required field', () => {
    const body = JSON.stringify({ type: 'BOOTSTRAP_PROJECT', projectId: 'p' });
    expect(() => parseWorkItem(body)).toThrow('Invalid work item');
  });

  it('throws with descriptive message listing all validation issues', () => {
    const body = JSON.stringify({ type: 'TRIGGER_CHAPTER', projectId: 'p' });
    let message = '';
    try {
      parseWorkItem(body);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('Invalid work item');
    expect(message).toContain('nodeId');
  });

  it('parses all 14 work-item types without error', () => {
    const items: WorkItem[] = [
      { type: 'BOOTSTRAP_PROJECT', projectId: 'p', issueNumber: 1, issueBody: 'body' },
      { type: 'BOOTSTRAP_REPO', projectId: 'p' },
      { type: 'GENERATE_OUTLINE', projectId: 'p' },
      { type: 'PLAN_CHAPTERS', projectId: 'p' },
      { type: 'CREATE_ISSUES', projectId: 'p' },
      { type: 'TRIGGER_CHAPTER', projectId: 'p', nodeId: 'n', chapterNumber: 1 },
      { type: 'RECONCILE', projectId: 'p', runId: 'r' },
      { type: 'REVIEW_CHAPTER', projectId: 'p', nodeId: 'n', prNumber: 1 },
      {
        type: 'REVISE_CHAPTER',
        projectId: 'p',
        nodeId: 'n',
        prNumber: 1,
        reviewComments: 'comments',
        revisionRound: 1,
      },
      { type: 'MERGE_CHAPTER', projectId: 'p', nodeId: 'n', prNumber: 1 },
      { type: 'CONTINUITY_CHECK', projectId: 'p', nodeId: 'n' },
      { type: 'TRIGGER_NEXT_CHAPTER', projectId: 'p' },
      { type: 'RECONCILE_SWEEP' },
      { type: 'FINAL_REVIEW', projectId: 'p' },
    ];

    for (const item of items) {
      expect(parseWorkItem(JSON.stringify(item))).toEqual(item);
    }
  });
});

// ---------------------------------------------------------------------------
// enqueue
// ---------------------------------------------------------------------------

describe('enqueue', () => {
  const queueUrlPrefix = 'https://sqs.us-east-1.amazonaws.com/123456789/test';
  const client = new SQSClient({ region: 'us-east-1' });

  it('sends SendMessageCommand with serialized work item to the derived queue URL', async () => {
    sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-1' });

    const item: WorkItem = { type: 'GENERATE_OUTLINE', projectId: 'proj-1' };
    await enqueue(queueUrlPrefix, item, undefined, client);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls).toHaveLength(1);
    const input = calls[0]!.args[0].input;
    expect(input.QueueUrl).toBe(`${queueUrlPrefix}-generate-outline.fifo`);
    expect(JSON.parse(input.MessageBody!)).toEqual(item);
  });

  it('derives correct queue URL for each work item type', async () => {
    sqsMock.on(SendMessageCommand).resolves({});

    const cases: [WorkItem, string][] = [
      [
        { type: 'BOOTSTRAP_PROJECT', projectId: 'p', issueNumber: 1, issueBody: 'b' },
        `${queueUrlPrefix}-bootstrap-project.fifo`,
      ],
      [
        { type: 'BOOTSTRAP_REPO', projectId: 'p' },
        `${queueUrlPrefix}-bootstrap-repo.fifo`,
      ],
      [
        { type: 'TRIGGER_NEXT_CHAPTER', projectId: 'p' },
        `${queueUrlPrefix}-trigger-next-chapter.fifo`,
      ],
      [
        { type: 'RECONCILE', projectId: 'p', runId: 'r' },
        `${queueUrlPrefix}-reconcile.fifo`,
      ],
      [
        { type: 'RECONCILE_SWEEP' },
        `${queueUrlPrefix}-reconcile-sweep.fifo`,
      ],
    ];

    for (const [item, expectedUrl] of cases) {
      sqsMock.reset();
      sqsMock.on(SendMessageCommand).resolves({});
      await enqueue(queueUrlPrefix, item, undefined, client);
      const calls = sqsMock.commandCalls(SendMessageCommand);
      expect(calls[0]!.args[0].input.QueueUrl).toBe(expectedUrl);
    }
  });

  it('defaults MessageGroupId to projectId when present', async () => {
    sqsMock.on(SendMessageCommand).resolves({});

    const item: WorkItem = { type: 'PLAN_CHAPTERS', projectId: 'proj-42' };
    await enqueue(queueUrlPrefix, item, undefined, client);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls[0]!.args[0].input.MessageGroupId).toBe('proj-42');
  });

  it('defaults MessageGroupId to "global" for RECONCILE_SWEEP', async () => {
    sqsMock.on(SendMessageCommand).resolves({});

    const item: WorkItem = { type: 'RECONCILE_SWEEP' };
    await enqueue(queueUrlPrefix, item, undefined, client);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls[0]!.args[0].input.MessageGroupId).toBe('global');
  });

  it('uses provided messageGroupId override', async () => {
    sqsMock.on(SendMessageCommand).resolves({});

    const item: WorkItem = { type: 'RECONCILE', projectId: 'proj-1', runId: 'run-1' };
    await enqueue(queueUrlPrefix, item, { messageGroupId: 'custom-group' }, client);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls[0]!.args[0].input.MessageGroupId).toBe('custom-group');
  });

  it('uses provided deduplicationId override', async () => {
    sqsMock.on(SendMessageCommand).resolves({});

    const item: WorkItem = { type: 'BOOTSTRAP_REPO', projectId: 'proj-5' };
    await enqueue(queueUrlPrefix, item, { deduplicationId: 'my-dedup-id' }, client);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls[0]!.args[0].input.MessageDeduplicationId).toBe('my-dedup-id');
  });

  it('generates deduplicationId with type-projectId-timestamp pattern', async () => {
    sqsMock.on(SendMessageCommand).resolves({});
    const before = Date.now();

    const item: WorkItem = { type: 'CREATE_ISSUES', projectId: 'proj-7' };
    await enqueue(queueUrlPrefix, item, undefined, client);

    const after = Date.now();
    const calls = sqsMock.commandCalls(SendMessageCommand);
    const dedupId = calls[0]!.args[0].input.MessageDeduplicationId!;

    expect(dedupId).toMatch(/^CREATE_ISSUES-proj-7-\d+$/);
    const ts = Number(dedupId.split('-').at(-1));
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it('generates deduplicationId with global for RECONCILE_SWEEP', async () => {
    sqsMock.on(SendMessageCommand).resolves({});

    const item: WorkItem = { type: 'RECONCILE_SWEEP' };
    await enqueue(queueUrlPrefix, item, undefined, client);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    const dedupId = calls[0]!.args[0].input.MessageDeduplicationId!;
    expect(dedupId).toMatch(/^RECONCILE_SWEEP-global-\d+$/);
  });

  it('creates its own SQSClient when none is provided', async () => {
    sqsMock.on(SendMessageCommand).resolves({});

    const item: WorkItem = { type: 'FINAL_REVIEW', projectId: 'proj-10' };
    // No client passed — relies on internal creation
    await enqueue(queueUrlPrefix, item);

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls).toHaveLength(1);
  });
});
