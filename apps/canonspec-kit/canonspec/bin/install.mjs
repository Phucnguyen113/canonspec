#!/usr/bin/env node
// Installer: asks before installing the kit into each harness found on PATH
// (Claude Code, Codex, OpenCode). Never installs silently. Zero dependencies, Node >= 22.
//
// canonspec-kit installs beside superpowers: where superpowers is missing the installer
// adds it, and it never uninstalls, disables or changes it. An old fork of this kit
// (canonspec-agent, screen-spec-agent) duplicates the superpowers skills, so the
// installer offers to remove it, and asks first.
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  realpathSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { delimiter, join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const HARNESSES = ['claude', 'codex', 'opencode'];
// detectSuperpowers' answer when a harness's plugin listing failed.
export const UNKNOWN = 'unknown';
const cannotCheck = (h) => ({
  harness: h,
  kind: 'superpowers',
  command: null,
  notice: `could not check for superpowers in ${h}; install it yourself if missing`,
});
const SUPERPOWERS = 'superpowers';
// Names this kit had while it was a fork of superpowers.
const OLD_KITS = ['canonspec-agent', 'screen-spec-agent'];
const NEXT_STEP = 'Next: in a project repo, ask your agent to run the canonspec-setup skill.';
const BESIDE =
  'canonspec-kit installs beside superpowers: it adds superpowers where it is missing and never uninstalls, disables or changes superpowers.';

// Commands to install superpowers (see canonspec/docs/harness-install.md for where each
// comes from). The fallbacks run when the first command fails.
const SUPERPOWERS_INSTALL = {
  claude: ['claude', 'plugin', 'install', 'superpowers@anthropic-plugin-directory'],
  codex: ['codex', 'plugin', 'add', 'superpowers@openai-curated'],
  opencode: { configEdit: { key: 'plugin', value: 'superpowers@git+https://github.com/obra/superpowers.git' } },
};
const SUPERPOWERS_FALLBACK = {
  // Older Claude Code names Anthropic's marketplace claude-plugins-official (superpowers' README).
  claude: [['claude', 'plugin', 'install', 'superpowers@claude-plugins-official']],
  // Codex syncs openai-curated itself; without it, superpowers' own marketplace.
  codex: [
    ['codex', 'plugin', 'marketplace', 'add', 'obra/superpowers'],
    ['codex', 'plugin', 'add', 'superpowers@superpowers-dev'],
  ],
};

// The Codex hook entry is ours when its command names this path tail.
export const CODEX_HOOK_MARKER = 'canonspec-kit/codex-session-start.mjs';
const CODEX_HOOK_SCRIPT = 'codex-session-start.mjs';
// Codex spills hook output over ~2,500 tokens to a file unless the handler raises the limit.
// Each addendum part is at most 9,500 characters, well under 5,000 tokens.
const CODEX_TOKENS_PER_PART = 5000;

export function detectHarnesses(pathEnv) {
  const dirs = String(pathEnv ?? '').split(delimiter).filter(Boolean);
  const isExec = (p) => {
    try {
      if (!statSync(p).isFile()) return false;
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  return Object.fromEntries(HARNESSES.map((h) => [h, dirs.some((d) => isExec(join(d, h)))]));
}

const homeOf = (env) => env.HOME || env.USERPROFILE || homedir();

export function defaultConfigHome(env = process.env) {
  return env.XDG_CONFIG_HOME || join(homeOf(env), '.config');
}

export function defaultCodexHome(env = process.env) {
  return env.CODEX_HOME || join(homeOf(env), '.codex');
}

// A stable home for the Codex hook script, which must not move when Codex's plugin cache does.
export function defaultKitDir(env = process.env) {
  return join(homeOf(env), '.canonspec', 'kit', 'canonspec-kit');
}

// OpenCode 2.0.4 and later read plugin specs from `plugins`; older versions from `plugin`.
const OPENCODE_PLUGINS_SINCE = [2, 0, 4];

/** The config key the OpenCode of this `opencode --version` output reads, or null when unknown. */
export function opencodePluginKey(versionOutput) {
  const m = String(versionOutput ?? '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  const v = m.slice(1, 4).map(Number);
  const [a, b, c] = OPENCODE_PLUGINS_SINCE;
  const newer = v[0] !== a ? v[0] > a : v[1] !== b ? v[1] > b : v[2] >= c;
  return newer ? 'plugins' : 'plugin';
}

// The key to write when the version is unknown: the one the config files already use, else plugin.
function opencodeKeyFromConfig(files) {
  for (const file of files) {
    try {
      const cfg = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(cfg?.plugins)) return 'plugins';
      if (Array.isArray(cfg?.plugin)) return 'plugin';
    } catch {
      // missing, JSONC or malformed: says nothing
    }
  }
  return 'plugin';
}

/** The command that installs superpowers into a harness, or the config edit for OpenCode. */
export function superpowersInstallCommand(harness) {
  const c = SUPERPOWERS_INSTALL[harness];
  return Array.isArray(c) ? [...c] : { configEdit: { ...c.configEdit } };
}

/** The commands the installer runs, in order, when superpowersInstallCommand(harness) fails. */
export function superpowersFallbackCommands(harness) {
  return (SUPERPOWERS_FALLBACK[harness] ?? []).map((c) => [...c]);
}

export function planInstall(
  found,
  {
    repoUrl,
    name,
    configHome = defaultConfigHome(),
    codexHome = defaultCodexHome(),
    kitDir = defaultKitDir(),
    scope = 'user',
    only = null,
    cwd = process.cwd(),
    superpowers = {},
    opencodeKey = 'plugin',
  },
) {
  const project = scope === 'project';
  const want = (h) => found[h] && (!only || only.includes(h));
  const opencodeFile = project ? join(cwd, 'opencode.json') : join(configHome, 'opencode', 'opencode.json');
  const plan = [];
  if (want('claude')) {
    const scoped = (c) => (project ? [...c, '--scope', 'project'] : c);
    const at = project ? { cwd } : {};
    if (superpowers.claude === UNKNOWN) plan.push(cannotCheck('claude'));
    else if (!superpowers.claude) {
      plan.push({
        harness: 'claude',
        kind: 'superpowers',
        command: scoped(superpowersInstallCommand('claude')),
        fallback: SUPERPOWERS_FALLBACK.claude.map(scoped),
        ...at,
      });
    }
    // `--marketplace <source>` adds the marketplace first when it is not configured yet.
    plan.push({ harness: 'claude', kind: 'kit', command: scoped(['claude', 'plugin', 'install', name, '--marketplace', repoUrl]), ...at });
  }
  if (want('codex')) {
    if (project) {
      plan.push({
        harness: 'codex',
        command: null,
        skipped: 'Codex has no project scope; skipped (use --scope user to install globally)',
      });
    } else {
      if (superpowers.codex === UNKNOWN) plan.push(cannotCheck('codex'));
      else if (!superpowers.codex) {
        plan.push({
          harness: 'codex',
          kind: 'superpowers',
          command: superpowersInstallCommand('codex'),
          fallback: SUPERPOWERS_FALLBACK.codex.map((c) => [...c]),
        });
      }
      // The marketplace and the plugin both carry the distribution name.
      plan.push({ harness: 'codex', kind: 'kit', command: ['codex', 'plugin', 'marketplace', 'add', repoUrl] });
      plan.push({ harness: 'codex', kind: 'kit', command: ['codex', 'plugin', 'add', `${name}@${name}`] });
      // The SessionStart hook goes into the user's hooks.json. Codex can also load hooks bundled in a
      // plugin; the kit's .codex-plugin sets "hooks": {} so that path stays off (no double injection)
      // until the Codex trial decides between the two.
      plan.push({ harness: 'codex', kind: 'codexHook', hookEdit: { file: join(codexHome, 'hooks.json'), dir: kitDir } });
    }
  }
  if (want('opencode')) {
    if (superpowers.opencode === UNKNOWN) plan.push(cannotCheck('opencode'));
    else if (!superpowers.opencode) {
      plan.push({
        harness: 'opencode',
        kind: 'superpowers',
        command: null,
        configEdit: { file: opencodeFile, ...superpowersInstallCommand('opencode').configEdit, key: opencodeKey },
      });
    }
    plan.push({
      harness: 'opencode',
      kind: 'kit',
      command: null,
      configEdit: { file: opencodeFile, key: opencodeKey, value: `${name}@git+${repoUrl.replace(/\.git$/, '')}.git` },
    });
  }
  return plan;
}

const realRun = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });

// Read-only: the installed plugins of each found harness, as { ids: { claude: [id], codex: [id],
// opencode: [entry] }, unknown: Set<harness> }. Claude and Codex ids are plugin@marketplace;
// OpenCode entries are the config's plugin specs. A harness whose listing failed (the command
// failed or timed out, its output is not the expected JSON, or an OpenCode config is not plain
// JSON) is in `unknown`: what it lists is incomplete, so nobody may conclude something is missing.
// A missing OpenCode config file lists nothing and is not a failure.
// opencodeConfigFile is one path or a list of them.
function listInstalled(found, { run = realRun, opencodeConfigFile } = {}) {
  const ids = { claude: [], codex: [], opencode: [] };
  const unknown = new Set();
  const list = (cmd, pick) => {
    try {
      ids[cmd] = pick(JSON.parse(run(cmd, ['plugin', 'list', '--json'])));
    } catch {
      unknown.add(cmd);
    }
  };
  const shapeError = () => {
    throw new Error('unexpected plugin list shape');
  };
  if (found.claude) list('claude', (j) => (Array.isArray(j) ? j.map((p) => String(p?.id ?? shapeError())) : shapeError()));
  if (found.codex) {
    list('codex', (j) => (Array.isArray(j?.installed) ? j.installed.map((p) => String(p?.pluginId ?? p?.name ?? shapeError())) : shapeError()));
  }
  if (found.opencode) {
    // OpenCode merges the user config and a project's opencode.json; read every one given.
    const files = [opencodeConfigFile ?? join(defaultConfigHome(), 'opencode', 'opencode.json')].flat();
    for (const file of files) {
      if (!existsSync(file)) continue;
      try {
        const cfg = JSON.parse(readFileSync(file, 'utf8'));
        const entries = [cfg.plugin ?? [], cfg.plugins ?? []];
        if (!entries.every(Array.isArray)) shapeError();
        ids.opencode.push(...entries.flat().map(String));
      } catch {
        unknown.add('opencode'); // JSONC, malformed or unreadable
      }
    }
  }
  return { ids, unknown };
}

// The plugin name of an id (name@marketplace) or an OpenCode spec (name@git+url, name@version).
const pluginName = (id) => id.split('@')[0];

/**
 * Whether superpowers is installed in each harness: true (enabled or not: a disabled one is the
 * user's choice), false, or 'unknown' when the harness's listing failed and found none.
 */
export function detectSuperpowers(found, deps = {}) {
  const { ids, unknown } = listInstalled(found, deps);
  return Object.fromEntries(
    HARNESSES.map((h) => [h, ids[h].some((id) => pluginName(id) === SUPERPOWERS) ? true : unknown.has(h) ? UNKNOWN : false]),
  );
}

/** Installed old forks of this kit, as "<harness>:<id>". A failed listing reports none. */
export function detectOldKit(found, deps = {}) {
  const { ids } = listInstalled(found, deps);
  return HARNESSES.flatMap((h) => ids[h].filter((id) => OLD_KITS.includes(pluginName(id))).map((id) => `${h}:${id}`));
}

const splitOldKit = (entry) => {
  const i = entry.indexOf(':');
  return { harness: entry.slice(0, i), id: entry.slice(i + 1) };
};

// Adds `value` to config[key] (array) without touching anything else.
// Returns { status: 'added' | 'exists' | 'skipped', snippet? }.
export function mergeOpencodePlugin(file, key, value) {
  const snippet = JSON.stringify({ [key]: [value] }, null, 2);
  let cfg = {};
  if (existsSync(file)) {
    try {
      cfg = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return { status: 'skipped', snippet }; // JSONC or malformed: do not rewrite
    }
    if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) return { status: 'skipped', snippet };
  }
  if (cfg[key] === undefined) cfg[key] = [];
  if (!Array.isArray(cfg[key])) return { status: 'skipped', snippet };
  if (cfg[key].includes(value)) return { status: 'exists' };
  cfg[key].push(value);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  return { status: 'added' };
}

