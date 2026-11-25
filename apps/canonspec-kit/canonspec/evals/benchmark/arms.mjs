// Benchmark arms: what each eval session loads with --plugin-dir and the exact plugin set its init
// event must show (run.mjs `checkIsolation`).
//   fork: the kit as a superpowers fork, as of FORK_COMMIT. The kit lived at apps/agent-kit then and
//         built as plugin `canonspec-agent`; it is exported with `git archive` and built by its own
//         build script, so the worktree stays as it is.
//   A, AB: the canonspec-kit add-on (without / with the skill reminder hook) loaded beside a pinned
//         superpowers checkout.
//   noqa: arm A without the test-cases, test-run and test-results skills: the control for the
//         legacy qa suite (run.mjs), never part of the fork-vs-add-on decision.
//   S:    standalone, the `canonspec` plugin alone (no superpowers, no canonspec-dev): what a BrSE or
//         QA installs since the agent-first rework (2026-11-25). The default of the scenarios that
//         say `"arm": "S"`; never a benchmark decision arm.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildDist } from '../../release/build-dist.mjs';
import { PLUGINS } from '../../lib/layout.mjs';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

const KIT_ROOT = join(here, '..', '..', '..');
const KIT_CONFIG = JSON.parse(readFileSync(join(KIT_ROOT, 'canonspec', 'kit.config.json'), 'utf8'));

export const FORK_COMMIT = '0914ea7';
// The superpowers the add-on is tested against: kit.config.json, the same pin the installer uses.
export const SUPERPOWERS_TAG = KIT_CONFIG.superpowers.testedTag;
export const SUPERPOWERS_REPO = KIT_CONFIG.superpowers.repo;
// The commit the tested tag points at (git ls-remote <repo> refs/tags/<tag>^{}): a moved tag or a
// tampered cache fails the build instead of testing something else.
export const TESTED_COMMIT = KIT_CONFIG.superpowers.testedCommit;
export const ARM_NAMES = ['fork', 'A', 'AB'];
export const QA_CONTROL_ARM = 'noqa';
export const QA_SKILLS = ['test-cases', 'test-run', 'test-results'];
export const STANDALONE_ARM = 'S';
const BUILDABLE = [...ARM_NAMES, QA_CONTROL_ARM, STANDALONE_ARM];
// Plugins that need superpowers beside them (kit.config.json superpowersFor).
const NEEDS_SUPERPOWERS = KIT_CONFIG.superpowersFor ?? ['canonspec-dev'];
// Where the kit lived, and the plugin name it built as, at FORK_COMMIT.
const FORK_KIT_PATH = 'apps/agent-kit';
const FORK_PLUGIN = 'canonspec-agent@inline';

const git = (cwd, ...args) => run('git', args, { cwd, maxBuffer: 1 << 26 }).then((r) => r.stdout.trim());

// A shallow clone of `tag` in <cacheDir>/superpowers-<tag>. Reused only when it is at that tag (and at
// `commit` when one is pinned) and `git status --porcelain --ignored` is empty: a file someone added,
// edited or left behind (even an ignored one) would load into every session of the arm. Otherwise it
// is cloned again. A fresh clone that is not at `commit` is an error.
// `repo` is for tests (a local repository); the benchmark uses the upstream one.
export async function fetchSuperpowers(tag, cacheDir, { repo = SUPERPOWERS_REPO, commit = null } = {}) {
  const dir = join(cacheDir, `superpowers-${tag}`);
  if (existsSync(dir)) {
    const state = await Promise.all([git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', `refs/tags/${tag}^{commit}`), git(dir, 'status', '--porcelain', '--ignored')]).catch(() => null);
    if (state && state[0] === state[1] && state[2] === '' && (!commit || state[0] === commit)) return dir;
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(cacheDir, { recursive: true });
  await run('git', ['clone', '--quiet', '--depth', '1', '--branch', tag, repo, dir]);
  const head = await git(dir, 'rev-parse', 'HEAD');
  if (commit && head !== commit) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`superpowers ${tag} from ${repo} is at ${head}, expected commit ${commit} (kit.config.json superpowers.testedCommit): the tag moved?`);
  }
  return dir;
}

// The content hash of an arm: every file under each plugin dir, in order (relative path and bytes),
// .git left out. Two rows of one arm with different hashes ran different code (analyze.mjs refuses).
export function hashArm(pluginDirs) {
  const h = createHash('sha256');
  const walk = (root, rel = '') => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (e.name !== '.git') walk(root, p); continue; }
      h.update(`file ${p}\0`).update(readFileSync(join(root, p))).update('\0');
    }
  };
  pluginDirs.forEach((d, i) => { h.update(`dir ${i}\0`); walk(d); });
  return h.digest('hex').slice(0, 16);
}

