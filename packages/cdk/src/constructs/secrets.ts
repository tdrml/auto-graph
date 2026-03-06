import { Construct } from 'constructs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

export interface SecretsProps {
  prefix: string;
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
      `${props.prefix}/github-token`,
    );

    this.claudeOAuthToken = secretsmanager.Secret.fromSecretNameV2(
      this,
      'ClaudeOAuthToken',
      `${props.prefix}/claude-oauth-token`,
    );

    this.webhookSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      'WebhookSecret',
      `${props.prefix}/webhook-secret`,
    );
  }
}