// Removes `value` from the plugin and plugins lists. Returns 'removed' | 'absent' | 'skipped'.
function removeOpencodePlugin(file, value) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return existsSync(file) ? 'skipped' : 'absent';
  }
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) return 'skipped';
  let removed = false;
  for (const key of ['plugin', 'plugins']) {
    if (!Array.isArray(cfg[key]) || !cfg[key].includes(value)) continue;
    cfg[key] = cfg[key].filter((v) => v !== value);
    removed = true;
  }
  if (!removed) return 'absent';
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  return 'removed';
}

/**
 * The hook command: node on the script, quoted for the shell Codex runs it with ($SHELL -lc on
 * POSIX, %COMSPEC% /C, i.e. cmd.exe, on Windows: codex-rs hooks command_runner.rs). cmd expands
 * %NAME% even inside double quotes and has no escape for it there, so on Windows a script under the
 * user folder is written as %USERPROFILE%/…: cmd expands it once and never re-reads the result, so a
 * %, $ or ` in the folder name stays literal ($ and ` mean nothing to cmd anyway). A script elsewhere
 * with a % in its path is refused.
 */
export function codexHookCommand(scriptPath, platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    let p = scriptPath.replaceAll('\\', '/');
    const home = String(env.USERPROFILE ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
    if (home && p.toLowerCase().startsWith(`${home.toLowerCase()}/`)) p = `%USERPROFILE%${p.slice(home.length)}`;
    if (p.replace(/^%USERPROFILE%/, '').includes('%')) {
      throw new Error(`cannot write a safe Codex hook command for ${scriptPath}: cmd.exe would expand the % in it. Install the kit under your user folder (${env.USERPROFILE ?? '%USERPROFILE%'}).`);
    }
    return `node "${p}"`;
  }
  return `node '${scriptPath.replaceAll("'", "'\\''")}'`;
}