// The commit of the kit the add-on arms are built from, with "+dirty" when the kit has uncommitted
// changes (the arm hash then tells two dirty builds apart).
export function kitCommit() {
  const at = (args) => execFileSync('git', args, { cwd: KIT_ROOT, encoding: 'utf8' }).trim();
  const head = at(['rev-parse', '--short', 'HEAD']);
  return at(['status', '--porcelain', '--', '.']) ? `${head}+dirty` : head;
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
// pairs it with the superpowers checkout in superpowersDir (null: no superpowers, for an arm whose
// plugins do not need it). `plugins` narrows the build (the standalone arm: canonspec alone).
export async function buildAddonArm(outDir, superpowersDir, { reminder, omitSkills = [], plugins = Object.keys(PLUGINS) }) {
  const config = JSON.parse(readFileSync(join(KIT_ROOT, 'canonspec', 'kit.config.json'), 'utf8'));
  await buildDist(KIT_ROOT, outDir, config, { allowPlaceholder: true, reminder, omitSkills, plugins });
  // The built plugins load, as resolveKit({ distDir }) does (run.mjs imports this file, so no import back).
  const sp = superpowersDir ? { pluginDirs: [superpowersDir], expectPlugins: ['superpowers@inline'] } : { pluginDirs: [], expectPlugins: [] };
  return { pluginDirs: [...sp.pluginDirs, ...plugins.map((n) => join(outDir, 'plugins', n))], expectPlugins: [...sp.expectPlugins, ...plugins.map((n) => `${n}@inline`)] };
}

const armPlugins = (arm) => (arm === STANDALONE_ARM ? ['canonspec'] : Object.keys(PLUGINS));

// root: the directory the arms are built in (<root>/fork, <root>/A, <root>/AB, and the superpowers
// clone in <root>/cache). Returns { [arm]: KitArm & { armHash, kitCommit } }. superpowersRepo is for
// tests (a local repository); the tested tag from the upstream repo is checked against TESTED_COMMIT.
export async function buildArms(root, { forkCommit = FORK_COMMIT, superpowersTag = SUPERPOWERS_TAG, superpowersRepo = SUPERPOWERS_REPO, superpowersCommit, arms = ARM_NAMES } = {}) {
  const unknown = arms.filter((a) => !BUILDABLE.includes(a));
  if (unknown.length) throw new Error(`unknown arm(s) ${unknown.join(', ')}; arms are ${BUILDABLE.join(', ')}`);
  const pin = superpowersCommit !== undefined ? superpowersCommit : superpowersTag === SUPERPOWERS_TAG && superpowersRepo === SUPERPOWERS_REPO ? TESTED_COMMIT : null;
  const commit = kitCommit();
  const out = {};
  if (arms.includes('fork')) out.fork = await buildForkArm(forkCommit, join(root, 'fork'));
  const addon = arms.filter((a) => a !== 'fork');
  const needsSuperpowers = addon.some((a) => armPlugins(a).some((p) => NEEDS_SUPERPOWERS.includes(p)));
  const superpowersDir = needsSuperpowers ? await fetchSuperpowers(superpowersTag, join(root, 'cache'), { repo: superpowersRepo, commit: pin }) : null;
  for (const arm of addon) {
    const plugins = armPlugins(arm);
    const sp = plugins.some((p) => NEEDS_SUPERPOWERS.includes(p)) ? superpowersDir : null;
    out[arm] = await buildAddonArm(join(root, arm), sp, { reminder: arm === 'AB', omitSkills: arm === QA_CONTROL_ARM ? QA_SKILLS : [], plugins });
  }
  for (const arm of Object.keys(out)) out[arm] = { ...out[arm], armHash: hashArm(out[arm].pluginDirs), kitCommit: commit };
  return out;
}

// The JSON an experiment harness reads with --plugin-arms.
export function writeArmsFile(arms, file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(arms, null, 2) + '\n');
}
