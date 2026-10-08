import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { UNIT_TEST_DATABASE_URL } from './tests/unit/support/db';

// Core-unit harness (2026-08-27-mcp-write-tools, phase 2) for apps/web/src/lib/spec-write/*.
// Deliberately separate from the Playwright configs (playwright.config.ts / .mcp.config.ts):
// those drive a real `next dev` server over HTTP; this one imports Server Action / core
// modules directly and exercises them against a real (but dedicated) Postgres database --
// no HTTP, no Next runtime. NOT wired into root `pnpm test`, which stays DB-less by design
// (see playwright.mcp.config.ts's header); run via `pnpm --filter web test:unit`, same
// explicit-invocation posture as `test:mcp`.
export default defineConfig({
  test: {
    globalSetup: './tests/unit/global-setup.ts',
    include: ['tests/unit/**/*.test.ts'],
    // Every test file shares one truncate-between-tests Postgres database (see
    // support/reset-db.ts) -- concurrent files would truncate out from under each other.
    fileParallelism: false,
    env: { DATABASE_URL: UNIT_TEST_DATABASE_URL },
  },
  resolve: {
    alias: {
      // See support/server-only-stub.ts's header for why this alias exists.
      'server-only': path.resolve(__dirname, 'tests/unit/support/server-only-stub.ts'),
      '@': path.resolve(__dirname, './src'),
    },
  },
});
