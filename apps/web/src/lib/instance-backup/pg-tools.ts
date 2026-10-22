// Runs pg_dump / pg_restore either locally or inside the Postgres docker container. Always
// execFile with argument arrays; the password only ever travels in the child's environment.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { BackupError } from './errors';

export type PgTarget = { mode: 'local' } | { mode: 'docker'; container: string };
export type DbConn = { cleanUrl: string; user: string; password: string; database: string };

const MAX_BUFFER = 64 * 1024 * 1024;
const DOCKER_HINT = 'Pass --docker-container <name> to run the Postgres tools inside the container (see `docker ps`).';

export function parseDatabaseUrl(url: string): DbConn {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BackupError('DATABASE_URL is not a valid URL. Fix DATABASE_URL and retry.');
  }
  let database: string;
  let user: string;
  let password: string;
  try {
    database = decodeURIComponent(u.pathname.replace(/^\//, ''));
    user = decodeURIComponent(u.username);
    password = decodeURIComponent(u.password);
  } catch {
    throw new BackupError('DATABASE_URL contains a malformed percent-escape. Fix DATABASE_URL and retry.');
  }
  if (!user || !database) {
    throw new BackupError('DATABASE_URL must include a user and a database name. Fix DATABASE_URL and retry.');
  }
  const auth = u.password ? `${u.username}:${u.password}` : u.username;
  return {
    cleanUrl: `${u.protocol}//${auth}@${u.host}${u.pathname}`,
    user,
    password,
    database,
  };
}

export function parsePgToolMajor(versionOutput: string): number {
  const m = /\(PostgreSQL\)\s+(\d+)/.exec(versionOutput);
  if (!m) throw new BackupError(`Could not read the Postgres tool version from: ${versionOutput.trim()}`);
  return Number(m[1]);
}

type Run = { stdout: string; stderr: string };

/** Builds the operator-facing failure. Never uses err.message: execFile puts the full command
 * line in it, and a local-mode URL argument could carry credentials. */
export function formatToolFailure(
  label: string,
  err: { code?: unknown; signal?: unknown },
  stderr: string,
): BackupError {
  if (err.code === 'ENOENT') {
    return label === 'docker'
      ? new BackupError('`docker` was not found on PATH. Install Docker or fix PATH, then retry.')
      : new BackupError(`\`${label}\` was not found on PATH. ${DOCKER_HINT}`);
  }
  const text = stderr.trim();
  if (label === 'docker' && /No such container/i.test(text)) {
    return new BackupError(`Docker container not found: ${text}. List running containers with \`docker ps\`.`);
  }
  const detail = text || (err.signal ? `killed by signal ${String(err.signal)}` : `exit code ${String(err.code)}`);
  return new BackupError(`\`${label}\` failed: ${detail}`);
}

/** `label` names the tool in errors (pg_dump even when it runs via docker exec). */
function run(cmd: string, args: string[], env?: Record<string, string>, label = cmd): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { maxBuffer: MAX_BUFFER, env: env ? { ...process.env, ...env } : process.env },
      (err, stdout, stderr) => {
        if (!err) return resolve({ stdout, stderr });
        reject(formatToolFailure(label, err as NodeJS.ErrnoException, String(stderr)));
      },
    );
  });
}

/** The connection URL without its password; the password travels in PGPASSWORD instead. */
export function passwordlessUrl(cleanUrl: string): string {
  const u = new URL(cleanUrl);
  u.password = '';
  return u.toString();
}

export async function assertPgToolVersion(
  target: PgTarget,
  tool: 'pg_dump' | 'pg_restore',
  serverMajor: number,
): Promise<void> {
  const { stdout } =
    target.mode === 'docker'
      ? await run('docker', ['exec', target.container, tool, '--version'], undefined, tool)
      : await run(tool, ['--version']);
  const major = parsePgToolMajor(stdout);
  if (major < serverMajor) {
    throw new BackupError(
      `${tool} is version ${major} but the server is version ${serverMajor}; it cannot work with a newer server. ` +
        DOCKER_HINT,
    );
  }
}

const DUMP_FLAGS = ['-Fc', '--no-owner', '--no-acl'];
const RESTORE_FLAGS = ['--no-owner', '--no-acl', '--single-transaction', '--exit-on-error'];

function dockerPath(): string {
  return `/tmp/screenspec-${crypto.randomUUID()}.dump`;
}

async function dockerExec(container: string, conn: DbConn, args: string[]): Promise<void> {
  await run('docker', ['exec', '-e', 'PGPASSWORD', container, ...args], { PGPASSWORD: conn.password }, args[0]);
}

export async function runPgDump(target: PgTarget, conn: DbConn, outFile: string): Promise<void> {
  if (target.mode === 'local') {
    await run('pg_dump', [...DUMP_FLAGS, '-f', outFile, `--dbname=${passwordlessUrl(conn.cleanUrl)}`], { PGPASSWORD: conn.password });
    return;
  }
  const inner = dockerPath();
  try {
    await dockerExec(target.container, conn, ['pg_dump', ...DUMP_FLAGS, '-U', conn.user, '-d', conn.database, '-f', inner]);
    await run('docker', ['cp', `${target.container}:${inner}`, outFile]);
  } finally {
    await run('docker', ['exec', target.container, 'rm', '-f', inner]).catch(() => undefined);
  }
}

/** Reads the dump's table of contents (`pg_restore --list`), so a dump this pg_restore cannot
 * read (corrupt, or made by a newer pg_dump) fails before the target is touched. */
export async function assertDumpReadable(
  target: PgTarget,
  conn: DbConn,
  dumpFile: string,
  sourceServerVersion?: string,
): Promise<void> {
  const madeBy = sourceServerVersion ? ` (the backup was made from PostgreSQL ${sourceServerVersion})` : '';
  const unreadable = (err: unknown): never => {
    throw new BackupError(
      `pg_restore cannot read db.dump (${err instanceof Error ? err.message : String(err)}). Nothing was changed. ` +
        `Use a pg_restore at least as new as the pg_dump that made the backup${madeBy}, then retry.`,
    );
  };
  if (target.mode === 'local') {
    await run('pg_restore', ['--list', dumpFile]).catch(unreadable);
    return;
  }
  const inner = dockerPath();
  try {
    await run('docker', ['cp', dumpFile, `${target.container}:${inner}`]);
    await dockerExec(target.container, conn, ['pg_restore', '--list', inner]).catch(unreadable);
  } finally {
    await run('docker', ['exec', target.container, 'rm', '-f', inner]).catch(() => undefined);
  }
}

export async function runPgRestore(target: PgTarget, conn: DbConn, dumpFile: string): Promise<void> {
  if (target.mode === 'local') {
    await run('pg_restore', [...RESTORE_FLAGS, `--dbname=${passwordlessUrl(conn.cleanUrl)}`, dumpFile], { PGPASSWORD: conn.password });
    return;
  }
  const inner = dockerPath();
  try {
    await run('docker', ['cp', dumpFile, `${target.container}:${inner}`]);
    await dockerExec(target.container, conn, ['pg_restore', ...RESTORE_FLAGS, '-U', conn.user, '-d', conn.database, inner]);
  } finally {
    await run('docker', ['exec', target.container, 'rm', '-f', inner]).catch(() => undefined);
  }
}
