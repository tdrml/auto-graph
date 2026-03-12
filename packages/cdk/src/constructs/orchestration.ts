import { Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import type * as lambda from 'aws-cdk-lib/aws-lambda';

export interface OrchestrationProps {
  prefix: string;
  reconcileFn: lambda.IFunction;
  recoveryFn: lambda.IFunction;
}

export class Orchestration extends Construct {
  public readonly stateMachine: sfn.StateMachine;
  public readonly rateLimitWaiter: sfn.StateMachine;

  constructor(scope: Construct, id: string, props: OrchestrationProps) {
    super(scope, id);

    const { prefix, reconcileFn, recoveryFn } = props;

    // -----------------------------------------------------------------------
    // ECS poller state machine (existing)
    // -----------------------------------------------------------------------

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

    // -----------------------------------------------------------------------
    // Rate-limit circuit breaker — waiter state machine
    // -----------------------------------------------------------------------

    const waitForBackoff = new sfn.Wait(this, 'WaitForBackoff', {
      time: sfn.WaitTime.timestampPath('$.backoffUntil'),
    });

    const invokeRecovery = new tasks.LambdaInvoke(this, 'InvokeRecovery', {
      lambdaFunction: recoveryFn,
      resultSelector: { 'status.$': '$.Payload.status' },
      resultPath: '$.recoveryResult',
    });

    const recoveryDone = new sfn.Succeed(this, 'RecoveryDone');

    waitForBackoff.next(invokeRecovery).next(recoveryDone);

    this.rateLimitWaiter = new sfn.StateMachine(this, 'RateLimitWaiter', {
      stateMachineName: `${prefix}-rate-limit-waiter`,
      definitionBody: sfn.DefinitionBody.fromChainable(waitForBackoff),
      timeout: Duration.hours(72),
    });
  }
}
