import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import pg from 'pg';
import { homePaths } from '../lib/paths.mjs';
import { startPostgres } from '../lib/postgres.mjs';
import { migrate, NewerDatabaseError } from '../lib/migrate.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '../../web');
const REPO_MIGRATIONS = join(WEB, 'prisma/migrations');
// Prisma's own script, run with node: pnpm is a .cmd on Windows, which Node does not spawn.
const PRISMA = join(dirname(createRequire(join(WEB, 'package.json')).resolve('prisma/package.json')), 'build/index.js');
const count = readdirSync(REPO_MIGRATIONS).filter((n) => statSync(join(REPO_MIGRATIONS, n)).isDirectory()).length;

let server;
before(async () => {
  server = await startPostgres(homePaths(mkdtempSync(join(tmpdir(), 'ss-mig-'))), { password: 'migrate-test' });
});
after(async () => {
  if (server) await server.stop();
});

test('applies every repo migration and prisma agrees it is up to date', async () => {
  const { applied } = await migrate(server.databaseUrl, REPO_MIGRATIONS);
  assert.equal(applied.length, count);
  const out = execFileSync(process.execPath, [PRISMA, 'migrate', 'status'], {
    cwd: WEB,
    env: { ...process.env, DATABASE_URL: server.databaseUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString();
  assert.match(out, /Database schema is up to date/);
});

test('second run applies nothing', async () => {
  const { applied } = await migrate(server.databaseUrl, REPO_MIGRATIONS);
  assert.deepEqual(applied, []);
});

test('refuses a database with a migration this package lacks', async () => {
  const client = new pg.Client({ connectionString: server.databaseUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count)
       VALUES ('future-id', 'x', '29990101000000_future', now(), 1)`,
    );
  } finally {
    await client.end();
  }
  await assert.rejects(migrate(server.databaseUrl, REPO_MIGRATIONS), (e) => {
    assert.ok(e instanceof NewerDatabaseError);
    assert.equal(e.message, 'This data was created by a newer canonspec. Run: canonspec upgrade');
    return true;
  });
});
