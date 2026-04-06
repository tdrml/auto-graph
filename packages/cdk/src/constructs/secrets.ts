import { Construct } from 'constructs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

export interface SecretsProps {
  githubTokenSecretName: string;
  claudeOAuthSecretName: string;
  webhookSecretName: string;
}

export class Secrets extends Construct {
  public readonly githubToken: secretsmanager.ISecret;
  public readonly claudeOAuthToken: secretsmanager.ISecret;
  public readonly webhookSecret: secretsmanager.ISecret;

  constructor(scope: Construct, id: string, props: SecretsProps) {
    super(scope, id);

    this.githubToken = secretsmanager.Secret.fromSecretNameV2(
      this,
      'GitHubToken',
      props.githubTokenSecretName,
    );

    this.claudeOAuthToken = secretsmanager.Secret.fromSecretNameV2(
      this,
      'ClaudeOAuthToken',
      props.claudeOAuthSecretName,
    );

    this.webhookSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      'WebhookSecret',
      props.webhookSecretName,
    );
  }
}
