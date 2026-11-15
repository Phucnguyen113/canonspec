import { afterEach, describe, expect, it } from 'vitest';
import { BackupError } from '@/lib/instance-backup/errors';
import {
  backupFileName,
  diffRowCounts,
  findUnknownMigrations,
  parseManifest,
  type ManifestV1,
  type ManifestV2,
} from '@/lib/instance-backup/manifest';
import { uploadsRoot } from '@/lib/uploads-path';

const valid: ManifestV1 = {
  formatVersion: 1,
  createdAt: '2026-10-08T06:05:09.000Z',
  postgresServerVersion: '16.4',
  liveExport: false,
  migrations: ['20260101000000_init'],
  rowCounts: { Screen: 1 },
  dbDump: { sha256: 'a'.repeat(64), bytes: 1234 },
  uploads: [{ path: 'uploads/s1/d1.png', sha256: 'b'.repeat(64), bytes: 99 }],
  warnings: [],
};

const validV2: ManifestV2 = {
  formatVersion: 2,
  createdAt: '2026-11-15T06:05:09.000Z',
  postgresServerVersion: '18.1',
  migrations: ['20260101000000_init'],
  tables: [
    { name: 'Project', columns: ['id', 'name'], rows: 1, file: 'data/Project.copy', sha256: 'c'.repeat(64), bytes: 20 },
  ],
  uploads: [{ path: 'uploads/s1/d1.png', sha256: 'b'.repeat(64), bytes: 99 }],
  warnings: [],
};

const withTableFile = (file: string) =>
  JSON.stringify({ ...validV2, tables: [{ ...validV2.tables[0], file }] });

describe('manifest', () => {
  it('names the archive in UTC', () => {
    expect(backupFileName(new Date('2026-10-08T06:05:09Z'))).toBe('screenspec-backup-20261008-060509.tar.gz');
  });
  it('parses a format 2 manifest', () => {
    expect(parseManifest(JSON.stringify(validV2))).toEqual(validV2);
  });
  it('rejects formatVersion 3 naming versions 1 and 2', () => {
    expect(() => parseManifest(JSON.stringify({ ...validV2, formatVersion: 3 }))).toThrow(
      new BackupError(
        'Unsupported backup formatVersion 3: this tool supports versions 1 and 2. Use a matching Screen-Spec release to import it.',
      ),
    );
  });
  it('rejects a table file outside data/<name>.copy', () => {
    for (const file of ['../x', 'data/Other.copy', 'data/Project.copy/../../x', '/data/Project.copy', 'Project.copy']) {
      expect(() => parseManifest(withTableFile(file)), file).toThrow(BackupError);
    }
  });
  it('rejects a table name that is not a plain file name', () => {
    for (const name of ['../x', 'a/b', 'a\\b', '.', '..', '']) {
      const json = JSON.stringify({ ...validV2, tables: [{ ...validV2.tables[0], name, file: `data/${name}.copy` }] });
      expect(() => parseManifest(json), name).toThrow(BackupError);
    }
  });
  it('rejects invalid JSON with a BackupError', () => {
    expect(() => parseManifest('{')).toThrow(BackupError);
  });
  it('rejects a structurally invalid manifest with a BackupError', () => {
    expect(() => parseManifest(JSON.stringify({ formatVersion: 1 }))).toThrow(BackupError);
  });
  it('round-trips a valid manifest', () => {
    expect(parseManifest(JSON.stringify(valid))).toEqual(valid);
  });
  it('lists backup migrations the code does not have', () => {
    expect(findUnknownMigrations(['a', 'b', 'c'], ['a', 'b'])).toEqual(['c']);
    expect(findUnknownMigrations(['a'], ['a', 'b'])).toEqual([]); // newer code is fine
  });
  it('diffs row counts both ways', () => {
    expect(diffRowCounts({ A: 1, B: 2, C: 3 }, { A: 1, B: 5, D: 0 })).toEqual([
      { table: 'B', expected: 2, actual: 5 },
      { table: 'C', expected: 3, actual: null },
      { table: 'D', expected: null, actual: 0 },
    ]);
  });
});

describe('uploadsRoot', () => {
  const prev = process.env.UPLOADS_DIR;
  afterEach(() => {
    if (prev === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = prev;
  });
  it('honours UPLOADS_DIR', () => {
    process.env.UPLOADS_DIR = '/tmp/some-uploads';
    expect(uploadsRoot()).toBe('/tmp/some-uploads');
  });
});
