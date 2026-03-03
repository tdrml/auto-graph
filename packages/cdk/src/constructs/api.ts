import { Construct } from 'constructs';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as lambda from 'aws-cdk-lib/aws-lambda';

export interface ApiProps {
  prefix: string;
  webhookHandler: lambda.IFunction;
}

export class AutoGraphApi extends Construct {
  public readonly httpApi: apigatewayv2.HttpApi;

  constructor(scope: Construct, id: string, props: ApiProps) {
    super(scope, id);

    this.httpApi = new apigatewayv2.HttpApi(this, 'WebhookApi', {
      apiName: `${props.prefix}-webhook-api`,
    });

    this.httpApi.addRoutes({
      path: '/webhook',
      methods: [apigatewayv2.HttpMethod.POST],
      integration: new HttpLambdaIntegration('WebhookIntegration', props.webhookHandler),
    });
  }
}
