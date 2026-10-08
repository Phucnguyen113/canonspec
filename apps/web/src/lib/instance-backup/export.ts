// Export flow (spec "Luồng export" 1–8): dump the database first, then copy the design images,
// so every Design in the dump already has its file on disk; write manifest.json and pack.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packDir, sha256File } from './archive';
import { listDesigns, otherConnectionCount, serverVersion, snapshotStats, withClient } from './db-checks';
import { BackupError, step } from './errors';
import { copyAndHash, listImageFiles, missingDesignImages } from './images';
import { MANIFEST_FORMAT_VERSION, backupFileName, type Manifest } from './manifest';
import { assertPgToolVersion, parseDatabaseUrl, runPgDump, type PgTarget } from './pg-tools';

export type ExportOptions = {
  databaseUrl: string;
  uploadsRoot: string;
  outDir: string;
  pg: PgTarget;
  now?: Date;
  log?: (m: string) => void;
};
export type ExportResult = { file: string; bytes: number; imageCount: number; warnings: string[]; liveExport: boolean };

export async function exportInstance(o: ExportOptions): Promise<ExportResult> {
  const now = o.now ?? new Date();
  const log = o.log ?? (() => undefined);
  const url = o.databaseUrl;

  log('Export 1/8: checking the database and pg_dump version');
  const { conn, server, liveExport } = await step('Export step 1 (check database and pg_dump)', async () => {
    const parsed = parseDatabaseUrl(url);
    const info = await withClient(url, async (c) => ({
      server: await serverVersion(c),
      liveExport: (await otherConnectionCount(c)) > 0,
    }));
    await assertPgToolVersion(o.pg, 'pg_dump', info.server.major);
    return { conn: parsed, ...info };
  });

  log('Export 2/8: creating the staging directory');
  const staging = await step('Export step 2 (create staging directory)', () =>
    fs.mkdtemp(path.join(os.tmpdir(), 'screenspec-export-')),
  );
  try {
    log('Export 3/8: dumping the database');
    const dumpFile = path.join(staging, 'db.dump');
    const dbDump = await step('Export step 3 (pg_dump)', async () => {
      await runPgDump(o.pg, conn, dumpFile);
      return sha256File(dumpFile);
    });

    log('Export 4/8: reading applied migrations and row counts');
    const { migrations, rowCounts } = await step('Export step 4 (read migrations and row counts)', () =>
      withClient(url, snapshotStats),
    );

    log('Export 5/8: copying design images');
    const { files, uploads } = await step('Export step 5 (copy design images)', async () => {
      const found = await listImageFiles(o.uploadsRoot); // [] when uploadsRoot does not exist
      const dest = path.join(staging, 'uploads');
      await fs.mkdir(dest);
      return { files: found, uploads: await copyAndHash(o.uploadsRoot, dest, found) };
    });

    log('Export 6/8: checking every design has an image');
    const designs = await step('Export step 6 (check design images)', () => withClient(url, listDesigns));
    const screenOf = new Map(designs.map((d) => [d.id, d.screenId]));
    const warnings = missingDesignImages(designs, new Set(files)).map(
      (id) => `Design ${id} (screen ${screenOf.get(id)}) has no image file`,
    );
    for (const w of warnings) log(`  warning: ${w}`);

    log('Export 7/8: writing the manifest and packing the archive');
    const file = path.resolve(o.outDir, backupFileName(now));
    await step('Export step 7 (write archive)', async () => {
      const manifest: Manifest = {
        formatVersion: MANIFEST_FORMAT_VERSION,
        createdAt: now.toISOString(),
        postgresServerVersion: server.full,
        liveExport,
        migrations,
        rowCounts,
        dbDump,
        uploads,
        warnings,
      };
      await fs.writeFile(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      await fs.mkdir(o.outDir, { recursive: true });
      // Claim the name atomically so an existing backup is never overwritten. Owner-only: the
      // archive holds login and OAuth tokens. tar truncates the file and keeps its mode.
      await fs.writeFile(file, '', { flag: 'wx', mode: 0o600 }).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
        throw new BackupError(`${file} already exists. Move it away or wait a second, then retry.`);
      });
      try {
        await packDir(staging, file);
      } catch (err) {
        await fs.rm(file, { force: true });
        throw err;
      }
    });

    const { size } = await fs.stat(file);
    log(`Export 8/8: wrote ${file}`);
    return { file, bytes: size, imageCount: uploads.length, warnings, liveExport };
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
