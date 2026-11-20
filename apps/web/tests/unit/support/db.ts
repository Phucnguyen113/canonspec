// Shared constants for the vitest core-unit harness (2026-08-27-mcp-write-tools, phase 2).
// Deliberately a SEPARATE database from both the app's own dev database (`canonspec`) and
// the Playwright MCP harness's (`canonspec_test`): this harness truncates content tables
// between tests, and a vitest globalSetup TRUNCATE mid-`test:mcp` run would 401 every request
// on that suite's shared server. Hard-coded literal (never derived from apps/web/.env), same
// posture as tests/mcp/fixtures.ts's TEST_DATABASE_URL.
//
// One database per checkout: every git worktree talks to the same Postgres server, and two
// worktrees running this suite at once would truncate each other's rows mid-test (random
// foreign-key errors and deadlocks), while a migration that exists only on one branch would
// leak into the other's database. So every name carries a short hash of the checkout's path
// (`prisma migrate deploy` in global-setup.ts creates the database on first run).
import { createHash } from 'node:crypto';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
const SUFFIX = `_${createHash('sha256').update(REPO_ROOT).digest('hex').slice(0, 8)}`;

/** `canonspec_<hash>_unit_test`; `unitTestDbName('scratch')` gives
 * `canonspec_scratch_<hash>_unit_test`. */
export function unitTestDbName(kind?: string): string {
  return `canonspec${kind ? `_${kind}` : ''}${SUFFIX}_unit_test`;
}

export function unitTestDbUrl(dbName: string): string {
  return `postgresql://canonspec:canonspec@localhost:5432/${dbName}?schema=public`;
}

export const UNIT_TEST_DATABASE_URL = unitTestDbUrl(unitTestDbName());

/** Hard guard: every destructive operation in this harness (migrate deploy, truncate) must
 * check this first -- same defensive posture as tests/mcp/fixtures.ts's assertTestDatabase,
 * against a different suffix so the two harnesses' databases can never be confused for each
 * other. */
export function assertUnitTestDatabase(databaseUrl: string): void {
  const dbName = new URL(databaseUrl).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_unit_test')) {
    throw new Error(
      `Refusing to run the vitest core-unit harness against database "${dbName}" -- ` +
        'it must end in "_unit_test". This guard exists so a config mistake can never point ' +
        'migrate/truncate at the real development database or the Playwright MCP harness\'s.',
    );
  }
}
