import { Stack, StackProps } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Database } from '../constructs/database.js';
import { Network } from '../constructs/network.js';
import { QueueConstruct } from '../constructs/queue.js';
import { Registry } from '../constructs/registry.js';

export interface AutoGraphStackProps extends StackProps {
  prefix: string;
}

export class AutoGraphStack extends Stack {
  public readonly network: Network;
  public readonly database: Database;
  public readonly queues: QueueConstruct;
  public readonly registry: Registry;

  constructor(scope: Construct, id: string, props: AutoGraphStackProps) {
    super(scope, id, props);

    const { prefix } = props;

    this.network = new Network(this, 'Network', { prefix });
    this.database = new Database(this, 'Database', { prefix });
    this.queues = new QueueConstruct(this, 'Queues', { prefix });
    this.registry = new Registry(this, 'Registry', { prefix });
  }
}
