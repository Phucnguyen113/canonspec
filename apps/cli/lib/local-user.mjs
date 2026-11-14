import { createHash } from 'node:crypto';
import pg from 'pg';

// The id of the single user of a local (screen-spec CLI) install. Must equal LOCAL_USER_ID in
// apps/web/src/lib/local-mode.ts (tests/local-user-id.test.mjs checks it).
export const LOCAL_USER_ID = 'local-user';

const BRIDGE_KEY_ID = 'local-bridge-key';

// Same hash as apps/web/src/lib/api-key.ts hashApiKey.
const hashApiKey = (key) => createHash('sha256').update(key, 'utf8').digest('hex');

/** Makes sure the local admin exists and the bridge key (from server.json) authenticates as it.
 * A key revoked from the UI is restored: the bridge has no other way in. */
export async function ensureLocalUserAndKey(databaseUrl, key) {
  // ssl: false wins over a PGSSLMODE in the launcher's environment (the server is on loopback).
  const client = new pg.Client({ connectionString: databaseUrl, ssl: false });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO "User" (id, name, role) VALUES ($1, 'Local', 'admin')
       ON CONFLICT (id) DO UPDATE SET role = 'admin'`,
      [LOCAL_USER_ID],
    );
    await client.query(
      `INSERT INTO "ApiKey" (id, "userId", name, "keyHash") VALUES ($1, $2, 'screen-spec bridge', $3)
       ON CONFLICT (id) DO UPDATE SET "userId" = $2, "keyHash" = $3, "revokedAt" = NULL`,
      [BRIDGE_KEY_ID, LOCAL_USER_ID, hashApiKey(key)],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}
