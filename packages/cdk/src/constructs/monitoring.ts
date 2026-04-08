import { Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cw_actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import type * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import type { ComputeCluster } from './compute.js';
import type { QueueConstruct } from './queue.js';

export interface MonitoringProps {
  prefix: string;
  queues: QueueConstruct;
  stateMachine: sfn.StateMachine;
  compute: ComputeCluster;
  projectsTable: dynamodb.ITable;
}

export class Monitoring extends Construct {
  public readonly alertsTopic: sns.Topic;

  constructor(scope: Construct, id: string, props: MonitoringProps) {
    super(scope, id);

    const { prefix, queues, stateMachine, compute, projectsTable } = props;

    // SNS topic for alert notifications
    this.alertsTopic = new sns.Topic(this, 'AlertsTopic', {
      topicName: `${prefix}-alerts`,
    });

    const snsAction = new cw_actions.SnsAction(this.alertsTopic);

    // DLQ alarm — fires when any messages land in the dead letter queue
    const dlqAlarm = new cloudwatch.Alarm(this, 'DlqAlarm', {
      alarmName: `${prefix}-dlq-messages`,
      metric: queues.dlq.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(5),
      }),
      threshold: 0,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    dlqAlarm.addAlarmAction(snsAction);

    // Alarm: Lambda error rate > 5% over 5 minutes (account-level aggregate)
    const lambdaErrors = new cloudwatch.Metric({
      namespace: 'AWS/Lambda',
      metricName: 'Errors',
      statistic: 'Sum',
      period: Duration.minutes(5),
    });
    const lambdaInvocations = new cloudwatch.Metric({
      namespace: 'AWS/Lambda',
      metricName: 'Invocations',
      statistic: 'Sum',
      period: Duration.minutes(5),
    });
    const lambdaErrorRate = new cloudwatch.MathExpression({
      expression: '(errors / invocations) * 100',
      usingMetrics: { errors: lambdaErrors, invocations: lambdaInvocations },
      period: Duration.minutes(5),
    });
    const lambdaErrorRateAlarm = new cloudwatch.Alarm(this, 'LambdaErrorRateAlarm', {
      alarmName: `${prefix}-lambda-error-rate`,
      metric: lambdaErrorRate,
      threshold: 5,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    lambdaErrorRateAlarm.addAlarmAction(snsAction);

    // Alarm: ECS task failure count > 3 in 15 minutes (custom metric published by handlers)
    const ecsTaskFailureAlarm = new cloudwatch.Alarm(this, 'EcsTaskFailureAlarm', {
      alarmName: `${prefix}-ecs-task-failures`,
      metric: new cloudwatch.Metric({
        namespace: 'AutoGraph',
        metricName: 'ECSTaskFailures',
        dimensionsMap: { ClusterName: compute.cluster.clusterName },
        statistic: 'Sum',
        period: Duration.minutes(15),
      }),
      threshold: 3,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    ecsTaskFailureAlarm.addAlarmAction(snsAction);

    // Alarm: Step Functions execution failure > 0
    const sfnFailureAlarm = new cloudwatch.Alarm(this, 'StateMachineFailureAlarm', {
      alarmName: `${prefix}-sfn-execution-failure`,
      metric: stateMachine.metricFailed({ period: Duration.minutes(5) }),
      threshold: 0,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    sfnFailureAlarm.addAlarmAction(snsAction);

    // CloudWatch operational dashboard
    const dashboard = new cloudwatch.Dashboard(this, 'OperationalDashboard', {
      dashboardName: `${prefix}-operations`,
    });

    dashboard.addWidgets(
      new cloudwatch.SingleValueWidget({
        title: 'Active Projects Count',
        metrics: [
          projectsTable.metric('ItemCount', {
            statistic: 'Average',
            period: Duration.hours(6),
            label: 'Active Projects',
          }),
        ],
        width: 6,
      }),
      new cloudwatch.GraphWidget({
        title: 'Lambda Invocations & Errors',
        left: [lambdaInvocations],
        right: [lambdaErrors],
        width: 18,
      }),
    );

    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'SQS Queue Depth (Work Queue)',
        left: [
          queues.queue.metricApproximateNumberOfMessagesVisible({
            period: Duration.minutes(5),
          }),
        ],
        width: 12,
      }),
      new cloudwatch.GraphWidget({
        title: 'SQS Queue Depth (DLQ)',
        left: [
          queues.dlq.metricApproximateNumberOfMessagesVisible({
            period: Duration.minutes(5),
          }),
        ],
        width: 12,
      }),
    );

    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Step Functions Executions',
        left: [stateMachine.metricStarted({ period: Duration.minutes(5) })],
        right: [stateMachine.metricFailed({ period: Duration.minutes(5) })],
        width: 12,
      }),
      new cloudwatch.GraphWidget({
        title: 'ECS Task Failures',
        left: [
          new cloudwatch.Metric({
            namespace: 'AutoGraph',
            metricName: 'ECSTaskFailures',
            dimensionsMap: { ClusterName: compute.cluster.clusterName },
            statistic: 'Sum',
            period: Duration.minutes(5),
          }),
        ],
        width: 12,
      }),
    );
  }
}
