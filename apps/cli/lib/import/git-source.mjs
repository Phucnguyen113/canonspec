// Where an import reads from: the folder as it is on disk, or a copy of it at a git ref (`--ref`), extracted into a
// temp dir so nothing is checked out. git and tar run with execFile (no shell). Nothing here runs `git fetch`.
//
// What a ref extracts is the whole import root — the folder discovery treats as the root (the one above `specs/`, when
// there is one), even for `specs/` itself or one `_SPEC.md`, so that shared files are there too. A root that would lie
// above the repository is not used. Which folder is the root is decided from the working tree, so the path has to
// exist on disk as well as in the ref.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { CommandError } from '../agent.mjs';
import { findRoot } from './discover.mjs';

const run = promisify(execFile);

async function git(cwd, args) {
  // The path decides the repository, not what a calling hook exported; C locale so stderr can be recognised.
  const env = { ...process.env, LC_ALL: 'C' };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  const { stdout } = await run('git', ['--literal-pathspecs', ...args], { cwd, env, maxBuffer: 64 * 1024 * 1024 });
  return stdout.replace(/\r?\n$/, '');
}

/** The command's output, or null when git says no. */
const tryGit = (cwd, args) => git(cwd, args).catch(() => null);

/** The top folder of the repository holding `dir`, or null outside git (or with no git installed). */
async function repoTop(dir) {
  try {
    return realpathSync.native(await git(dir, ['rev-parse', '--show-toplevel']));
  } catch (err) {
    if (err.code === 'ENOENT' || /not a git repository|must be run in a work tree/i.test(err.stderr ?? '')) return null;
    throw new CommandError(`git cannot read ${dir}: ${String(err.stderr || err.message).trim()}`);
  }
}

const isWithin = (parent, child) => {
  const rel = relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** The same root `discoverSpecFolder` finds for `abs`, kept inside the repository at `top`. */
function importRoot(abs, isFolder, top) {
  let root;
  if (!isFolder) root = findRoot(dirname(abs)) ?? dirname(abs);
  else if (existsSync(join(abs, 'specs')) || existsSync(join(abs, 'docs'))) root = abs;
  else root = basename(abs) === 'specs' ? dirname(abs) : abs;
  if (isWithin(top, root)) return root;
  return isFolder ? abs : dirname(abs);
}

async function remoteUrl(cwd) {
  let url = await tryGit(cwd, ['remote', 'get-url', 'origin']);
  if (url === null) {
    const names = (await tryGit(cwd, ['remote']))?.split(/\r?\n/).filter(Boolean) ?? [];
    if (names.length === 1) url = await tryGit(cwd, ['remote', 'get-url', names[0]]);
  }
  return url === null ? null : githubWebUrl(url);
}

/** Puts `commit`'s copy of `prefix` under `<tmp>/<repository folder name>`, so folder names stay what they were. */
async function extract(top, commit, prefix) {
  const tmp = mkdtempSync(join(tmpdir(), 'canonspec-ref-'));
  const cleanup = () => rmSync(tmp, { recursive: true, force: true });
  try {
    const name = basename(top) || 'repo';
    const out = join(tmp, name);
    mkdirSync(out);
    await git(top, ['archive', '--format=tar', `--output=${join(tmp, 'source.tar')}`, commit, ...(prefix ? ['--', prefix] : [])]);
    // Relative names with cwd: a tar that reads `C:` as a host name still works.
    await run('tar', ['-x', '-f', 'source.tar', '-C', name], { cwd: tmp });
    rmSync(join(tmp, 'source.tar'));
    return { dir: out, cleanup };
  } catch (err) {
    cleanup();
    throw new CommandError(`cannot read the folder from git: ${String(err.stderr || err.message).trim()}`, 2);
  }
}

/**
 * @param {{ path: string, ref?: string }} options
 * @returns {Promise<{ readPath: string, readRoot: string | null, root: string | null, commit: string | null, dirty: boolean,
 *   ref: string | null, repoUrl: string | null, prefix: string, cleanup: () => void }>} `readPath` is what discovery
 * reads, and `readRoot` the import root on that side (null outside git: discovery finds it); `root` the repository's
 * top folder; `prefix` the import root inside it (`specs-x/`, or ''). Call `cleanup()` when done.
 */
export async function resolveSource({ path, ref }) {
  const given = resolve(path);
  if (!existsSync(given)) throw new CommandError(`Not found: ${path}`);
  const abs = realpathSync.native(given);
  const isFolder = statSync(abs).isDirectory();
  const top = await repoTop(isFolder ? abs : dirname(abs));
  if (top === null) {
    if (ref !== undefined) throw new CommandError('--ref needs the folder to be inside a git repository');
    return { readPath: given, readRoot: null, root: null, commit: null, dirty: false, ref: null, repoUrl: null, prefix: '', cleanup: () => {} };
  }

  const root = importRoot(abs, isFolder, top);
  const prefix = await git(root, ['rev-parse', '--show-prefix']);
  const repoUrl = await remoteUrl(top);
  const inRoot = relative(root, abs).split(sep).join('/');

  if (ref === undefined) {
    // Null in a repository with no commit yet.
    const commit = await tryGit(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    // The whole import root, not only `path`: discovery also reads the QA file, boxes, shared files and docs/.
    const status = await git(root, ['status', '--porcelain', '--untracked-files=normal', '--', '.']);
    // The root as seen from `given` (which may go through a symlink), so discovery's relative paths hold.
    const readRoot = inRoot ? resolve(given, ...inRoot.split('/').map(() => '..')) : given;
    return { readPath: given, readRoot, root: top, commit, dirty: status !== '', ref: null, repoUrl, prefix, cleanup: () => {} };
  }

  const commit = await tryGit(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (commit === null) throw new CommandError(`git does not know ${ref}; run git fetch first?`);
  const inRepo = `${prefix}${inRoot}`.replace(/\/$/, '');
  if (inRepo && (await tryGit(top, ['cat-file', '-e', `${commit}:${inRepo}`])) === null) {
    throw new CommandError(`${path} is not in ${ref}`);
  }
  const { dir, cleanup } = await extract(top, commit, prefix);
  return { readPath: join(dir, prefix, inRoot), readRoot: resolve(dir, prefix), root: top, commit, dirty: false, ref, repoUrl, prefix, cleanup };
}

/** `https://github.com/<owner>/<repo>` for a GitHub remote (https, ssh, or an ssh host alias), else null. */
export function githubWebUrl(remote) {
  const match =
    /^https?:\/\/(?:[^/@]*@)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote) ??
    /^ssh:\/\/(?:[^/@]*@)?github\.com[\w.-]*(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote) ??
    /^(?:[\w.-]+@)?github\.com[\w.-]*:([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}
