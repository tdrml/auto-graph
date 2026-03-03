import { Construct } from 'constructs';
import * as ecr from 'aws-cdk-lib/aws-ecr';

export interface RegistryProps {
  prefix: string;
}

export class Registry extends Construct {
  public readonly workersRepository: ecr.Repository;

  constructor(scope: Construct, id: string, props: RegistryProps) {
    super(scope, id);

    this.workersRepository = new ecr.Repository(this, 'WorkersRepository', {
      repositoryName: `${props.prefix}-workers`,
    });

    this.workersRepository.addLifecycleRule({
      description: 'Keep only the last 10 images',
      maxImageCount: 10,
    });
  }
}
