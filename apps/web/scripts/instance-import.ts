// Instance restore (2026-10-08-instance-backup-restore-design): loads a backup made by
// `pnpm instance:export` into an EMPTY instance (fresh database, no uploads/).
//
// Usage (from the repo root, with apps/web/.env in place and the app stopped):
//   pnpm instance:import <archive.tar.gz>                          # restore into the empty target
//   pnpm instance:import <archive.tar.gz> --docker-container <name> # format 1 backups (pg_dump, older releases) only:
//                                                                  # run pg_restore inside the Postgres container
//   pnpm instance:import <archive.tar.gz> --force                  # target not empty: reset the DB schema,
//                                                                  # move the existing uploads/ aside (kept, not deleted)
//
// Run it INSTEAD of `prisma migrate deploy` on a new server; newer migrations are applied at the end.
// A relative archive path resolves from the directory pnpm was invoked in (the repo root when
// using the root alias), not apps/web.
// Never prints DATABASE_URL or any password. Use `docker ps` to find the container name.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadWebEnv, resolveFromInvocation } from '../src/lib/instance-backup/cli';
import { BackupError } from '../src/lib/instance-backup/errors';
import { POST_IMPORT_CHECKLIST, importInstance } from '../src/lib/instance-backup/import';
import { uploadsRoot } from '../src/lib/uploads-path';

const USAGE = `Usage: pnpm instance:import <archive.tar.gz> [--docker-container <name>] [--force]
  --docker-container <name>   format 1 backups only: run pg_restore inside this Postgres container (see \`docker ps\`)
  --force                     reset a non-empty target (existing uploads/ is moved aside, not deleted)`;

async function main() {
  try {
    let values: { 'docker-container'?: string; force?: boolean };
    let archive: string;
    try {
      const parsed = parseArgs({
        options: { 'docker-container': { type: 'string' }, force: { type: 'boolean' } },
        allowPositionals: true,
      });
      values = parsed.values;
      if (parsed.positionals.length !== 1) throw new Error('Expected exactly one archive file.');
      archive = parsed.positionals[0];
    } catch (err) {
      console.error(`${err instanceof Error ? err.message : err}\n\n${USAGE}`);
      process.exitCode = 1;
      return;
    }
    const webRoot = path.join(import.meta.dirname, '..');
    loadWebEnv(path.join(webRoot, '.env'));
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new BackupError('DATABASE_URL is not set. Put it in apps/web/.env and retry.');
    const container = values['docker-container'];
    const result = await importInstance({
      archive: resolveFromInvocation(archive),
      databaseUrl,
      uploadsRoot: uploadsRoot(),
      migrationsDir: path.join(webRoot, 'prisma', 'migrations'),
      webRoot,
      pg: container ? { mode: 'docker', container } : { mode: 'local' },
      force: values.force ?? false,
      log: (m) => console.log(m),
    });
    console.log('\nRestore finished.');
    if (result.rowCountWarnings.length > 0) {
      console.log('Row-count warnings:');
      for (const w of result.rowCountWarnings) console.log(`  ${w}`);
    }
    if (result.missingImages.length > 0) {
      console.log(`Designs without an image file (${result.missingImages.length}):`);
      for (const id of result.missingImages) console.log(`  ${id}`);
    }
    if (result.uploadsBackup) console.log(`Previous uploads were moved to: ${result.uploadsBackup}`);
    console.log('\nSau khi import, hãy làm tiếp:');
    for (const item of POST_IMPORT_CHECKLIST) console.log(`  - ${item}`);
  } catch (err) {
    console.error(err instanceof BackupError ? err.message : err);
    process.exitCode = 1;
  }
}

void main();
