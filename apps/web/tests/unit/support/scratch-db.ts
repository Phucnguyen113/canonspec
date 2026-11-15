// A throwaway database on the unit-test server for tests that drop and rebuild the public
// schema, which must never happen to the shared `screenspec_unit_test` database.
import { resetPublicSchema, withClient } from '../../../src/lib/instance-backup/db-checks';
import { assertUnitTestDatabase } from './db';

const SCRATCH_DB = 'screenspec_scratch_unit_test';
export const SCRATCH_URL = `postgresql://screenspec:screenspec@localhost:5432/${SCRATCH_DB}?schema=public`;
const ADMIN_URL = 'postgresql://screenspec:screenspec@localhost:5432/postgres';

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
