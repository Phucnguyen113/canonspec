// Shared constants for the vitest core-unit harness (2026-08-27-mcp-write-tools, phase 2).
// Deliberately a SEPARATE database from both the app's own dev database (`screenspec`) and
// the Playwright MCP harness's (`screenspec_test`): this harness truncates content tables
// between tests, and a vitest globalSetup TRUNCATE mid-`test:mcp` run would 401 every request
// on that suite's shared server. Hard-coded literal (never derived from apps/web/.env), same
// posture as tests/mcp/fixtures.ts's TEST_DATABASE_URL.
export const UNIT_TEST_DATABASE_URL = 'postgresql://screenspec:screenspec@localhost:5432/screenspec_unit_test?schema=public';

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