/** Canonspec's SessionStart matcher group for $CODEX_HOME/hooks.json. */
export function codexHookEntry(scriptPath, { partCount, platform = process.platform, env = process.env }) {
  return {
    // As superpowers does for Claude Code: a resumed session already has the context.
    matcher: 'startup|clear|compact',
    hooks: [
      {
        type: 'command',
        command: codexHookCommand(scriptPath, platform, env),
        timeout: 30,
        additionalContextLimit: partCount * CODEX_TOKENS_PER_PART,
      },
    ],
  };
}

const isOurHandler = (h) => typeof h?.command === 'string' && h.command.replaceAll('\\', '/').includes(CODEX_HOOK_MARKER);

// Reads a hooks.json; null when it is not plain JSON of the expected shape.
function readCodexHooks(file) {
  if (!existsSync(file)) return { hooks: {} };
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  data.hooks ??= {};
  if (data.hooks === null || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) return null;
  if (data.hooks.SessionStart !== undefined && !Array.isArray(data.hooks.SessionStart)) return null;
  return data;
}

// Drops our handlers from every SessionStart group, and groups left empty. Returns whether any went.
function dropOurs(data) {
  const groups = data.hooks.SessionStart ?? [];
  let dropped = false;
  const kept = [];
  for (const g of groups) {
    if (!Array.isArray(g?.hooks)) {
      kept.push(g);
      continue;
    }
    const hooks = g.hooks.filter((h) => !isOurHandler(h));
    if (hooks.length === g.hooks.length) kept.push(g);
    else {
      dropped = true;
      if (hooks.length) kept.push({ ...g, hooks });
    }
  }
  data.hooks.SessionStart = kept;
  return dropped;
}

