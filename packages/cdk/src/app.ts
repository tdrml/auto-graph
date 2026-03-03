import { App } from 'aws-cdk-lib';
import { AutoGraphStack } from './stacks/auto-graph-stack.js';

const app = new App();

const prefix =
  (app.node.tryGetContext('prefix') as string | undefined) ??
  process.env['PREFIX'] ??
  'auto-graph';

new AutoGraphStack(app, 'AutoGraphStack', {
  prefix,
  env: {
    account: process.env['CDK_DEFAULT_ACCOUNT'],
    region: process.env['CDK_DEFAULT_REGION'],
  },
});

app.synth();
