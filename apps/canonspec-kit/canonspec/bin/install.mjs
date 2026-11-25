#!/usr/bin/env node
// Installer: asks before installing the Canonspec plugins into each harness found on PATH
// (Claude Code, Codex, OpenCode). Never installs silently. Zero dependencies, Node >= 22.
//
// One question per run decides what goes in: "Do you use the agent to write code?" No →
// the `canonspec` plugin only. Yes → also `canonspec-dev`, which installs beside superpowers:
// where superpowers is missing the installer adds it, and it never uninstalls, disables or
// changes it. An old kit is offered for removal, and asked about first: a fork
// (canonspec-agent, screen-spec-agent) duplicates the superpowers skills; the single-plugin
// canonspec-kit is what canonspec + canonspec-dev replace.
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
import { basename, delimiter, join, dirname } from 'node:path';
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
// The two plugins (canonspec/lib/layout.mjs PLUGINS; the installer ships alone, so it names them here).
const CORE = 'canonspec';
const DEV = 'canonspec-dev';
// The kit before the split: one plugin, canonspec + canonspec-dev in one.
const SINGLE_KIT = 'canonspec-kit';
// The marketplace both plugins are in (canonspec/lib/layout.mjs MARKETPLACE); same name as the old single plugin.
const MARKETPLACE = 'canonspec-kit';
// Names this kit had while it was a fork of superpowers, then the single-plugin kit.
const FORK_KITS = ['canonspec-agent', 'screen-spec-agent'];
const OLD_KITS = [...FORK_KITS, SINGLE_KIT];
const NEXT_STEP = 'Next: in a project repo, ask your agent to set up Canonspec (the setup skill).';
const CODE_QUESTION = 'Do you use the agent to write code?';
const CODE_QUESTION_HELP =
  'Yes also installs canonspec-dev (with superpowers): the agent reads the spec before planning, asks before drifting from it and checks the work before done. No installs canonspec only (specs, client Q&A, test cases, test runs and results; for BrSE and QA).';
const BESIDE = {
  dev: 'canonspec-dev installs beside superpowers: the installer adds superpowers where it is missing and never uninstalls, disables or changes superpowers.',
  core: 'canonspec works without superpowers: the installer does not add it, and never uninstalls, disables or changes superpowers.',
};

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

const CODEX_HOOK_SCRIPT = 'codex-session-start.mjs';
const BRIEF_SCRIPT = 'session-brief.mjs';
// A Codex hook entry is a plugin's when its command names `<plugin>/codex-session-start.mjs`: each plugin's
// hook lives in <kit dir>/<plugin>/. The single-plugin kit's entry is recognised so a re-install removes it.
const codexHookMarker = (plugin) => `${plugin}/${CODEX_HOOK_SCRIPT}`;
export const CODEX_HOOK_MARKER = [CORE, DEV, SINGLE_KIT].map(codexHookMarker);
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