/** Adds Canonspec's SessionStart entry; replaces an older one of ours; keeps everything else. */
export function mergeCodexHook(file, entry) {
  const data = readCodexHooks(file);
  if (!data) return 'skipped';
  const groups = data.hooks.SessionStart ?? [];
  const ours = groups.filter((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurHandler));
  if (ours.length === 1 && JSON.stringify(ours[0]) === JSON.stringify(entry)) return 'exists';
  dropOurs(data);
  data.hooks.SessionStart.push(entry);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return 'added';
}

/** Removes Canonspec's SessionStart handlers and nothing else. Throws on a file it cannot read safely. */
export function removeCodexHook(file) {
  if (!existsSync(file)) return 'absent';
  const data = readCodexHooks(file);
  if (!data) throw new Error(`${file} is not plain JSON of the hooks.json shape; remove the entry whose command contains ${CODEX_HOOK_MARKER} yourself`);
  if (!dropOurs(data)) return 'absent';
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return 'removed';
}

// Copies the hook script and the rendered addendum parts from a built dist's hooks/ to
// dir, then registers the hook. Throws when hooksDir has no parts (a source checkout). Exported for
// the lifecycle benchmark's Codex trial, which installs the hook the way this installer does.
export function installCodexHook({ file, dir }, hooksDir, platform, env) {
  const parts = existsSync(hooksDir) ? readdirSync(hooksDir).filter((f) => /^addendum-\d+\.md$/.test(f)) : [];
  if (parts.length === 0 || !existsSync(join(hooksDir, CODEX_HOOK_SCRIPT))) {
    throw new Error(`no rendered addendum parts in ${hooksDir}; the Codex hook installs from a built dist (canonspec/release/build-dist.mjs)`);
  }
  // Before any copy: a path the command cannot carry safely fails here, leaving the old install as is.
  const entry = codexHookEntry(join(dir, CODEX_HOOK_SCRIPT), { partCount: parts.length, platform, env });
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (/^addendum-\d+\.md$/.test(f)) rmSync(join(dir, f));
  copyFileSync(join(hooksDir, CODEX_HOOK_SCRIPT), join(dir, CODEX_HOOK_SCRIPT));
  for (const f of parts) copyFileSync(join(hooksDir, f), join(dir, f));
  return mergeCodexHook(file, entry);
}

