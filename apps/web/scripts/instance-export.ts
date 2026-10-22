// Instance backup (2026-10-08-instance-backup-restore-design): writes one
// screenspec-backup-YYYYMMDD-HHmmss.tar.gz holding the database dump and every design image.
//
// Usage (from the repo root, with apps/web/.env in place):
//   pnpm instance:export                                          # archive goes to the directory pnpm was run from
//   pnpm instance:export --out /backups                           # archive goes to /backups
//
// Relative paths resolve from the directory pnpm was invoked in (the repo root when using the
// root alias), not apps/web.
//   pnpm instance:export --docker-container <name>                # run pg_dump inside the Postgres container
//
// Stop the app first for an exact snapshot; a running app can add rows or images mid-export.
// Never prints DATABASE_URL or any password. Use `docker ps` to find the container name.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadWebEnv, resolveFromInvocation } from '../src/lib/instance-backup/cli';
import { BackupError } from '../src/lib/instance-backup/errors';
import { exportInstance } from '../src/lib/instance-backup/export';
import { uploadsRoot } from '../src/lib/uploads-path';

const USAGE = `Usage: pnpm instance:export [--out <dir>] [--docker-container <name>]
  --out <dir>                 directory for the archive (default: the directory pnpm was run from)
  --docker-container <name>   run pg_dump inside this Postgres container (see \`docker ps\`)`;

async function main() {
  try {
    let values: { out?: string; 'docker-container'?: string };
    try {
      const parsed = parseArgs({
        options: { out: { type: 'string' }, 'docker-container': { type: 'string' } },
        allowPositionals: false,
      });
      values = parsed.values;
    } catch (err) {
      console.error(`${err instanceof Error ? err.message : err}\n\n${USAGE}`);
      process.exitCode = 1;
      return;
    }
    loadWebEnv(path.join(import.meta.dirname, '..', '.env'));
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new BackupError('DATABASE_URL is not set. Put it in apps/web/.env and retry.');
    const container = values['docker-container'];
    const result = await exportInstance({
      databaseUrl,
      uploadsRoot: uploadsRoot(),
      outDir: resolveFromInvocation(values.out),
      pg: container ? { mode: 'docker', container } : { mode: 'local' },
      log: (m) => console.log(m),
    });
    console.log(`\nBackup written: ${result.file}`);
    console.log(`Size: ${(result.bytes / 1024 / 1024).toFixed(1)} MB`);
    console.log(`Design images: ${result.imageCount}`);
    if (result.warnings.length > 0) {
      console.log('Warnings:');
      for (const w of result.warnings) console.log(`  ${w}`);
    }
    if (result.liveExport) {
      console.log(
        '\nNote: the app was running during this export, so images or rows written while it ran may be missing. Stop the app first for an exact snapshot.',
      );
    }
  } catch (err) {
    console.error(err instanceof BackupError ? err.message : err);
    process.exitCode = 1;
  }
}

void main();
