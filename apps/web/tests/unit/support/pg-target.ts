// Finds a way to run pg_dump/pg_restore for the instance-backup tests: a local install, else the
// dev Postgres docker container. Returns null (with one console.warn) when neither exists.
import { execFileSync } from 'node:child_process';
import type { PgTarget } from '../../../src/lib/instance-backup/pg-tools';

function runs(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let warned = false;

export function testPgTarget(): PgTarget | null {
  if (runs('pg_dump', ['--version'])) return { mode: 'local' };
  const container = process.env.INSTANCE_BACKUP_TEST_PG_CONTAINER ?? 'screen-spec-postgres-1';
  if (runs('docker', ['inspect', container])) return { mode: 'docker', container };
  if (!warned) {
    warned = true;
    console.warn(
      `instance-backup: no local pg_dump and docker container "${container}" not found; skipping pg tool tests`,
    );
  }
  return null;
}