// How to remove an old kit: a command, or the OpenCode config files to drop the entry from.
function oldKitRemoval(entry, opencodeFiles) {
  const { harness, id } = splitOldKit(entry);
  if (harness === 'claude') return { command: ['claude', 'plugin', 'uninstall', id] };
  if (harness === 'codex') return { command: ['codex', 'plugin', 'remove', id] };
  return { configRemove: { files: opencodeFiles, value: id } };
}

const USAGE =
  'Usage: install.mjs [--yes] [--remove-old-kit] [--only claude,codex,opencode] [--scope user|project] [--dry-run] [--repo <git url>]';

export function parseArgs(argv, defaultRepo) {
  const opts = { dryRun: false, repo: defaultRepo, only: null, scope: 'user', yes: false, removeOldKit: false };
  const value = (i, flag, what) => {
    const v = argv[i];
    if (!v || v.startsWith('--')) throw new Error(`${flag} needs ${what}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--remove-old-kit') opts.removeOldKit = true;
    else if (a === '--repo') opts.repo = value(++i, '--repo', 'a git URL');
    else if (a === '--scope') {
      opts.scope = value(++i, '--scope', 'user or project');
      if (!['user', 'project'].includes(opts.scope)) throw new Error(`--scope must be user or project, got: ${opts.scope}`);
    } else if (a === '--only') {
      opts.only = value(++i, '--only', 'a comma-separated list of harnesses').split(',').map((x) => x.trim()).filter(Boolean);
      const bad = opts.only.filter((h) => !HARNESSES.includes(h));
      if (bad.length || opts.only.length === 0) throw new Error(`unknown harness in --only: ${bad.join(', ') || '(empty)'} (choose from ${HARNESSES.join(', ')})`);
    } else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

async function readlinePrompt(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

const realExec = (cmd, args, { cwd } = {}) => spawnSync(cmd, args, { stdio: 'inherit', cwd }).status;
const yes = (answer) => ['y', 'yes'].includes(String(answer ?? '').trim().toLowerCase());

function describe(step) {
  if (step.skipped) return `skip: ${step.skipped}`;
  if (step.notice) return `note: ${step.notice}`;
  const label = step.kind === 'superpowers' ? ' (superpowers is not installed)' : '';
  if (step.command) {
    const fallback = step.fallback ? `; if that fails: ${step.fallback.map((c) => c.join(' ')).join(' && ')}` : '';
    return `$ ${step.command.join(' ')}${step.cwd ? `   (in ${step.cwd})` : ''}${label}${fallback}`;
  }
  if (step.hookEdit) {
    return `copy the SessionStart hook to ${step.hookEdit.dir} and add it to ${step.hookEdit.file} (Codex asks you to trust a new hook once, in /hooks)`;
  }
  return `add "${step.configEdit.value}" to "${step.configEdit.key}" in ${step.configEdit.file}${label}`;
}

export async function main(argv, env = process.env, deps = {}) {
  const log = deps.log ?? ((m) => console.log(m));
  const error = deps.error ?? ((m) => console.error(m));
  const cwd = deps.cwd ?? process.cwd();
  const exec = deps.exec ?? realExec;
  const prompt = deps.prompt ?? readlinePrompt;
  const interactive = deps.isTTY ?? Boolean(process.stdin.isTTY);
  const platform = deps.platform ?? process.platform;
  const binDir = dirname(fileURLToPath(import.meta.url));
  const hooksDir = deps.hooksDir ?? join(binDir, '..', '..', 'hooks');
  const config = JSON.parse(readFileSync(join(binDir, '..', 'kit.config.json'), 'utf8'));
  let opts;
  try {
    opts = parseArgs(argv, config.distRepo);
  } catch (e) {
    error(`${e.message}\n${USAGE}`);
    return 2;
  }
  const found = detectHarnesses(env.PATH);
  const configHome = defaultConfigHome(env);
  const userOpencode = join(configHome, 'opencode', 'opencode.json');
  const opencodeFiles = opts.scope === 'project' ? [userOpencode, join(cwd, 'opencode.json')] : [userOpencode];
  // One read-only `plugin list --json` per harness serves both checks.
  const listed = new Map();
  const listRun = deps.listRun ?? realRun;
  const run = (cmd, args) => {
    if (!listed.has(cmd)) {
      try {
        listed.set(cmd, { out: listRun(cmd, args) });
      } catch (e) {
        listed.set(cmd, { e });
      }
    }
    const r = listed.get(cmd);
    if (r.e) throw r.e;
    return r.out;
  };
  const detectDeps = { run, opencodeConfigFile: opencodeFiles };
  const superpowers = detectSuperpowers(found, detectDeps);
  const oldKits = detectOldKit(found, detectDeps);
  // OpenCode's plugin key follows its version (read-only `opencode --version`); unknown → the key the
  // config already uses, else plugin.
  let opencodeKey = 'plugin';
  if (found.opencode && (!opts.only || opts.only.includes('opencode'))) {
    let version = null;
    try {
      version = listRun('opencode', ['--version']);
    } catch {
      // not answering: unknown
    }
    const target = opts.scope === 'project' ? [join(cwd, 'opencode.json'), userOpencode] : [userOpencode];
    opencodeKey = opencodePluginKey(version) ?? opencodeKeyFromConfig(target);
  }
  const plan = planInstall(found, {
    repoUrl: opts.repo,
    name: config.name,
    configHome,
    codexHome: defaultCodexHome(env),
    kitDir: defaultKitDir(env),
    scope: opts.scope,
    only: opts.only,
    cwd,
    superpowers,
    opencodeKey,
  });
  const targets = HARNESSES.filter((h) => plan.some((s) => s.harness === h));
  if (targets.length === 0) {
    error(`No supported harness found on PATH${opts.only ? ` among --only ${opts.only.join(',')}` : ''} (looked for: ${(opts.only ?? HARNESSES).join(', ')}).`);
    return 1;
  }
  const oldIn = (h) => oldKits.filter((e) => splitOldKit(e).harness === h);

  // Up-front notice.
  log(`Canonspec Kit "${config.name}" (scope: ${opts.scope}) would be installed into:`);
  for (const h of targets) {
    log(`  ${h}:`);
    for (const e of oldIn(h)) {
      const what = !opts.yes
        ? 'if you install, you will be asked whether to remove it once the new kit is in'
        : opts.removeOldKit
          ? 'it will be removed once the new kit is in (--remove-old-kit)'
          : 'it is kept (add --remove-old-kit to remove it)';
      log(`    old kit ${splitOldKit(e).id} found: it duplicates the superpowers skills; ${what}`);
    }
    for (const s of plan.filter((p) => p.harness === h)) log(`    ${describe(s)}`);
  }
  log(BESIDE);
  if (opts.scope === 'project' && !existsSync(join(cwd, '.git'))) {
    log(`warning: ${cwd} is not a git repository root (no .git). Project scope will install here.`);
  }

  if (opts.dryRun) {
    log('\n(dry run: nothing was installed)');
    log(`\n${NEXT_STEP}`);
    return 0;
  }
  if (!opts.yes && !interactive) {
    error('\nNot a terminal and --yes not given: installing nothing.\nre-run with --yes to install non-interactively.');
    return 1;
  }

  const runCommand = (harness, command, cwdOpt) => {
    log(`$ ${command.join(' ')}`);
    const status = exec(command[0], command.slice(1), { cwd: cwdOpt });
    if (status !== 0) error(`${harness}: command failed (exit ${status ?? 'signal'})`);
    return status === 0;
  };

  let failed = false;
  let installedAny = false;
  for (const harness of targets) {
    const steps = plan.filter((s) => s.harness === harness);
    if (steps.every((s) => s.skipped)) {
      log(`== ${harness}: ${steps[0].skipped}`);
      continue;
    }

    // The install question comes first: a user who declines keeps the old kit and is not asked about
    // it, so nobody ends up with neither. An old kit the user agrees to remove goes only after the new
    // kit installed.
    if (!opts.yes && !yes(await prompt(`Install into ${harness} (${opts.scope})? [y/N] `))) {
      log(`== ${harness}: skipped`);
      for (const entry of oldIn(harness)) log(`== ${harness}: kept the old kit ${splitOldKit(entry).id}`);
      continue;
    }
    const toRemove = [];
    for (const entry of oldIn(harness)) {
      const { id } = splitOldKit(entry);
      let remove;
      if (opts.yes) {
        remove = opts.removeOldKit;
        if (!remove) log(`== ${harness}: kept the old kit ${id}; it duplicates the superpowers skills (re-run with --remove-old-kit to remove it)`);
      } else {
        remove = yes(await prompt(`Remove the old kit ${id} from ${harness} once ${config.name} is installed? It duplicates the superpowers skills. [y/N] `));
        if (!remove) log(`== ${harness}: kept the old kit ${id}`);
      }
      if (remove) toRemove.push(entry);
    }
    log(`== ${harness}`);
    let harnessOk = true;
    for (const step of steps) {
      if (step.notice) {
        log(`note: ${step.notice}`);
        continue;
      }
      let ok = true;
      if (step.command) {
        ok = runCommand(harness, step.command, step.cwd);
        if (!ok && step.fallback) {
          log(`${harness}: trying the fallback`);
          ok = step.fallback.every((c) => runCommand(harness, c, step.cwd));
        }
        if (!ok && step.kind === 'superpowers') {
          error(`${harness}: could not install superpowers; install it as https://github.com/obra/superpowers#installation says, then re-run.`);
        }
      } else if (step.hookEdit) {
        log(describe(step));
        try {
          const status = installCodexHook(step.hookEdit, hooksDir, platform, env);
          if (status === 'skipped') {
            ok = false;
            error(`could not edit ${step.hookEdit.file} safely (not plain JSON of the hooks.json shape). Add the SessionStart entry yourself:\n${JSON.stringify(codexHookEntry(join(step.hookEdit.dir, CODEX_HOOK_SCRIPT), { partCount: 1, platform, env }), null, 2)}`);
          } else log(status === 'added' ? 'done (review and trust it with /hooks in Codex)' : 'already present');
        } catch (e) {
          ok = false;
          error(`${harness}: ${e.message}`);
        }
      } else {
        const { file, key, value } = step.configEdit;
        log(`add "${value}" to "${key}" in ${file}`);
        const r = mergeOpencodePlugin(file, key, value);
        if (r.status === 'added') log('done');
        else if (r.status === 'exists') log('already present');
        else log(`could not edit ${file} safely (not plain JSON). Add this yourself:\n${r.snippet}`);
      }
      if (!ok) {
        failed = true;
        harnessOk = false;
        error(`${harness}: skipping the rest of this harness.`);
        break;
      }
      installedAny = true;
    }

    for (const entry of toRemove) {
      const { id } = splitOldKit(entry);
      if (!harnessOk) {
        log(`== ${harness}: kept the old kit ${id}: ${config.name} did not install, so removing it would leave neither`);
        continue;
      }
      const r = oldKitRemoval(entry, opencodeFiles);
      if (r.command) {
        if (!runCommand(harness, r.command, opts.scope === 'project' ? cwd : undefined)) failed = true;
      } else {
        for (const file of r.configRemove.files) {
          const status = removeOpencodePlugin(file, id);
          if (status === 'removed') log(`removed "${id}" from ${file}`);
          else if (status === 'skipped') {
            failed = true;
            error(`could not edit ${file} safely (not plain JSON). Remove "${id}" from its plugin list yourself.`);
          }
        }
      }
    }
  }
  if (installedAny || !failed) log(`\n${NEXT_STEP}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
