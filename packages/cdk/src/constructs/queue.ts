import { Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as sqs from 'aws-cdk-lib/aws-sqs';

export interface QueueConstructProps {
  prefix: string;
}

export class QueueConstruct extends Construct {
  public readonly workQueue: sqs.Queue;
  public readonly workDlq: sqs.Queue;

  constructor(scope: Construct, id: string, props: QueueConstructProps) {
    super(scope, id);

    const { prefix } = props;

    this.workDlq = new sqs.Queue(this, 'WorkDlq', {
      queueName: `${prefix}-work-dlq.fifo`,
      fifo: true,
    });

    this.workQueue = new sqs.Queue(this, 'WorkQueue', {
      queueName: `${prefix}-work-queue.fifo`,
      fifo: true,
      visibilityTimeout: Duration.seconds(900),
      contentBasedDeduplication: false,
      deadLetterQueue: {
        queue: this.workDlq,
        maxReceiveCount: 3,
      },
    });
  }
}
