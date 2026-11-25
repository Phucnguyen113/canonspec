// Vitest globalSetup for the core-unit harness (2026-08-27-mcp-write-tools, phase 2): sets
// DATABASE_URL to this checkout's own unit-test database (see support/db.ts) BEFORE anything imports the
// Prisma singleton (prisma.ts freezes the connection string at first import) and migrates it.
// Runs once, in the main process, before any test file's worker starts -- individual test
// files reset their own rows (see support/reset-db.ts) since fileParallelism:false means they
// never run concurrently against the shared DB.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { UNIT_TEST_DATABASE_URL, assertUnitTestDatabase } from './support/db';

const WEB_ROOT = path.join(__dirname, '..', '..');

export default async function globalSetup(): Promise<void> {
  assertUnitTestDatabase(UNIT_TEST_DATABASE_URL);
  process.env.DATABASE_URL = UNIT_TEST_DATABASE_URL;

  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: WEB_ROOT,
    env: { ...process.env, DATABASE_URL: UNIT_TEST_DATABASE_URL },
    stdio: 'inherit',
  });
}
