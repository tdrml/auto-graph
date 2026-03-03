import { defineConfig } from 'vitest/config';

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
        test: {
          name: 'lambdas',
          root: './packages/lambdas',
          environment: 'node',
        },
      },
      {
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
