import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { BackupError } from './errors';

const execFileAsync = promisify(execFile);

export async function sha256File(file: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
    bytes += (chunk as Buffer).length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

// Rejects any archive member name that could write outside the extraction directory.
export function assertSafeEntryPath(entry: string): void {
  const reject = (why: string): never => {
    throw new BackupError(
      `Unsafe path in archive (${why}): ${JSON.stringify(entry)}. The file is not a valid backup; do not import it.`,
    );
  };
  if (entry.length === 0) reject('empty');
  if (entry.includes('\0')) reject('NUL byte');
  if (entry.startsWith('/') || entry.startsWith('\\')) reject('absolute path');
  if (/^[A-Za-z]:/.test(entry)) reject('drive prefix');
  if (entry.split(/[/\\]/).includes('..')) reject('parent directory segment');
}

async function runTar(args: string[], step: string, env?: NodeJS.ProcessEnv): Promise<string> {
  try {
    const { stdout } = await execFileAsync('tar', args, { maxBuffer: 256 * 1024 * 1024, env });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const detail = (e.stderr || e.message || '').trim();
    throw new BackupError(`Archive ${step} failed: ${detail}. Check that the file is a complete .tar.gz and that tar is installed.`);
  }
}

export async function packDir(dir: string, outFile: string): Promise<void> {
  // COPYFILE_DISABLE stops macOS tar from adding AppleDouble `._*` members for files with
  // extended attributes; GNU tar would extract those as real files and the import refuses them.
  await runTar(['-czf', outFile, '-C', dir, '.'], 'creation', { ...process.env, COPYFILE_DISABLE: '1' });
}

export async function unpackArchive(file: string, destDir: string): Promise<void> {
  const listing = await runTar(['-tzf', file], 'listing');
  for (const line of listing.split('\n')) {
    if (line === '') continue;
    assertSafeEntryPath(line.startsWith('./') ? line.slice(2) || './' : line);
  }

  // Verbose listing: the first char of each line is the member type (same in GNU tar and bsdtar).
  // Only regular files ('-') and directories ('d') are allowed; symlinks, hardlinks, devices
  // and fifos are refused before anything is extracted.
  const verbose = await runTar(['-tvzf', file], 'listing');
  for (const line of verbose.split('\n')) {
    if (line === '') continue;
    if (line[0] !== '-' && line[0] !== 'd') {
      throw new BackupError(
        `Archive contains a non-regular member (symlink, hardlink or special file): ${line}. The file is not a valid backup; do not import it.`,
      );
    }
  }

  await runTar(['-xzf', file, '-C', destDir, '--no-same-owner'], 'extraction');

  // If this throws, destDir may hold partially extracted files; callers always extract
  // into a fresh temp dir and remove it themselves.
  await assertOnlyRegularFiles(destDir);
}

async function assertOnlyRegularFiles(dir: string): Promise<void> {
  for (const name of await fs.readdir(dir)) {
    const full = path.join(dir, name);
    const st = await fs.lstat(full);
    if (st.isDirectory()) await assertOnlyRegularFiles(full);
    else if (!st.isFile()) {
      throw new BackupError(
        `Archive contains a non-regular file (symlink or special file): ${full}. The file is not a valid backup; do not import it.`,
      );
    }
  }
}
