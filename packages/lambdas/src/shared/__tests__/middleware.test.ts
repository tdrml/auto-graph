import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';
import { withSQSHandler } from '../middleware.js';
import type { WorkItem } from '@auto-graph/core';
import type { HandlerContext } from '../types.js';

const baseEnv = {
  AWS_REGION: 'us-east-1',
  DYNAMODB_TABLE_PREFIX: 'test',
  SQS_QUEUE_URL_PREFIX: 'https://sqs.us-east-1.amazonaws.com/123',
  ECS_CLUSTER_ARN: 'arn:aws:ecs:us-east-1:123:cluster/test',
  ECS_SUBNETS: 'subnet-abc',
  ECS_SECURITY_GROUPS: 'sg-abc',
  GITHUB_TOKEN: 'ghp_test',
  GITHUB_ORG: 'test-org',
  ORCHESTRATION_REPO: 'test-repo',
  ANTHROPIC_API_KEY: 'sk-test',
  LOG_LEVEL: 'info' as const,
};

beforeEach(() => {
  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }
});

function makeRecord(body: unknown, messageId = 'msg-1', correlationId?: string): SQSRecord {
  return {
    messageId,
    receiptHandle: 'handle',
    body: JSON.stringify(body),
    attributes: {
      ApproximateReceiveCount: '1',
      SentTimestamp: '1000',
      SenderId: 'sender',
      ApproximateFirstReceiveTimestamp: '1000',
    },
    messageAttributes: correlationId
      ? {
          correlationId: {
            stringValue: correlationId,
            dataType: 'String',
          },
        }
      : {},
    md5OfBody: 'abc',
    eventSource: 'aws:sqs',
    eventSourceARN: 'arn:aws:sqs:us-east-1:123:queue',
    awsRegion: 'us-east-1',
  };
}

function makeEvent(records: SQSRecord[]): SQSEvent {
  return { Records: records };
}

describe('withSQSHandler', () => {
  it('parses each record and invokes the handler', async () => {
    const workItem: WorkItem = { type: 'GENERATE_OUTLINE', projectId: 'proj-1' };
    const record = makeRecord(workItem);
    const handler = vi.fn().mockResolvedValue(undefined);

    const sqsHandler = withSQSHandler(handler);
    await sqsHandler(makeEvent([record]), {} as never, () => {});

    expect(handler).toHaveBeenCalledOnce();
    const [calledWorkItem, calledCtx] = handler.mock.calls[0] as [WorkItem, HandlerContext];
    expect(calledWorkItem).toEqual(workItem);
    expect(calledCtx.correlationId).toBe('msg-1');
    expect(calledCtx.logger).toBeDefined();
    expect(calledCtx.config).toBeDefined();
  });

  it('uses correlationId from messageAttributes when present', async () => {
    const workItem: WorkItem = { type: 'PLAN_CHAPTERS', projectId: 'proj-2' };
    const record = makeRecord(workItem, 'msg-2', 'corr-xyz');
    const handler = vi.fn().mockResolvedValue(undefined);

    const sqsHandler = withSQSHandler(handler);
    await sqsHandler(makeEvent([record]), {} as never, () => {});

    const [, ctx] = handler.mock.calls[0] as [WorkItem, HandlerContext];
    expect(ctx.correlationId).toBe('corr-xyz');
  });

  it('processes multiple records in a batch', async () => {
    const records = [
      makeRecord({ type: 'GENERATE_OUTLINE', projectId: 'p1' }, 'msg-a'),
      makeRecord({ type: 'PLAN_CHAPTERS', projectId: 'p2' }, 'msg-b'),
    ];
    const handler = vi.fn().mockResolvedValue(undefined);

    const sqsHandler = withSQSHandler(handler);
    await sqsHandler(makeEvent(records), {} as never, () => {});

    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('does not throw when a record body is invalid JSON', async () => {
    const record: SQSRecord = {
      ...makeRecord({}),
      body: 'not-json',
    };
    const handler = vi.fn();

    const sqsHandler = withSQSHandler(handler);
    await expect(
      sqsHandler(makeEvent([record]), {} as never, () => {}),
    ).resolves.toBeUndefined();

    expect(handler).not.toHaveBeenCalled();
  });

  it('does not throw when handler throws, allowing other records to process', async () => {
    const records = [
      makeRecord({ type: 'GENERATE_OUTLINE', projectId: 'p1' }, 'msg-fail'),
      makeRecord({ type: 'PLAN_CHAPTERS', projectId: 'p2' }, 'msg-ok'),
    ];
    const handler = vi
      .fn()
      .mockRejectedValueOnce(new Error('handler boom'))
      .mockResolvedValueOnce(undefined);

    const sqsHandler = withSQSHandler(handler);
    await expect(
      sqsHandler(makeEvent(records), {} as never, () => {}),
    ).resolves.toBeUndefined();

    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('does not throw when handler throws a non-Error value', async () => {
    const record = makeRecord({ type: 'GENERATE_OUTLINE', projectId: 'p1' });
    const handler = vi.fn().mockRejectedValueOnce('string error');

    const sqsHandler = withSQSHandler(handler);
    await expect(
      sqsHandler(makeEvent([record]), {} as never, () => {}),
    ).resolves.toBeUndefined();
  });
});