// A stable home for the Codex hook scripts (one folder per plugin), which must not move when Codex's
// plugin cache does.
export function defaultKitDir(env = process.env) {
  return join(homeOf(env), '.canonspec', 'kit');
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

// The OpenCode entry: the package spec, with the option that turns on the dev part (canonspec-dev's
// skills and addendum) for a dev install. OpenCode passes it to the plugin (harness-install.md,
// "Two plugins").
// The `plugin` list takes a [spec, options] tuple; the V2 `plugins` list (OpenCode 2.0.4+) takes
// { package, options } instead and rejects the tuple (OpenCode 2.3.2 drops it: "skipped malformed
// recognized value"). harness-install.md, "Two plugins (2026-11-20, installs)".
export function opencodeEntry(repoUrl, dev, key = 'plugin') {
  const spec = `${CORE}@git+${repoUrl.replace(/\.git$/, '')}.git`;
  if (!dev) return spec;
  return key === 'plugins' ? { package: spec, options: { canonspecDev: true } } : [spec, { canonspecDev: true }];
}

export function planInstall(
  found,
  {
    repoUrl,
    marketplace = MARKETPLACE,
    dev = false,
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
  // canonspec first: Codex has no plugin dependency field, so canonspec-dev's dependency is the installer's job.
  const plugins = dev ? [CORE, DEV] : [CORE];
  const plan = [];
  if (want('claude')) {
    const scoped = (c) => (project ? [...c, '--scope', 'project'] : c);
    const at = project ? { cwd } : {};
    // superpowers only for canonspec-dev; canonspec does not use it.
    if (dev && superpowers.claude === UNKNOWN) plan.push(cannotCheck('claude'));
    else if (dev && !superpowers.claude) {
      plan.push({
        harness: 'claude',
        kind: 'superpowers',
        command: scoped(superpowersInstallCommand('claude')),
        fallback: SUPERPOWERS_FALLBACK.claude.map(scoped),
        ...at,
      });
    }
    // A machine with the old single-plugin kit has the marketplace cached with only that plugin; the new
    // plugins are not found until it is refreshed (checked 2026-11-20). Best effort: a marketplace that is
    // not added yet has nothing to refresh, and `--marketplace <source>` below adds it.
    plan.push({ harness: 'claude', kind: 'refresh', optional: true, command: ['claude', 'plugin', 'marketplace', 'update', marketplace], ...at });
    for (const plugin of plugins) {
      plan.push({ harness: 'claude', kind: 'kit', plugin, command: scoped(['claude', 'plugin', 'install', plugin, '--marketplace', repoUrl]), ...at });
    }
  }
  if (want('codex')) {
    if (project) {
      plan.push({
        harness: 'codex',
        command: null,
        skipped: 'Codex has no project scope; skipped (use --scope user to install globally)',
      });
    } else {
      if (dev && superpowers.codex === UNKNOWN) plan.push(cannotCheck('codex'));
      else if (dev && !superpowers.codex) {
        plan.push({
          harness: 'codex',
          kind: 'superpowers',
          command: superpowersInstallCommand('codex'),
          fallback: SUPERPOWERS_FALLBACK.codex.map((c) => [...c]),
        });
      }
      plan.push({ harness: 'codex', kind: 'kit', command: ['codex', 'plugin', 'marketplace', 'add', repoUrl] });
      // `marketplace add` on a marketplace already added keeps its old snapshot (see the Claude step above).
      // Codex refuses to upgrade a local-path marketplace; that is fine, it is read in place.
      plan.push({ harness: 'codex', kind: 'refresh', optional: true, command: ['codex', 'plugin', 'marketplace', 'upgrade', marketplace] });
      for (const plugin of plugins) plan.push({ harness: 'codex', kind: 'kit', plugin, command: ['codex', 'plugin', 'add', `${plugin}@${marketplace}`] });
      // Each plugin's SessionStart hook goes into the user's hooks.json. Codex can also load hooks bundled
      // in a plugin; each .codex-plugin sets "hooks": {} so that path stays off (no double injection).
      const file = join(codexHome, 'hooks.json');
      for (const plugin of plugins) plan.push({ harness: 'codex', kind: 'codexHook', hookEdit: { file, dir: join(kitDir, plugin), plugin } });
      // Not coding: a canonspec-dev hook left from an earlier install would keep injecting its addendum.
      if (!dev) plan.push({ harness: 'codex', kind: 'codexHook', hookRemove: { file, dir: join(kitDir, DEV), plugin: DEV } });
    }
  }
  if (want('opencode')) {
    // superpowers before canonspec in the list: OpenCode loads plugins in order.
    if (dev && superpowers.opencode === UNKNOWN) plan.push(cannotCheck('opencode'));
    else if (dev && !superpowers.opencode) {
      plan.push({
        harness: 'opencode',
        kind: 'superpowers',
        command: null,
        configEdit: { file: opencodeFile, ...superpowersInstallCommand('opencode').configEdit, key: opencodeKey },
      });
    }
    plan.push({ harness: 'opencode', kind: 'kit', command: null, configEdit: { file: opencodeFile, key: opencodeKey, value: opencodeEntry(repoUrl, dev, opencodeKey) } });
  }
  return plan;
}

// An OpenCode plugin entry is a spec string or a [spec, options] tuple.
// (V2's `plugins` list also takes { package, options }.)
const specOf = (entry) => (Array.isArray(entry) ? entry[0] : entry !== null && typeof entry === 'object' ? entry.package : entry);
// The options of an entry in either form, or undefined for a plain spec.
const optionsOf = (entry) => (Array.isArray(entry) ? entry[1] : entry !== null && typeof entry === 'object' ? entry.options : undefined);

const realRun = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });

