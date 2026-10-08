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
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!u.username || !database) {
    throw new BackupError('DATABASE_URL must include a user and a database name. Fix DATABASE_URL and retry.');
  }
  const auth = u.password ? `${u.username}:${u.password}` : u.username;
  return {
    cleanUrl: `${u.protocol}//${auth}@${u.host}${u.pathname}`,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
  };
}

export function parsePgToolMajor(versionOutput: string): number {
  const m = /\(PostgreSQL\)\s+(\d+)/.exec(versionOutput);
  if (!m) throw new BackupError(`Could not read the Postgres tool version from: ${versionOutput.trim()}`);
  return Number(m[1]);
}

type Run = { stdout: string; stderr: string };

function run(cmd: string, args: string[], env?: Record<string, string>): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { maxBuffer: MAX_BUFFER, env: env ? { ...process.env, ...env } : process.env },
      (err, stdout, stderr) => {
        if (!err) return resolve({ stdout, stderr });
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          return reject(new BackupError(`\`${cmd}\` was not found on PATH. ${DOCKER_HINT}`));
        }
        const detail = String(stderr).trim() || err.message;
        if (cmd === 'docker' && /No such container/i.test(detail)) {
          return reject(new BackupError(`Docker container not found: ${detail}. List running containers with \`docker ps\`.`));
        }
        reject(new BackupError(`\`${cmd} ${args[0] ?? ''}\` failed: ${detail}`));
      },
    );
  });
}

export async function assertPgToolVersion(
  target: PgTarget,
  tool: 'pg_dump' | 'pg_restore',
  serverMajor: number,
): Promise<void> {
  const { stdout } =
    target.mode === 'docker'
      ? await run('docker', ['exec', target.container, tool, '--version'])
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
  await run('docker', ['exec', '-e', 'PGPASSWORD', container, ...args], { PGPASSWORD: conn.password });
}

export async function runPgDump(target: PgTarget, conn: DbConn, outFile: string): Promise<void> {
  if (target.mode === 'local') {
    await run('pg_dump', [...DUMP_FLAGS, '-f', outFile, `--dbname=${conn.cleanUrl}`]);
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

export async function runPgRestore(target: PgTarget, conn: DbConn, dumpFile: string): Promise<void> {
  if (target.mode === 'local') {
    await run('pg_restore', [...RESTORE_FLAGS, `--dbname=${conn.cleanUrl}`, dumpFile]);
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
