import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { UNIT_TEST_DATABASE_URL } from './tests/unit/support/db';

// Render harness for HTML designs: tests that drive the real renderer container (apps/renderer,
// `docker compose up -d renderer`) over WebSocket. Same Postgres posture as the core-unit harness
// (vitest.config.ts) so render tests that also write designs can reuse its database and helpers.
// Some tests fetch from the allowlisted CDNs (Tailwind, Google Fonts), so they need the Internet.
// Not wired into root `pnpm test`; run via `pnpm test:render`, like `test:mcp`.
export default defineConfig({
  test: {
    globalSetup: ['./tests/unit/global-setup.ts', './tests/render/global-setup.ts'],
    include: ['tests/render/**/*.test.ts'],
    // One shared database and one renderer that takes one connection at a time.
    fileParallelism: false,
    testTimeout: 60_000,
    env: { DATABASE_URL: UNIT_TEST_DATABASE_URL },
  },
  resolve: {
    alias: {
      'server-only': path.resolve(__dirname, 'tests/unit/support/server-only-stub.ts'),
      '@': path.resolve(__dirname, './src'),
    },
  },
});
