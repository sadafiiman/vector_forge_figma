import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 600_000,
    hookTimeout: 120_000,
    // The pipeline is CPU heavy; running the files in one worker keeps the
    // measurements stable.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
  },
});
