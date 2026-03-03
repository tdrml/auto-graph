import { Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import type * as lambda from 'aws-cdk-lib/aws-lambda';

export interface OrchestrationProps {
  prefix: string;
  reconcileFn: lambda.IFunction;
}

export class Orchestration extends Construct {
  public readonly stateMachine: sfn.StateMachine;

  constructor(scope: Construct, id: string, props: OrchestrationProps) {
    super(scope, id);

    const { prefix, reconcileFn } = props;

    const wait = new sfn.Wait(this, 'WaitBeforeCheck', {
      time: sfn.WaitTime.duration(Duration.seconds(30)),
    });

    const invokeReconcile = new tasks.LambdaInvoke(this, 'InvokeReconcile', {
      lambdaFunction: reconcileFn,
      resultSelector: { 'status.$': '$.Payload.status' },
      resultPath: '$.reconcileResult',
    });

    const succeed = new sfn.Succeed(this, 'TaskSucceeded');

    const fail = new sfn.Fail(this, 'TaskFailed', {
      error: 'ECSTaskFailed',
      cause: 'ECS task completed with failure status',
    });

    const choice = new sfn.Choice(this, 'CheckTaskStatus')
      .when(sfn.Condition.stringEquals('$.reconcileResult.status', 'RUNNING'), wait)
      .when(sfn.Condition.stringEquals('$.reconcileResult.status', 'SUCCEEDED'), succeed)
      .otherwise(fail);

    wait.next(invokeReconcile).next(choice);

    this.stateMachine = new sfn.StateMachine(this, 'EcsPoller', {
      stateMachineName: `${prefix}-ecs-poller`,
      definitionBody: sfn.DefinitionBody.fromChainable(wait),
      timeout: Duration.minutes(45),
    });
  }
}
