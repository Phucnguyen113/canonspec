import { afterEach, describe, expect, it } from 'vitest';
import { BackupError } from '@/lib/instance-backup/errors';
import {
  backupFileName,
  diffRowCounts,
  findUnknownMigrations,
  parseManifest,
  type Manifest,
} from '@/lib/instance-backup/manifest';
import { uploadsRoot } from '@/lib/uploads-path';

const valid: Manifest = {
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

describe('manifest', () => {
  it('names the archive in UTC', () => {
    expect(backupFileName(new Date('2026-10-08T06:05:09Z'))).toBe('screenspec-backup-20261008-060509.tar.gz');
  });
  it('rejects an unknown formatVersion', () => {
    expect(() => parseManifest(JSON.stringify({ ...valid, formatVersion: 2 }))).toThrow(BackupError);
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