// Read-only: the installed plugins of each found harness, as { ids: { claude: [id], codex: [id],
// opencode: [entry] }, unknown: Set<harness> }. Claude and Codex ids are plugin@marketplace;
// OpenCode entries are the config's plugin specs. A harness whose listing failed (the command
// failed or timed out, its output is not the expected JSON, or an OpenCode config is not plain
// JSON) is in `unknown`: what it lists is incomplete, so nobody may conclude something is missing.
// A missing OpenCode config file lists nothing and is not a failure.
// opencodeConfigFile is one path or a list of them. opencodeDev: an OpenCode canonspec entry carries
// the dev option (OpenCode's only sign of a dev install: one package serves both plugins).
function listInstalled(found, { run = realRun, opencodeConfigFile } = {}) {
  const ids = { claude: [], codex: [], opencode: [] };
  const unknown = new Set();
  let opencodeDev = false;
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
        ids.opencode.push(...entries.flat().map((e) => String(specOf(e))));
        opencodeDev ||= entries.flat().some((e) => pluginName(String(specOf(e))) === CORE && optionsOf(e)?.canonspecDev === true);
      } catch {
        unknown.add('opencode'); // JSONC, malformed or unreadable
      }
    }
  }
  return { ids, unknown, opencodeDev };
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

/** Installed old kits (the forks, and the single-plugin canonspec-kit), as "<harness>:<id>". A failed listing reports none. */
export function detectOldKit(found, deps = {}) {
  const { ids } = listInstalled(found, deps);
  return HARNESSES.flatMap((h) => ids[h].filter((id) => OLD_KITS.includes(pluginName(id))).map((id) => `${h}:${id}`));
}

/**
 * Whether canonspec-dev looks installed: listed in Claude or Codex, the dev option on OpenCode's entry,
 * or (Codex) its user-level hook entry or hook folder. A failed listing finds nothing.
 */
function devInstalled(found, deps, { codexHooksFile, kitDir }) {
  const { ids, opencodeDev } = listInstalled(found, deps);
  if (opencodeDev || HARNESSES.some((h) => ids[h].some((id) => pluginName(id) === DEV))) return true;
  if (!found.codex) return false;
  if (existsSync(join(kitDir, DEV))) return true;
  const hooks = readCodexHooks(codexHooksFile);
  return Boolean(hooks?.hooks.SessionStart?.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isHookOf([DEV]))));
}

const splitOldKit = (entry) => {
  const i = entry.indexOf(':');
  return { harness: entry.slice(0, i), id: entry.slice(i + 1) };
};

// Two OpenCode specs name the same plugin when they match up to a #ref.
const sameSpec = (a, b) => typeof a === 'string' && typeof b === 'string' && a.split('#')[0] === b.split('#')[0];

// Adds `value` (a spec, a [spec, options] tuple, or a { package, options } object) to config[key] (array) without touching anything
// else. An entry of the same spec, under either key and in either form, is replaced: switching between
// a dev and a core-only install never leaves two. Returns { status: 'added' | 'updated' | 'exists' |
// 'skipped', snippet? }.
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
  const same = (e) => sameSpec(specOf(e), specOf(value));
  const lists = ['plugin', 'plugins'].filter((k) => Array.isArray(cfg[k]));
  const matches = lists.flatMap((k) => cfg[k].filter(same));
  if (matches.length === 1 && cfg[key].some((e) => JSON.stringify(e) === JSON.stringify(value))) return { status: 'exists' };
  for (const k of lists) cfg[k] = cfg[k].filter((e) => !same(e));
  cfg[key].push(value);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  return { status: matches.length ? 'updated' : 'added' };
}

