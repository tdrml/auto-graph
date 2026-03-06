import { App } from 'aws-cdk-lib';
import { AutoGraphStack } from './stacks/auto-graph-stack.js';

const app = new App();

const prefix =
  (app.node.tryGetContext('prefix') as string | undefined) ??
  process.env['PREFIX'] ??
  'auto-graph';

const githubOrg =
  (app.node.tryGetContext('githubOrg') as string | undefined) ??
  process.env['GITHUB_ORG'] ??
  'tdrml';

const orchestrationRepo =
  (app.node.tryGetContext('orchestrationRepo') as string | undefined) ??
  process.env['ORCHESTRATION_REPO'] ??
  'auto-graph-books';

new AutoGraphStack(app, 'AutoGraphStack', {
  prefix,
  githubOrg,
  orchestrationRepo,
  env: {
    account: process.env['CDK_DEFAULT_ACCOUNT'],
    region: process.env['CDK_DEFAULT_REGION'],
  },
});

app.synth();
