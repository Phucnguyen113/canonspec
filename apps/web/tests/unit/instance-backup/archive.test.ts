import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertSafeEntryPath,
  packDir,
  sha256File,
  unpackArchive,
} from '../../../src/lib/instance-backup/archive';
import { BackupError } from '../../../src/lib/instance-backup/errors';

const run = promisify(execFile);

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

describe('assertSafeEntryPath', () => {
  it.each([
    '../x',
    'uploads/../../x',
    '/etc/passwd',
    'uploads/a\\..\\b',
    '',
    'a\0b',
    'C:/x',
    'C:\\x',
  ])('rejects %j', (p) => {
    expect(() => assertSafeEntryPath(p)).toThrow(BackupError);
  });

  it.each(['manifest.json', './db.dump', 'uploads/s1/d1.png', './', 'uploads/', 'a..b/c'])(
    'accepts %s',
    (p) => {
      expect(() => assertSafeEntryPath(p)).not.toThrow();
    },
  );
});

describe('archive pack/unpack', () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'archive-test-'));
  });
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('sha256File returns digest and byte count', async () => {
    const f = path.join(tmp, 'f.txt');
    await fs.writeFile(f, 'abc');
    expect(await sha256File(f)).toEqual({
      sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      bytes: 3,
    });
  });

  it('round-trips files and hashes', async () => {
    const src = path.join(tmp, 'src');
    await fs.mkdir(path.join(src, 'uploads', 's1'), { recursive: true });
    await fs.writeFile(path.join(src, 'manifest.json'), '{"a":1}');
    await fs.writeFile(path.join(src, 'uploads', 's1', 'd1.png'), Buffer.from([1, 2, 3, 4]));
    const archive = path.join(tmp, 'out dir.tar.gz');
    await packDir(src, archive);

    const dest = path.join(tmp, 'dest');
    await fs.mkdir(dest);
    await unpackArchive(archive, dest);

    for (const rel of ['manifest.json', 'uploads/s1/d1.png']) {
      expect(await sha256File(path.join(dest, rel))).toEqual(await sha256File(path.join(src, rel)));
    }
  });

  it('refuses an archive containing ../ before extracting', async () => {
    const inner = path.join(tmp, 'inner');
    await fs.mkdir(inner);
    await fs.writeFile(path.join(tmp, 'payload.txt'), 'x');
    await fs.writeFile(path.join(inner, 'placeholder'), 'x');
    const evil = path.join(tmp, 'evil.tar.gz');
    // -P keeps the leading ../ (both GNU tar and bsdtar strip it by default)
    await run('tar', ['-czPf', evil, '-C', inner, '../payload.txt']);
    const listing = await run('tar', ['-tzf', evil]);
    expect(listing.stdout.split('\n')).toContain('../payload.txt');

    const dest = path.join(tmp, 'dest', 'nested');
    await fs.mkdir(dest, { recursive: true });
    await expect(unpackArchive(evil, dest)).rejects.toThrow(BackupError);
    expect(await exists(path.join(dest, '..', 'payload.txt'))).toBe(false);
    expect(await fs.readdir(dest)).toEqual([]);
  });

  it('refuses an archive containing a symlink', async () => {
    const src = path.join(tmp, 'src');
    await fs.mkdir(src);
    await fs.writeFile(path.join(src, 'a.txt'), 'a');
    await fs.symlink('/etc/passwd', path.join(src, 'link'));
    const archive = path.join(tmp, 'sym.tar.gz');
    await packDir(src, archive);

    const dest = path.join(tmp, 'dest');
    await fs.mkdir(dest);
    await expect(unpackArchive(archive, dest)).rejects.toThrow(BackupError);
    expect(await fs.readdir(dest)).toEqual([]);
  });

  it('refuses symlink-then-traverse without writing outside destDir', async () => {
    const outside = path.join(tmp, 'outside');
    const stage1 = path.join(tmp, 'stage1');
    const stage2 = path.join(tmp, 'stage2');
    await fs.mkdir(outside);
    await fs.mkdir(stage1);
    await fs.mkdir(path.join(stage2, 'link'), { recursive: true });
    await fs.symlink(outside, path.join(stage1, 'link'));
    await fs.writeFile(path.join(stage2, 'link', 'pwned.txt'), 'x');
    // Append to an uncompressed tar (.gz cannot be appended to), then gzip it.
    const plain = path.join(tmp, 'trav.tar');
    await run('tar', ['-cf', plain, '-C', stage1, 'link']);
    await run('tar', ['-rf', plain, '-C', stage2, 'link/pwned.txt']);
    await run('gzip', [plain]);
    const archive = `${plain}.gz`;
    const listing = (await run('tar', ['-tzf', archive])).stdout.split('\n');
    expect(listing).toContain('link/pwned.txt');

    const dest = path.join(tmp, 'dest');
    await fs.mkdir(dest);
    await expect(unpackArchive(archive, dest)).rejects.toThrow(BackupError);
    expect(await fs.readdir(outside)).toEqual([]);
    expect(await fs.readdir(dest)).toEqual([]);
  });

  it('refuses a hardlink member before extracting', async () => {
    const src = path.join(tmp, 'src');
    await fs.mkdir(src);
    await fs.writeFile(path.join(src, 'a.txt'), 'a');
    await fs.link(path.join(src, 'a.txt'), path.join(src, 'b.txt'));
    const archive = path.join(tmp, 'hard.tar.gz');
    await packDir(src, archive);
    const verbose = (await run('tar', ['-tvzf', archive])).stdout.split('\n');
    expect(verbose.some((l) => l.startsWith('h'))).toBe(true);

    const dest = path.join(tmp, 'dest');
    await fs.mkdir(dest);
    await expect(unpackArchive(archive, dest)).rejects.toThrow(BackupError);
    expect(await fs.readdir(dest)).toEqual([]);
  });

  it('includes tar stderr in the error message', async () => {
    const dest = path.join(tmp, 'dest');
    await fs.mkdir(dest);
    await expect(unpackArchive(path.join(tmp, 'missing.tar.gz'), dest)).rejects.toThrow(
      /missing\.tar\.gz/,
    );
  });

  it('fails with BackupError for a non-archive file', async () => {
    const bad = path.join(tmp, 'bad.tar.gz');
    await fs.writeFile(bad, 'not a tarball');
    const dest = path.join(tmp, 'dest');
    await fs.mkdir(dest);
    await expect(unpackArchive(bad, dest)).rejects.toThrow(BackupError);
  });
});
