// Benchmark arms: what each eval session loads with --plugin-dir and the exact plugin set its init
// event must show (run.mjs `checkIsolation`).
//   fork: the kit as a superpowers fork, as of FORK_COMMIT. The kit lived at apps/agent-kit then and
//         built as plugin `canonspec-agent`; it is exported with `git archive` and built by its own
//         build script, so the worktree stays as it is.
//   A, AB: the canonspec-kit add-on (without / with the skill reminder hook) loaded beside a pinned
//         superpowers checkout.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildDist } from '../../release/build-dist.mjs';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

const KIT_ROOT = join(here, '..', '..', '..');
const KIT_CONFIG = JSON.parse(readFileSync(join(KIT_ROOT, 'canonspec', 'kit.config.json'), 'utf8'));

export const FORK_COMMIT = '0914ea7';
// The superpowers the add-on is tested against: kit.config.json, the same pin the installer uses.
export const SUPERPOWERS_TAG = KIT_CONFIG.superpowers.testedTag;
export const SUPERPOWERS_REPO = KIT_CONFIG.superpowers.repo;
export const ARM_NAMES = ['fork', 'A', 'AB'];
// Where the kit lived, and the plugin name it built as, at FORK_COMMIT.
const FORK_KIT_PATH = 'apps/agent-kit';
const FORK_PLUGIN = 'canonspec-agent@inline';

const git = (cwd, ...args) => run('git', args, { cwd, maxBuffer: 1 << 26 }).then((r) => r.stdout.trim());

// A shallow clone of `tag` in <cacheDir>/superpowers-<tag>, reused when it already holds that tag.
// `repo` is for tests (a local repository); the benchmark uses the upstream one.
export async function fetchSuperpowers(tag, cacheDir, { repo = SUPERPOWERS_REPO } = {}) {
  const dir = join(cacheDir, `superpowers-${tag}`);
  if (existsSync(dir)) {
    const at = await Promise.all([git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', `refs/tags/${tag}^{commit}`)]).catch(() => null);
    if (at && at[0] === at[1]) return dir;
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(cacheDir, { recursive: true });
  await run('git', ['clone', '--quiet', '--depth', '1', '--branch', tag, repo, dir]);
  return dir;
}

// Exports FORK_KIT_PATH at `commit` into <outDir>/src and builds it into <outDir>/dist with that
// tree's own canonspec/release/build-dist.mjs (in its own process: the old script, its old config).
export async function buildForkArm(commit, outDir) {
  mkdirSync(outDir, { recursive: true });
  // The old script runs its CLI only when argv[1] equals its own resolved path, so pass a real path
  // (on macOS the temp dir sits behind the /var -> /private/var symlink).
  const base = realpathSync(outDir);
  const src = join(base, 'src');
  const dist = join(base, 'dist');
  rmSync(src, { recursive: true, force: true });
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(src, { recursive: true });
  const repoRoot = await git(here, 'rev-parse', '--show-toplevel');
  const tarFile = join(base, 'src.tar');
  await git(repoRoot, 'archive', '--format=tar', '-o', tarFile, commit, FORK_KIT_PATH);
  await run('tar', ['-xf', tarFile, '-C', src]);
  rmSync(tarFile);
  await run(process.execPath, [join(src, FORK_KIT_PATH, 'canonspec', 'release', 'build-dist.mjs'), dist]);
  if (!existsSync(join(dist, '.claude-plugin', 'plugin.json'))) throw new Error(`fork build at ${commit} produced no plugin in ${dist}`);
  return { pluginDirs: [dist], expectPlugins: [FORK_PLUGIN] };
}

// Builds the add-on from this worktree into outDir, with or without the skill reminder hook, and
// pairs it with the superpowers checkout in superpowersDir.
export async function buildAddonArm(outDir, superpowersDir, { reminder }) {
  const config = JSON.parse(readFileSync(join(KIT_ROOT, 'canonspec', 'kit.config.json'), 'utf8'));
  await buildDist(KIT_ROOT, outDir, config, { allowPlaceholder: true, reminder });
  return { pluginDirs: [superpowersDir, outDir], expectPlugins: ['superpowers@inline', `${config.name}@inline`] };
}

// root: the directory the arms are built in (<root>/fork, <root>/A, <root>/AB, and the superpowers
// clone in <root>/cache). Returns { [arm]: KitArm }. superpowersRepo is for tests (a local repository).
export async function buildArms(root, { forkCommit = FORK_COMMIT, superpowersTag = SUPERPOWERS_TAG, superpowersRepo = SUPERPOWERS_REPO, arms = ARM_NAMES } = {}) {
  const unknown = arms.filter((a) => !ARM_NAMES.includes(a));
  if (unknown.length) throw new Error(`unknown arm(s) ${unknown.join(', ')}; arms are ${ARM_NAMES.join(', ')}`);
  const out = {};
  if (arms.includes('fork')) out.fork = await buildForkArm(forkCommit, join(root, 'fork'));
  const addon = arms.filter((a) => a !== 'fork');
  if (addon.length) {
    const superpowersDir = await fetchSuperpowers(superpowersTag, join(root, 'cache'), { repo: superpowersRepo });
    for (const arm of addon) out[arm] = await buildAddonArm(join(root, arm), superpowersDir, { reminder: arm === 'AB' });
  }
  return out;
}

// The JSON an experiment harness reads with --plugin-arms.
export function writeArmsFile(arms, file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(arms, null, 2) + '\n');
}
