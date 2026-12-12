import { defineWorkspace } from 'vitest/config';

export default defineWorkspace([
  {
    test: {
      name: 'unit',
      include: ['packages/*/test/unit/**/*.test.ts', 'apps/*/test/unit/**/*.test.ts'],
      environment: 'node',
    },
  },
  {
    test: {
      name: 'integration',
      include: ['packages/*/test/integration/**/*.test.ts', 'apps/*/test/integration/**/*.test.ts'],
      environment: 'node',
      // One MongoDB per file and real HTTP servers: run files one at a time for predictable timing.
      fileParallelism: false,
      testTimeout: 30_000,
      hookTimeout: 120_000,
    },
  },
]);
