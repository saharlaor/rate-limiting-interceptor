import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    include: ['test/quota.e2e-spec.ts'],
    hookTimeout: 20_000,
    testTimeout: 30_000,
  },
});