// Removes the entries of spec `value` (exactly, in either form) from the plugin and plugins lists.
// Returns 'removed' | 'absent' | 'skipped'.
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
    if (!Array.isArray(cfg[key]) || !cfg[key].some((e) => specOf(e) === value)) continue;
    cfg[key] = cfg[key].filter((e) => specOf(e) !== value);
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

// Whether a handler is one of these plugins' hooks: its command names /<plugin>/codex-session-start.mjs.
const isHookOf = (plugins) => (h) =>
  typeof h?.command === 'string' && plugins.some((p) => h.command.replaceAll('\\', '/').includes(`/${codexHookMarker(p)}`));
const OUR_HOOKS = [CORE, DEV, SINGLE_KIT];
const checkPlugin = (plugin) => {
  if (![CORE, DEV].includes(plugin)) throw new Error(`unknown plugin ${plugin} for a Codex hook (choose ${CORE} or ${DEV})`);
};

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

// Drops the handlers `isOurs` matches from every SessionStart group, and groups left empty. Returns whether any went.
function dropOurs(data, isOurs) {
  const groups = data.hooks.SessionStart ?? [];
  let dropped = false;
  const kept = [];
  for (const g of groups) {
    if (!Array.isArray(g?.hooks)) {
      kept.push(g);
      continue;
    }
    const hooks = g.hooks.filter((h) => !isOurs(h));
    if (hooks.length === g.hooks.length) kept.push(g);
    else {
      dropped = true;
      if (hooks.length) kept.push({ ...g, hooks });
    }
  }
  data.hooks.SessionStart = kept;
  return dropped;
}

/**
 * Adds a plugin's SessionStart entry; replaces an older one of that plugin and the single-plugin kit's;
 * keeps the other plugin's and everything else.
 */
export function mergeCodexHook(file, entry, plugin) {
  checkPlugin(plugin);
  const data = readCodexHooks(file);
  if (!data) return 'skipped';
  const replaces = isHookOf([plugin, SINGLE_KIT]);
  const groups = data.hooks.SessionStart ?? [];
  const ours = groups.filter((g) => Array.isArray(g?.hooks) && g.hooks.some(replaces));
  if (ours.length === 1 && JSON.stringify(ours[0]) === JSON.stringify(entry)) return 'exists';
  dropOurs(data, replaces);
  data.hooks.SessionStart.push(entry);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return 'added';
}

/**
 * Removes the SessionStart handlers of the given plugins (default: both, and the single-plugin kit's) and
 * nothing else. Throws on a file it cannot read safely.
 */
export function removeCodexHook(file, plugins = OUR_HOOKS) {
  if (!existsSync(file)) return 'absent';
  const data = readCodexHooks(file);
  if (!data) {
    throw new Error(`${file} is not plain JSON of the hooks.json shape; remove the entry whose command contains ${plugins.map(codexHookMarker).join(' or ')} yourself`);
  }
  if (!dropOurs(data, isHookOf(plugins))) return 'absent';
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return 'removed';
}

// Copies a plugin's hook script and rendered addendum parts from its hooks/ in a built dist
// (plugins/<plugin>/hooks/) to dir, then registers the hook. dir must end in <plugin>/, the folder the
// entry is recognised by. Throws when hooksDir has no parts (a source checkout). Exported for the
// lifecycle benchmark's Codex trial, which installs the hooks the way this installer does.
export function installCodexHook({ file, dir, plugin }, hooksDir, platform, env) {
  checkPlugin(plugin);
  if (basename(dir) !== plugin) throw new Error(`the ${plugin} hook must be copied to a folder named ${plugin}, got ${dir}`);
  const parts = existsSync(hooksDir) ? readdirSync(hooksDir).filter((f) => /^addendum-\d+\.md$/.test(f)) : [];
  if (parts.length === 0 || !existsSync(join(hooksDir, CODEX_HOOK_SCRIPT))) {
    throw new Error(`no rendered addendum parts in ${hooksDir}; the Codex hook installs from a built dist (canonspec/release/build-dist.mjs)`);
  }
  // Before any copy: a path the command cannot carry safely fails here, leaving the old install as is.
  // The brief adds at most one part's worth of text.
  const partCount = parts.length + (existsSync(join(hooksDir, BRIEF_SCRIPT)) ? 1 : 0);
  const entry = codexHookEntry(join(dir, CODEX_HOOK_SCRIPT), { partCount, platform, env });
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (/^addendum-\d+\.md$/.test(f)) rmSync(join(dir, f));
  copyFileSync(join(hooksDir, CODEX_HOOK_SCRIPT), join(dir, CODEX_HOOK_SCRIPT));
  for (const f of parts) copyFileSync(join(hooksDir, f), join(dir, f));
  // The canonspec plugin's project brief, which the hook script imports when it is next to it.
  if (existsSync(join(hooksDir, BRIEF_SCRIPT))) copyFileSync(join(hooksDir, BRIEF_SCRIPT), join(dir, BRIEF_SCRIPT));
  else rmSync(join(dir, BRIEF_SCRIPT), { force: true });
  return mergeCodexHook(file, entry, plugin);
}

