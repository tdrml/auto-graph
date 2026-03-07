import { Duration, Fn, Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as sqs from 'aws-cdk-lib/aws-sqs';

export const MESSAGE_TYPES = [
  'bootstrap-project',
  'bootstrap-repo',
  'generate-outline',
  'plan-chapters',
  'create-issues',
  'trigger-chapter',
  'trigger-next-chapter',
  'reconcile',
  'review-chapter',
  'revise-chapter',
  'merge-chapter',
  'continuity-check',
  'final-review',
  'refine-issue',
  'edit-issue',
  'review-edit',
  'revise-edit',
  'merge-edit',
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];

const VISIBILITY_TIMEOUTS: Partial<Record<MessageType, number>> = {
  'create-issues': 660,
  reconcile: 120,
};

const DEFAULT_VISIBILITY_TIMEOUT = 90;

function toPascalCase(str: string): string {
  return str
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export interface QueueConstructProps {
  prefix: string;
}

export class QueueConstruct extends Construct {
  public readonly queues: Map<MessageType, sqs.Queue>;
  public readonly dlqs: Map<MessageType, sqs.Queue>;
  public readonly queueUrlPrefix: string;

  constructor(scope: Construct, id: string, props: QueueConstructProps) {
    super(scope, id);

    const { prefix } = props;

    this.queues = new Map();
    this.dlqs = new Map();

    for (const type of MESSAGE_TYPES) {
      const pascal = toPascalCase(type);

      const dlq = new sqs.Queue(this, `${pascal}Dlq`, {
        queueName: `${prefix}-${type}-dlq.fifo`,
        fifo: true,
      });

      const visibilityTimeout = VISIBILITY_TIMEOUTS[type] ?? DEFAULT_VISIBILITY_TIMEOUT;

      const queue = new sqs.Queue(this, `${pascal}Queue`, {
        queueName: `${prefix}-${type}.fifo`,
        fifo: true,
        visibilityTimeout: Duration.seconds(visibilityTimeout),
        contentBasedDeduplication: false,
        deadLetterQueue: {
          queue: dlq,
          maxReceiveCount: 3,
        },
      });

      this.queues.set(type, queue);
      this.dlqs.set(type, dlq);
    }

    // Build queue URL prefix: https://sqs.{region}.amazonaws.com/{account}/{prefix}
    // Lambda handlers derive the full queue URL: {prefix}-{type}.fifo
    const stack = Stack.of(this);
    this.queueUrlPrefix = Fn.join('', [
      'https://sqs.',
      stack.region,
      '.amazonaws.com/',
      stack.account,
      '/',
      prefix,
    ]);
  }
}
