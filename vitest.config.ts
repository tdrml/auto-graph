import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'core',
          root: './packages/core',
          environment: 'node',
        },
      },
      {
        resolve: {
          alias: {
            '@auto-graph/core': resolve('./packages/core/src/index.ts'),
          },
        },
        test: {
          name: 'lambdas',
          root: './packages/lambdas',
          environment: 'node',
        },
      },
      {
        resolve: {
          alias: {
            '@auto-graph/core': resolve('./packages/core/src/index.ts'),
          },
        },
        test: {
          name: 'worker',
          root: './packages/worker',
          environment: 'node',
        },
      },
      {
        test: {
          name: 'cdk',
          root: './packages/cdk',
          environment: 'node',
        },
      },
    ],
  },
});
