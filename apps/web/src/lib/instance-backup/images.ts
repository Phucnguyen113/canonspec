// Design PNGs live at <uploadsRoot>/<screenId>/<designId>.png. These helpers list, copy+hash,
// verify, move aside and atomically install that tree; they never follow symlinks.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { assertSafeEntryPath, sha256File } from './archive';
import { BackupError } from './errors';
import { utcStamp, type ManifestFile } from './manifest';

const MAX_PROBLEM_LINES = 20;

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === 'ENOENT';
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
}

// Regular files under root as sorted posix paths. Symlinks and other special entries are skipped.
export async function listImageFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (isMissing(err) && prefix === '') return;
      throw err;
    }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile()) out.push(rel);
    }
  }
  await walk(root, '');
  return out.sort();
}

// Copies bytes (never hardlinks: the archive reader refuses hardlink members) and hashes the copy.
export async function copyAndHash(fromRoot: string, toRoot: string, files: string[]): Promise<ManifestFile[]> {
  const result: ManifestFile[] = [];
  for (const rel of files) {
    const dest = path.join(toRoot, ...rel.split('/'));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(path.join(fromRoot, ...rel.split('/')), dest);
    const { sha256, bytes } = await sha256File(dest);
    result.push({ path: rel, sha256, bytes });
  }
  return result;
}

export function missingDesignImages(designs: { id: string; screenId: string }[], files: Set<string>): string[] {
  return designs.filter((d) => !files.has(`${d.screenId}/${d.id}.png`)).map((d) => d.id);
}

export async function verifyImages(root: string, expected: ManifestFile[]): Promise<void> {
  for (const e of expected) assertSafeEntryPath(e.path);
  const actual = new Set(await listImageFiles(root));
  const want = new Map(expected.map((e) => [e.path, e]));
  const problems: string[] = [];
  for (const e of expected) {
    if (!actual.has(e.path)) {
      problems.push(`missing: ${e.path}`);
      continue;
    }
    const got = await sha256File(path.join(root, ...e.path.split('/')));
    if (got.bytes !== e.bytes) problems.push(`size mismatch: ${e.path} (expected ${e.bytes}, got ${got.bytes})`);
    else if (got.sha256 !== e.sha256) problems.push(`checksum mismatch: ${e.path}`);
  }
  for (const f of actual) if (!want.has(f)) problems.push(`unexpected: ${f}`);
  if (problems.length === 0) return;
  const shown = problems.slice(0, MAX_PROBLEM_LINES);
  if (problems.length > shown.length) shown.push(`+${problems.length - shown.length} more`);
  throw new BackupError(
    `Design images do not match the manifest:\n${shown.join('\n')}\nThe backup or the uploads directory is incomplete or corrupted; re-run the export or restore the files, then retry.`,
  );
}

// null when p does not exist; false when it is a non-directory or a directory with entries.
export async function isEmptyDir(p: string): Promise<boolean | null> {
  let st;
  try {
    st = await fs.lstat(p);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  if (!st.isDirectory()) return false;
  return (await fs.readdir(p)).length === 0;
}

// Renames a populated root to <root>.bak-<stamp> and returns that path; null when there is nothing to keep.
export async function moveAside(root: string, now: Date): Promise<string | null> {
  const empty = await isEmptyDir(root);
  if (empty === null || empty) return null;
  const dest = `${root}.bak-${utcStamp(now)}`;
  if (await exists(dest)) {
    throw new BackupError(
      `Cannot move ${root} aside: ${dest} already exists. Remove or rename it, then retry.`,
    );
  }
  await fs.rename(root, dest);
  return dest;
}

// Copies stagedDir to a sibling tmp dir (same filesystem), then renames it into place atomically.
export async function installUploads(stagedDir: string, targetRoot: string, now: Date = new Date()): Promise<void> {
  const empty = await isEmptyDir(targetRoot);
  if (empty === false) {
    throw new BackupError(
      `Cannot install uploads: ${targetRoot} already exists and is not empty. Move it aside (or re-run with --force) and retry.`,
    );
  }
  const tmp = `${targetRoot}.tmp-${utcStamp(now)}`;
  try {
    await fs.mkdir(path.dirname(targetRoot), { recursive: true });
    await fs.rm(tmp, { recursive: true, force: true });
    if (await exists(stagedDir)) await fs.cp(stagedDir, tmp, { recursive: true });
    else await fs.mkdir(tmp);
    if (empty === true) await fs.rmdir(targetRoot);
    await fs.rename(tmp, targetRoot);
  } catch (err) {
    await fs.rm(tmp, { recursive: true, force: true });
    throw err;
  }
}
