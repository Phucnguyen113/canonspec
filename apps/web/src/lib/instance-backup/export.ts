// Export flow (backup format 2): read every table in one database snapshot, then copy the design
// images, so every Design in the snapshot already has its file on disk; write manifest.json and
// pack. No Postgres client tools are needed, and the snapshot is consistent even with the app
// running (a row or image added after it is simply not in this backup).
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packDir } from './archive';
import { listDesigns, serverVersion, withClient } from './db-checks';
import { BackupError, step } from './errors';
import { copyAndHash, listImageFiles, missingDesignImages } from './images';
import { dumpTables } from './logical';
import { backupFileName, MANIFEST_FORMAT_VERSION, type ManifestV2 } from './manifest';

export type ExportOptions = {
  databaseUrl: string;
  uploadsRoot: string;
  outDir: string;
  now?: Date;
  log?: (m: string) => void;
};
export type ExportResult = { file: string; bytes: number; imageCount: number; warnings: string[] };

export async function exportInstance(o: ExportOptions): Promise<ExportResult> {
  const now = o.now ?? new Date();
  const log = o.log ?? (() => undefined);
  const url = o.databaseUrl;

  log('Export 1/7: checking the database');
  const server = await step('Export step 1 (check database)', () => withClient(url, serverVersion));

  log('Export 2/7: creating the staging directory');
  const staging = await step('Export step 2 (create staging directory)', () =>
    fs.mkdtemp(path.join(os.tmpdir(), 'screenspec-export-')),
  );
  try {
    log('Export 3/7: reading every table from one database snapshot');
    const { migrations, tables } = await step('Export step 3 (dump tables)', () =>
      withClient(url, (c) => dumpTables(c, path.join(staging, 'data'))),
    );

    log('Export 4/7: copying design images');
    const { files, uploads } = await step('Export step 4 (copy design images)', async () => {
      const found = await listImageFiles(o.uploadsRoot); // [] when uploadsRoot does not exist
      const dest = path.join(staging, 'uploads');
      await fs.mkdir(dest);
      return { files: found, uploads: await copyAndHash(o.uploadsRoot, dest, found) };
    });

    log('Export 5/7: checking every design has an image');
    const designs = await step('Export step 5 (check design images)', () => withClient(url, listDesigns));
    const screenOf = new Map(designs.map((d) => [d.id, d.screenId]));
    const warnings = missingDesignImages(designs, new Set(files)).map(
      (id) => `Design ${id} (screen ${screenOf.get(id)}) has no image file`,
    );
    for (const w of warnings) log(`  warning: ${w}`);

    log('Export 6/7: writing the manifest and packing the archive');
    const file = path.resolve(o.outDir, backupFileName(now));
    await step('Export step 6 (write archive)', async () => {
      const manifest: ManifestV2 = {
        formatVersion: MANIFEST_FORMAT_VERSION,
        createdAt: now.toISOString(),
        postgresServerVersion: server.full,
        migrations,
        tables,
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
    log(`Export 7/7: wrote ${file}`);
    return { file, bytes: size, imageCount: uploads.length, warnings };
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