// How to remove an old kit: a command, or the OpenCode config files to drop the entry from.
function oldKitRemoval(entry, opencodeFiles) {
  const { harness, id } = splitOldKit(entry);
  if (harness === 'claude') return { command: ['claude', 'plugin', 'uninstall', id] };
  if (harness === 'codex') return { command: ['codex', 'plugin', 'remove', id] };
  return { configRemove: { files: opencodeFiles, value: id } };
}

const USAGE =
  'Usage: install.mjs [--yes] [--dev | --no-dev] [--remove-old-kit] [--only claude,codex,opencode] [--scope user|project] [--dry-run] [--repo <git url>]';

export function parseArgs(argv, defaultRepo) {
  const opts = { dryRun: false, repo: defaultRepo, only: null, scope: 'user', yes: false, removeOldKit: false, dev: null };
  const value = (i, flag, what) => {
    const v = argv[i];
    if (!v || v.startsWith('--')) throw new Error(`${flag} needs ${what}`);
    return v;
  };
  const setDev = (dev) => {
    if (opts.dev !== null && opts.dev !== dev) throw new Error('--dev and --no-dev cannot both be given');
    opts.dev = dev;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--remove-old-kit') opts.removeOldKit = true;
    else if (a === '--dev') setDev(true);
    else if (a === '--no-dev') setDev(false);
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

// A quiet call has stdio ignored, so a git credential or passphrase prompt would hang with nothing on screen:
// it gets a timeout, and a killed call has status null, which callers count as a failure.
const QUIET_TIMEOUT_MS = 60000;
export const realExec = (cmd, args, { cwd, quiet, timeoutMs = QUIET_TIMEOUT_MS } = {}) =>
  spawnSync(cmd, args, { stdio: quiet ? 'ignore' : 'inherit', cwd, ...(quiet ? { timeout: timeoutMs } : {}) }).status;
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
    return `copy the ${step.hookEdit.plugin} SessionStart hook to ${step.hookEdit.dir} and add it to ${step.hookEdit.file} (Codex asks you to trust a new hook once, in /hooks)`;
  }
  if (step.hookRemove) return `remove the ${step.hookRemove.plugin} SessionStart hook from ${step.hookRemove.file}, if there is one, and ${step.hookRemove.dir}`;
  return `add ${JSON.stringify(step.configEdit.value)} to "${step.configEdit.key}" in ${step.configEdit.file}${label}`;
}

// Why an old kit is offered for removal.
const whyRemove = (id) =>
  pluginName(id) === SINGLE_KIT ? `${CORE} and ${DEV} replace it` : 'it duplicates the superpowers skills';

