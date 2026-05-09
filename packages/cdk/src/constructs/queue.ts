import { Duration } from 'aws-cdk-lib';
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
  'continuity-audit',
  'continuity-fix',
  'final-review',
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];

export interface QueueConstructProps {
  prefix: string;
}

export class QueueConstruct extends Construct {
  public readonly queue: sqs.Queue;
  public readonly dlq: sqs.Queue;

  constructor(scope: Construct, id: string, props: QueueConstructProps) {
    super(scope, id);

    const { prefix } = props;

    this.dlq = new sqs.Queue(this, 'WorkDlq', {
      queueName: `${prefix}-work-dlq.fifo`,
      fifo: true,
    });

    // Use the maximum visibility timeout across all handler types (660s from
    // create-issues) so that no handler times out before the message becomes
    // visible again for retry.
    this.queue = new sqs.Queue(this, 'WorkQueue', {
      queueName: `${prefix}-work.fifo`,
      fifo: true,
      visibilityTimeout: Duration.seconds(660),
      contentBasedDeduplication: false,
      deadLetterQueue: {
        queue: this.dlq,
        maxReceiveCount: 3,
      },
    });
  }
}
