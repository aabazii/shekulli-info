import { defineConfig } from 'vitest/config';

// Unit tests only. The smoke suite talks to the live site and has its own
// config (vitest.smoke.config.mjs) so `npm test` never touches production.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.mjs'],
    exclude: ['tests/smoke.test.mjs', 'tests/e2e/**', 'node_modules/**'],
    reporters: ['verbose'],
  },
});