export async function main(argv, env = process.env, deps = {}) {
  const log = deps.log ?? ((m) => console.log(m));
  const error = deps.error ?? ((m) => console.error(m));
  const cwd = deps.cwd ?? process.cwd();
  const exec = deps.exec ?? realExec;
  const prompt = deps.prompt ?? readlinePrompt;
  const interactive = deps.isTTY ?? Boolean(process.stdin.isTTY);
  const platform = deps.platform ?? process.platform;
  const binDir = dirname(fileURLToPath(import.meta.url));
  // The dist root: each plugin's hooks are in plugins/<plugin>/hooks/.
  const distDir = deps.distDir ?? join(binDir, '..', '..');
  const config = JSON.parse(readFileSync(join(binDir, '..', 'kit.config.json'), 'utf8'));
  let opts;
  try {
    opts = parseArgs(argv, config.distRepo);
  } catch (e) {
    error(`${e.message}\n${USAGE}`);
    return 2;
  }
  const found = detectHarnesses(env.PATH);
  const targets = HARNESSES.filter((h) => found[h] && (!opts.only || opts.only.includes(h)));
  if (targets.length === 0) {
    error(`No supported harness found on PATH${opts.only ? ` among --only ${opts.only.join(',')}` : ''} (looked for: ${(opts.only ?? HARNESSES).join(', ')}).`);
    return 1;
  }
  const configHome = defaultConfigHome(env);
  const userOpencode = join(configHome, 'opencode', 'opencode.json');
  const opencodeFiles = opts.scope === 'project' ? [userOpencode, join(cwd, 'opencode.json')] : [userOpencode];
  // One read-only `plugin list --json` per harness serves every check.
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
  if (targets.includes('opencode')) {
    let version = null;
    try {
      version = listRun('opencode', ['--version']);
    } catch {
      // not answering: unknown
    }
    const target = opts.scope === 'project' ? [join(cwd, 'opencode.json'), userOpencode] : [userOpencode];
    opencodeKey = opencodePluginKey(version) ?? opencodeKeyFromConfig(target);
  }

  // The code question, once per run. Yes is suggested when the dev kit is already there: the
  // single-plugin canonspec-kit was it, and a re-run over canonspec-dev should not drop it by default.
  const kitDir = defaultKitDir(env);
  const codexHome = defaultCodexHome(env);
  const devKitInstalled =
    oldKits.some((e) => pluginName(splitOldKit(e).id) === SINGLE_KIT) || devInstalled(found, detectDeps, { codexHooksFile: join(codexHome, 'hooks.json'), kitDir });
  let dev = opts.dev;
  // Whether the person (or a flag) answered; a taken default never removes anything a failed listing hid.
  let answered = dev !== null;
  if (dev === null && !opts.dryRun && !opts.yes && interactive) {
    log(CODE_QUESTION_HELP);
    const answer = String((await prompt(`${CODE_QUESTION} ${devKitInstalled ? '[Y/n]' : '[y/N]'} `)) ?? '').trim();
    answered = answer !== '';
    dev = answer === '' ? devKitInstalled : yes(answer);
  } else if (dev === null) {
    dev = devKitInstalled;
    const why = devKitInstalled ? ', since the canonspec-dev kit is installed' : '';
    log(`${CODE_QUESTION} ${dev ? 'yes' : 'no'} (the default${why}; ${dev ? '--no-dev installs canonspec only' : '--dev also installs canonspec-dev and superpowers'}).`);
  }
  const plugins = dev ? [CORE, DEV] : [CORE];

  let plan = planInstall(found, {
    repoUrl: opts.repo,
    marketplace: config.name,
    dev,
    configHome,
    codexHome,
    kitDir,
    scope: opts.scope,
    only: opts.only,
    cwd,
    superpowers,
    opencodeKey,
  });
  // A defaulted no in a harness whose listing failed: canonspec-dev may be there unseen, so nothing of it is removed.
  const { unknown, ids: listedIds } = listInstalled(found, detectDeps);
  if (!answered) {
    plan = plan.map((s) =>
      s.hookRemove && unknown.has(s.harness)
        ? { harness: s.harness, kind: 'note', notice: `could not list the Codex plugins; a ${DEV} hook, if there is one, is kept (--no-dev removes it)` }
        : s,
    );
  }
  const oldIn = (h) => oldKits.filter((e) => splitOldKit(e).harness === h);

  // Up-front notice.
  log(`Canonspec: ${plugins.join(' and ')} (scope: ${opts.scope}) would be installed into:`);
  for (const h of targets) {
    log(`  ${h}:`);
    for (const e of oldIn(h)) {
      const what = !opts.yes
        ? 'if you install, you will be asked whether to remove it once the new plugins are in'
        : opts.removeOldKit
          ? 'it will be removed once the new plugins are in (--remove-old-kit)'
          : 'it is kept (add --remove-old-kit to remove it)';
      log(`    old kit ${splitOldKit(e).id} found: ${whyRemove(splitOldKit(e).id)}; ${what}`);
    }
    for (const s of plan.filter((p) => p.harness === h)) log(`    ${describe(s)}`);
    // A core-only run never uninstalls canonspec-dev; where it is installed it keeps loading, so say how to remove it.
    if (!dev && (h === 'claude' || h === 'codex')) {
      for (const id of listedIds[h].filter((i) => pluginName(i) === DEV)) {
        const remove = h === 'claude' ? `claude plugin uninstall ${id}` : `codex plugin remove ${id}`;
        log(`    note: ${DEV} (${id}) is installed in ${h}; it was kept and still loads there. To remove it: ${remove}`);
      }
    }
  }
  log(dev ? BESIDE.dev : BESIDE.core);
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
    // plugins installed.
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
        if (!remove) log(`== ${harness}: kept the old kit ${id}; ${whyRemove(id)} (re-run with --remove-old-kit to remove it)`);
      } else {
        remove = yes(await prompt(`Remove the old kit ${id} from ${harness} once the new plugins are installed (${whyRemove(id)})? [y/N] `));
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
      if (step.optional) {
        log(`$ ${step.command.join(' ')}`);
        const status = exec(step.command[0], step.command.slice(1), { cwd: step.cwd, quiet: true });
        if (status !== 0) log(`(${harness}: could not refresh the marketplace (fine for a new or local one); continuing)`);
        continue;
      }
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
        const { plugin, dir } = step.hookEdit;
        try {
          const status = installCodexHook(step.hookEdit, join(distDir, 'plugins', plugin, 'hooks'), platform, env);
          if (status === 'skipped') {
            ok = false;
            error(`could not edit ${step.hookEdit.file} safely (not plain JSON of the hooks.json shape). Add the SessionStart entry yourself:\n${JSON.stringify(codexHookEntry(join(dir, CODEX_HOOK_SCRIPT), { partCount: 1, platform, env }), null, 2)}`);
          } else {
            log(status === 'added' ? 'done (review and trust it with /hooks in Codex)' : 'already present');
            // The single-plugin kit's entry went with this merge; its copied hook goes too.
            const oldDir = join(dirname(dir), SINGLE_KIT);
            if (existsSync(oldDir)) {
              rmSync(oldDir, { recursive: true, force: true });
              log(`removed the old kit's hook folder ${oldDir}`);
            }
          }
        } catch (e) {
          ok = false;
          error(`${harness}: ${e.message}`);
        }
      } else if (step.hookRemove) {
        const { file, dir, plugin } = step.hookRemove;
        try {
          if (removeCodexHook(file, [plugin]) === 'removed') log(`removed the ${plugin} SessionStart hook from ${file}`);
          rmSync(dir, { recursive: true, force: true });
        } catch (e) {
          ok = false;
          error(`${harness}: ${e.message}`);
        }
      } else {
        const { file, key, value } = step.configEdit;
        log(`add ${JSON.stringify(value)} to "${key}" in ${file}`);
        const r = mergeOpencodePlugin(file, key, value);
        if (r.status === 'added') log('done');
        else if (r.status === 'updated') log('done (replaced the earlier entry)');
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

    // An old kit that stays shows its skills a second time beside the new plugins.
    if (harnessOk) {
      for (const entry of oldIn(harness).filter((e) => !toRemove.includes(e))) {
        const { id } = splitOldKit(entry);
        const r = oldKitRemoval(entry, opencodeFiles);
        const how = r.command ? r.command.join(' ') : `remove "${id}" from the plugin list in ${r.configRemove.files.join(' or ')}`;
        log(`== ${harness}: the old kit ${id} is still installed, so its skills will show twice beside the new plugins until it is removed: ${how} (or re-run with --remove-old-kit)`);
      }
    }

    for (const entry of toRemove) {
      const { id } = splitOldKit(entry);
      if (!harnessOk) {
        log(`== ${harness}: kept the old kit ${id}: the new plugins did not install, so removing it would leave neither`);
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
