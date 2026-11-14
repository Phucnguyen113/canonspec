import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { homePaths } from '../lib/paths.mjs';
import { startPostgres } from '../lib/postgres.mjs';

const tmpHome = () => mkdtempSync(join(tmpdir(), 'ss-pg-'));

test('fresh init, then restart reuses the data dir', async () => {
  const paths = homePaths(tmpHome());
  const first = await startPostgres(paths);
  try {
    assert.match(first.databaseUrl, /^postgresql:\/\/screenspec:.*@127\.0\.0\.1:\d+\/screenspec$/);
  } finally {
    await first.stop();
  }
  assert.ok(existsSync(join(paths.pgData, 'PG_VERSION')));
  const t = Date.now();
  const second = await startPostgres(paths);
  try {
    assert.ok(Date.now() - t < 3000, `restart took ${Date.now() - t} ms`);
  } finally {
    await second.stop();
  }
});

test('recovers from a stale postmaster.pid', async () => {
  const paths = homePaths(tmpHome());
  const first = await startPostgres(paths);
  const pid = Number(readFileSync(join(paths.pgData, 'postmaster.pid'), 'utf8').split('\n')[0]);
  let second;
  try {
    process.kill(pid, 'SIGKILL');
    assert.ok(existsSync(join(paths.pgData, 'postmaster.pid')));
    second = await startPostgres(paths);
    assert.ok(second.port);
  } finally {
    if (second) await second.stop();
    else await first.stop().catch(() => {});
  }
});

test('listens on 127.0.0.1 only: ::1 is refused and there is no unix socket', async () => {
  const paths = homePaths(tmpHome());
  const server = await startPostgres(paths);
  try {
    const code = await new Promise((resolve) => {
      const sock = connect({ host: '::1', port: server.port });
      sock.once('connect', () => { sock.destroy(); resolve('connected'); });
      sock.once('error', (e) => resolve(e.code));
    });
    assert.ok(['ECONNREFUSED', 'EADDRNOTAVAIL'].includes(code), `::1 gave ${code}`);
    const { readdirSync } = await import('node:fs');
    assert.deepEqual(readdirSync('/tmp').filter((n) => n === `.s.PGSQL.${server.port}`), []);
  } finally {
    await server.stop();
  }
});
