import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import {
  copyAndHash,
  installUploads,
  listImageFiles,
  missingDesignImages,
  moveAside,
  verifyImages,
} from '../../../src/lib/instance-backup/images';
import { utcStamp } from '../../../src/lib/instance-backup/manifest';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'images-test-'));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

async function put(root: string, rel: string, content: string) {
  const f = path.join(root, rel);
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(f, content);
}

const NOW = new Date('2026-10-08T06:05:09Z');

describe('utcStamp', () => {
  it('formats UTC as YYYYMMDD-HHmmss', () => {
    expect(utcStamp(NOW)).toBe('20261008-060509');
  });
});

describe('listImageFiles', () => {
  it('returns [] for a missing root', async () => {
    expect(await listImageFiles(path.join(tmp, 'nope'))).toEqual([]);
  });
  it('lists regular files sorted, posix style, skipping symlinks', async () => {
    await put(tmp, 's2/d2.png', 'b');
    await put(tmp, 's1/d1.png', 'a');
    await fs.symlink(path.join(tmp, 's1/d1.png'), path.join(tmp, 's1/link.png'));
    expect(await listImageFiles(tmp)).toEqual(['s1/d1.png', 's2/d2.png']);
  });
});

describe('copyAndHash', () => {
  it('copies bytes (no hardlink) and returns entries in input order', async () => {
    const from = path.join(tmp, 'from');
    const to = path.join(tmp, 'to');
    await put(from, 's2/b.png', 'bbb');
    await put(from, 's1/a.png', 'a');
    const out = await copyAndHash(from, to, ['s2/b.png', 's1/a.png']);
    expect(out.map((o) => o.path)).toEqual(['s2/b.png', 's1/a.png']);
    expect(out[0].bytes).toBe(3);
    expect(out[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await fs.stat(path.join(to, 's2/b.png'))).nlink).toBe(1);
    expect(await fs.readFile(path.join(to, 's1/a.png'), 'utf8')).toBe('a');
  });
});

describe('missingDesignImages', () => {
  it('returns ids of designs without a file, in input order', () => {
    expect(
      missingDesignImages(
        [{ id: 'd1', screenId: 's1' }, { id: 'd3', screenId: 's1' }, { id: 'd2', screenId: 's2' }],
        new Set(['s1/d1.png']),
      ),
    ).toEqual(['d3', 'd2']);
  });
});

describe('verifyImages', () => {
  it('passes for matching tree and for missing root with empty expected', async () => {
    const root = path.join(tmp, 'r');
    await put(root, 's1/d1.png', 'abc');
    const expected = await copyAndHash(root, path.join(tmp, 'c'), ['s1/d1.png']);
    await expect(verifyImages(root, expected)).resolves.toBeUndefined();
    await expect(verifyImages(path.join(tmp, 'none'), [])).resolves.toBeUndefined();
  });
  it('rejects when one byte changed', async () => {
    const root = path.join(tmp, 'r');
    await put(root, 's1/d1.png', 'abc');
    const expected = await copyAndHash(root, path.join(tmp, 'c'), ['s1/d1.png']);
    await fs.writeFile(path.join(root, 's1/d1.png'), 'abd');
    await expect(verifyImages(root, expected)).rejects.toThrow(/s1\/d1\.png/);
  });
  it('rejects missing and unexpected files', async () => {
    const root = path.join(tmp, 'r');
    await put(root, 's1/d1.png', 'abc');
    await put(root, 's1/extra.png', 'x');
    const expected = [{ path: 's1/gone.png', sha256: 'a'.repeat(64), bytes: 1 }];
    const err = await verifyImages(root, expected).catch((e) => e);
    expect(err).toBeInstanceOf(BackupError);
    expect(err.message).toMatch(/missing.*s1\/gone\.png/s);
    expect(err.message).toMatch(/unexpected.*s1\/extra\.png/s);
  });
  it('refuses unsafe expected paths', async () => {
    await expect(
      verifyImages(tmp, [{ path: '../x.png', sha256: 'a'.repeat(64), bytes: 1 }]),
    ).rejects.toThrow(/Unsafe path/);
  });
  it('caps the problem list', async () => {
    const expected = Array.from({ length: 30 }, (_, i) => ({ path: `s/${i}.png`, sha256: 'a'.repeat(64), bytes: 1 }));
    const err = await verifyImages(path.join(tmp, 'none'), expected).catch((e) => e);
    expect(err.message).toMatch(/\+10 more/);
  });
});

describe('moveAside', () => {
  it('returns null for missing or empty root (empty dir stays)', async () => {
    expect(await moveAside(path.join(tmp, 'none'), NOW)).toBeNull();
    const empty = path.join(tmp, 'empty');
    await fs.mkdir(empty);
    expect(await moveAside(empty, NOW)).toBeNull();
    expect((await fs.stat(empty)).isDirectory()).toBe(true);
  });
  it('renames a populated root to .bak-<stamp>', async () => {
    const root = path.join(tmp, 'up');
    await put(root, 's1/d1.png', 'a');
    const moved = await moveAside(root, NOW);
    expect(moved).toBe(`${root}.bak-20261008-060509`);
    expect(await fs.readFile(path.join(moved!, 's1/d1.png'), 'utf8')).toBe('a');
    await expect(fs.stat(root)).rejects.toThrow();
  });
  it('refuses to overwrite an existing .bak path', async () => {
    const root = path.join(tmp, 'up');
    await put(root, 'a.png', 'a');
    await fs.mkdir(`${root}.bak-20261008-060509`);
    await expect(moveAside(root, NOW)).rejects.toBeInstanceOf(BackupError);
    expect((await fs.stat(root)).isDirectory()).toBe(true);
  });
});

describe('installUploads', () => {
  it('installs files and leaves no tmp sibling', async () => {
    const staged = path.join(tmp, 'staged');
    const target = path.join(tmp, 'uploads');
    await put(staged, 's1/d1.png', 'a');
    await installUploads(staged, target);
    expect(await fs.readFile(path.join(target, 's1/d1.png'), 'utf8')).toBe('a');
    expect((await fs.readdir(tmp)).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });
  it('replaces an existing empty target dir', async () => {
    const staged = path.join(tmp, 'staged');
    const target = path.join(tmp, 'uploads');
    await put(staged, 'a.png', 'a');
    await fs.mkdir(target);
    await installUploads(staged, target);
    expect(await listImageFiles(target)).toEqual(['a.png']);
  });
  it('throws on a non-empty target and leaves it untouched', async () => {
    const staged = path.join(tmp, 'staged');
    const target = path.join(tmp, 'uploads');
    await put(staged, 'a.png', 'a');
    await put(target, 'keep.png', 'k');
    await expect(installUploads(staged, target)).rejects.toBeInstanceOf(BackupError);
    expect(await listImageFiles(target)).toEqual(['keep.png']);
    expect((await fs.readdir(tmp)).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });
  it('installs an empty target when staged dir is missing', async () => {
    const target = path.join(tmp, 'uploads');
    await installUploads(path.join(tmp, 'nostage'), target);
    expect(await fs.readdir(target)).toEqual([]);
  });
});
