import { defineConfig } from 'vitest/config';

// Live smoke tests against SITE_URL (default https://shekulli.info).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/smoke.test.mjs'],
    reporters: ['verbose'],
    testTimeout: 20_000,
  },
});
