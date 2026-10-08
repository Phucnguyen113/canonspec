import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { TEST_BASE_URL, TEST_DATABASE_URL, TEST_PORT } from './tests/mcp/fixtures';

// Separate config from playwright.config.ts on purpose (see phase-03's Test Harness design):
// the default config deliberately has no webServer/baseURL/DB so root `pnpm test` stays
// DB-less. This one owns the opposite posture -- a real Postgres-backed `next dev` server,
// single worker, serial execution (shared DB fixtures across the whole file).
export default defineConfig({
  testDir: './tests/mcp',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  globalSetup: path.join(__dirname, 'tests/mcp/global-setup.ts'),
  globalTeardown: path.join(__dirname, 'tests/mcp/global-teardown.ts'),
  timeout: 30_000,
  use: { baseURL: TEST_BASE_URL },
  webServer: {
    command: 'pnpm exec next dev',
    url: TEST_BASE_URL,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      // Every value below is test-only and gitignored (never sourced from apps/web/.env) --
      // see fixtures.ts for why DATABASE_URL is a hard-coded literal rather than derived.
      DATABASE_URL: TEST_DATABASE_URL,
      PORT: String(TEST_PORT),
      NEXTAUTH_URL: TEST_BASE_URL,
      NEXTAUTH_SECRET: 'EKXVwUJRWv131IQu5dp4/ueT7j0jtGU5+NBnRmI07Nc=',
      FIGMA_TOKEN_ENCRYPTION_KEY: 'FpSWVgfgb7N0eAPNHc/09UHvNcVkLBD5DGO4HOnT/Rk=',
      GITHUB_CLIENT_ID: '',
      GITHUB_CLIENT_SECRET: '',
      // The "denied" fixture user is seeded deactivated (tests/mcp/global-setup.ts) to prove a
      // real key of a user removed from the org gets the same uniform 401.
      ADMIN_GITHUB_LOGINS: '',
      ALLOW_DEV_AUTH_FALLBACK: '',
    },
  },
});
