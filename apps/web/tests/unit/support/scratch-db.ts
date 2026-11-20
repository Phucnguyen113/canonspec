// A throwaway database on the unit-test server for tests that drop and rebuild the public
// schema, which must never happen to the main unit-test database (support/db.ts).
import { resetPublicSchema, withClient } from '../../../src/lib/instance-backup/db-checks';
import { assertUnitTestDatabase, unitTestDbName, unitTestDbUrl } from './db';

const SCRATCH_DB = unitTestDbName('scratch');
export const SCRATCH_URL = unitTestDbUrl(SCRATCH_DB);
const ADMIN_URL = 'postgresql://canonspec:canonspec@localhost:5432/postgres';

/** Drops the scratch database and, unless `drop`, creates it again empty. */
export async function recreateScratchDb(drop = false): Promise<void> {
  assertUnitTestDatabase(SCRATCH_URL);
  await withClient(ADMIN_URL, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
    if (!drop) await c.query(`CREATE DATABASE ${SCRATCH_DB}`);
  });
}

export async function resetScratchSchema(): Promise<void> {
  assertUnitTestDatabase(SCRATCH_URL);
  await withClient(SCRATCH_URL, resetPublicSchema);
}
