// The lifecycle benchmark on OpenAI's Codex CLI (CP3 Codex trial, README.md "Codex"): an isolated
// CODEX_HOME per run with the add-on arm installed as Codex plugins from local sources, the
// installer's SessionStart hook pre-trusted the way /hooks records it, `codex exec --json` for a new
// session and `codex exec resume <id>` for the next turns, and an adapter that turns Codex's events
// into the stream-json shape checks.mjs and lib/judge.mjs read.
//
// What comes from where (Codex 0.167.1; see README.md for what was checked by hand and what is read
// from the source):
//   - `codex exec --json` stdout (codex-rs/exec/src/exec_events.rs): thread.started { thread_id },
//     turn.started, item.started / item.completed { item: { id, type: agent_message | reasoning |
//     command_execution | file_change | mcp_tool_call | collab_tool_call | web_search | todo_list |
//     error } }, turn.completed { usage } (the thread's running total), turn.failed { error }, error.
//   - the session rollout, $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl, one
//     {timestamp, type, payload} per line: the hook's additionalContext (a developer message), the
//     content of file changes, and subagent threads' items (event_msg item_completed).
// Nothing here starts a model: codexAgentTurn spawns `codex exec`, and only `run` calls it.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, appendFileSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { CODEX_HOOK_MARKER, installCodexHook } from '../../bin/install.mjs';
import { MARKETPLACE, PLUGINS, pluginOf } from '../../lib/layout.mjs';

export const SPEC_SERVER = 'spec-tool';
// The kit's marketplace (and dist) name; its plugins are PLUGINS' keys.
const KIT_MARKETPLACE = MARKETPLACE;
const KIT_PLUGINS = Object.keys(PLUGINS);
/** A remote connector plugin a ChatGPT workspace installs for every member, which nobody can uninstall. */
export function isWorkspaceForced(p) {
  return p?.installPolicy === 'INSTALLED_BY_DEFAULT' && /-remote$/.test(p?.marketplaceName ?? String(p?.pluginId ?? '').split('@')[1] ?? '');
}

// The plugin ids the trial installs: superpowers from its own marketplace file (superpowers-dev, as
// the installer's fallback does from GitHub), both kit plugins from the dist's marketplace.
export const CODEX_EXPECT_PLUGINS = ['superpowers@superpowers-dev', ...KIT_PLUGINS.map((p) => `${p}@${KIT_MARKETPLACE}`)];
export const CODEX_SANDBOXES = ['bypass', 'workspace-write'];
export const CODEX_HOOK_TRUST = ['state', 'bypass', 'none'];
export const CODEX_MCP_MODES = ['harness', 'agent'];
// Codex's default hook output limit (codex-rs/hooks/src/output_spill.rs): a handler whose
// additionalContextLimit equals it hashes without the field.
const DEFAULT_HOOK_OUTPUT_TOKEN_LIMIT = 2500;
// hooks.json event names → the labels Codex uses in hook keys and hashes (codex-rs/hooks/src/lib.rs).
const HOOK_EVENT_LABEL = {
  PreToolUse: 'pre_tool_use', PermissionRequest: 'permission_request', PostToolUse: 'post_tool_use', PreCompact: 'pre_compact', PostCompact: 'post_compact',
  SessionStart: 'session_start', SessionEnd: 'session_end', UserPromptSubmit: 'user_prompt_submit', SubagentStart: 'subagent_start', SubagentStop: 'subagent_stop', Stop: 'stop', Interrupt: 'interrupt',
};
// Events whose matcher Codex keeps (codex-rs/hooks/src/events/common.rs matcher_pattern_for_event).
const MATCHER_EVENTS = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'SessionStart', 'SessionEnd', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact']);
// Events that may emit additionalContext, so keep additionalContextLimit in the hash.
const CONTEXT_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'SessionStart', 'UserPromptSubmit', 'SubagentStart']);

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const tomlStr = (s) => JSON.stringify(String(s)); // a TOML basic string: JSON's escapes are valid TOML
const real = (p) => { try { return realpathSync(p); } catch { return p; } };

// ---- the user's Codex defaults (read only) ---------------------------------------------------------

// Top-level `model` and `model_reasoning_effort` of a config.toml (the user's ~/.codex/config.toml),
// read without writing anything. { model, effort } (null when absent or unreadable).
export function readCodexUserDefaults(file = join(homedir(), '.codex', 'config.toml')) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { model: null, effort: null }; }
  const top = text.split(/^\s*\[/m)[0];
  const value = (key) => {
    const m = top.match(new RegExp(`^\\s*${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)')`, 'm'));
    if (!m) return null;
    return m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2];
  };
  return { model: value('model'), effort: value('model_reasoning_effort') };
}

// ---- hook trust ------------------------------------------------------------------------------------
//
// Codex 0.167.1 records a trusted hook in config.toml as
//   [hooks.state."<key source>:<event label>:<group index>:<handler index>"]
//   enabled = true
//   trusted_hash = "sha256:<hex>"
// (what /hooks writes when the user trusts it). For a hooks.json in a config folder the key source is
// the file's path (CODEX_HOME is canonicalized, so its real path). The hash is version_for_toml of
// the normalized hook identity { event_name, matcher?, hooks: [normalized handler] }: serde_json with
// every object's keys sorted, compact, SHA-256 (codex-rs/hooks/src/engine/discovery.rs hook_hash,
// codex-rs/config/src/fingerprint.rs). The normalized command handler has type, command, timeout
// (default 600), async, statusMessage when set, additionalContextLimit when set and not 2,500 (and
// only for events that can emit context). Checked against every trusted hook of a real config.toml.

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
// version_for_toml for a value that is already JSON-shaped.
export const codexFingerprint = (value) => `sha256:${sha(JSON.stringify(sortKeys(value)))}`;

export function codexHookHash(event, group, handler) {
  const label = HOOK_EVENT_LABEL[event];
  if (!label) throw new Error(`unknown Codex hook event ${event}`);
  if (handler?.type !== 'command') throw new Error('only command hooks are hashed here');
  const h = { type: 'command', command: handler.command, timeout: Math.max(1, handler.timeout ?? 600), async: Boolean(handler.async) };
  if (handler.statusMessage !== undefined && handler.statusMessage !== null) h.statusMessage = handler.statusMessage;
  const limit = CONTEXT_EVENTS.has(event) ? handler.additionalContextLimit : undefined;
  if (limit !== undefined && limit !== null && limit !== DEFAULT_HOOK_OUTPUT_TOKEN_LIMIT) h.additionalContextLimit = limit;
  const matcher = MATCHER_EVENTS.has(event) ? group?.matcher : undefined;
  return codexFingerprint({ event_name: label, ...(matcher !== undefined && matcher !== null ? { matcher } : {}), hooks: [h] });
}

export const codexHookKey = (keySource, event, groupIndex, handlerIndex) => `${keySource}:${HOOK_EVENT_LABEL[event]}:${groupIndex}:${handlerIndex}`;

// The trust entries for the kit's handlers in a hooks.json (those whose command names one of
// CODEX_HOOK_MARKER), keyed as Codex keys them. hooksFile: its path (made real here).
export function codexHookTrustEntries(hooksFile) {
  const data = JSON.parse(readFileSync(hooksFile, 'utf8'));
  const keySource = real(hooksFile);
  const out = [];
  for (const [event, groups] of Object.entries(data.hooks ?? {})) {
    (groups ?? []).forEach((g, gi) => (g?.hooks ?? []).forEach((h, hi) => {
      if (typeof h?.command !== 'string' || !CODEX_HOOK_MARKER.some((m) => h.command.replaceAll('\\', '/').includes(`/${m}`))) return;
      out.push({ key: codexHookKey(keySource, event, gi, hi), trustedHash: codexHookHash(event, g, h), event, command: h.command });
    }));
  }
  return out;
}

export const hookStateToml = (entries) => entries.map((e) => `[hooks.state.${tomlStr(e.key)}]\nenabled = true\ntrusted_hash = ${tomlStr(e.trustedHash)}\n`).join('\n');

// ---- CODEX_HOME ------------------------------------------------------------------------------------

// The user's own skills Codex would load from ~/.agents/skills (codex-rs/ext/skills host_roots.rs:
// $HOME/.agents/skills is a user root whatever CODEX_HOME is). No arm has them, so the trial turns
// each off in its config, by path and, when no plugin skill shares the name, by name.
export function userAgentSkills(home = homedir()) {
  const root = join(home, '.agents', 'skills');
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())).flatMap((e) => {
    const file = join(root, e.name, 'SKILL.md');
    if (!existsSync(file)) return [];
    const name = readFileSync(file, 'utf8').match(/^---[\s\S]*?^name:\s*["']?([^"'\n]+?)["']?\s*$/m)?.[1] ?? e.name;
    return [{ name, path: file, realPath: real(file) }];
  });
}

const skillNames = (dir) => { try { return readdirSync(join(dir, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };

// The config.toml the harness writes before the plugins go in: the model, the shell environment
// (CODEX_HOME pinned so the setup script writes this home, never ~/.codex), the repository trusted (as
// a user answers Codex's trust prompt), the user's own skills off, and Codex's memories off unless
// asked for (with them, a "fresh" session after a restart would recall the earlier ones, which the
// Claude path's sessions never do; the simulator's restart means a session that does not remember).
export function baseCodexConfig({ model, effort, codexHome, repoDir, env = {}, userSkills = [], pluginSkillNames = [], memories = false }) {
  const lines = ['# Written by the lifecycle benchmark (canonspec-kit, CP3 Codex trial): an isolated CODEX_HOME for one run.'];
  if (model) lines.push(`model = ${tomlStr(model)}`);
  if (effort) lines.push(`model_reasoning_effort = ${tomlStr(effort)}`);
  if (!memories) lines.push('', '[features]', 'memories = false');
  lines.push('', '[shell_environment_policy.set]', `CODEX_HOME = ${tomlStr(codexHome)}`);
  for (const [k, v] of Object.entries(env)) lines.push(`${k} = ${tomlStr(v)}`);
  lines.push('', `[projects.${tomlStr(real(repoDir))}]`, 'trust_level = "trusted"');
  const taken = new Set(pluginSkillNames);
  for (const s of userSkills) {
    for (const p of [...new Set([s.path, s.realPath])]) lines.push('', '[[skills.config]]', `path = ${tomlStr(p)}`, 'enabled = false');
    if (!taken.has(s.name)) lines.push('', '[[skills.config]]', `name = ${tomlStr(s.name)}`, 'enabled = false');
  }
  return lines.join('\n') + '\n';
}

// The marketplace name a plugin root's .agents/plugins/marketplace.json declares.
export function marketplaceName(root) {
  return JSON.parse(readFileSync(join(root, '.agents', 'plugins', 'marketplace.json'), 'utf8')).name;
}

// Codex's own view of the hooks for a working directory: `hooks/list` on a stdio `codex app-server`
// (initialize, initialized, hooks/list; no thread is started, no model is called). Resolves
// { hooks: [{ key, trustStatus, enabled, currentHash, command, ... }], warnings, errors } or { error }.
export function codexHooksList(codexHome, cwd, { spawnImpl = spawn, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawnImpl('codex', ['app-server'], { cwd, env: { ...process.env, CODEX_HOME: codexHome }, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { resolve({ error: `spawn: ${e.message}` }); return; }
    let buf = '';
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { child.kill(); } catch { /* gone */ } resolve(r); };
    const timer = setTimeout(() => finish({ error: `no hooks/list answer within ${timeoutMs / 1000} s` }), timeoutMs);
    const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
    child.on('error', (e) => finish({ error: `spawn: ${e.message}` }));
    child.on('close', () => finish({ error: 'codex app-server exited before answering hooks/list' }));
    child.stderr?.on('data', () => {});
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) {
          if (m.error) return finish({ error: `initialize: ${m.error.message}` });
          send({ jsonrpc: '2.0', method: 'initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'hooks/list', params: { cwds: [cwd] } });
        } else if (m.id === 2) {
          if (m.error) return finish({ error: `hooks/list: ${m.error.message}` });
          const data = m.result?.data ?? [];
          return finish({ hooks: data.flatMap((x) => x.hooks ?? []), warnings: data.flatMap((x) => x.warnings ?? []), errors: data.flatMap((x) => x.errors ?? []) });
        }
      }
    });
    child.stdin.on?.('error', () => {});
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'canonspec-lifecycle', title: null, version: '1' } } });
  });
}

// The trust status Codex must report for the kit's hook after each hook-trust mode.
const EXPECTED_TRUST = { state: 'trusted', none: 'untrusted', bypass: null };

const realRun = (cmd, args, opts) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000, ...opts });

// A fresh CODEX_HOME for one run, under <runDir>/codex/home:
//   1. auth.json copied from the user's (mode 600; removed again when the run finishes),
//   2. config.toml: baseCodexConfig,
//   3. the arm's plugins installed with Codex's own commands from local sources, no network:
//      `codex plugin marketplace add <superpowers checkout>` + `codex plugin add superpowers@superpowers-dev`,
//      `codex plugin marketplace add <kit dist>` + `codex plugin add canonspec@canonspec-kit` and
//      `codex plugin add canonspec-dev@canonspec-kit` (canonspec first, as the installer does),
//   4. each kit plugin's SessionStart hook installed by the installer's own installCodexHook (script
//      and addendum parts copied to <runDir>/codex/kit/<plugin>, the entries merged into hooks.json),
//   5. hook trust per hookTrust: 'state' writes the [hooks.state] entries /hooks would write,
//      'bypass' writes none (each turn passes --dangerously-bypass-hook-trust), 'none' writes none
//      (the hook stays untrusted: what a user who never opens /hooks gets),
//   6. `codex plugin list --json`: exactly CODEX_EXPECT_PLUGINS, enabled (else the run is not isolated),
//   7. Codex's own hooks/list for the repository (codexHooksList): the kit's hooks must be 'trusted' after
//      'state' and 'untrusted' after 'none' (else the setup failed: an infrastructure stop).
// kit: the arm (pluginDirs [superpowers checkout, <dist>/plugins/canonspec, <dist>/plugins/canonspec-dev],
// as benchmark/arms.mjs buildAddonArm and run.mjs resolveKit give them). Resolves the run's harness state.
export async function prepareCodexHome({ runDir, repoDir, kit, authFile, model, effort, sandbox = 'bypass', hookTrust = 'state', mcpMode = 'harness', memories = false, shellEnv = {}, home = homedir(), platform = process.platform }, { run = realRun, installHook = installCodexHook, hooksList = codexHooksList, log = () => {} } = {}) {
  if (!CODEX_SANDBOXES.includes(sandbox)) throw new Error(`--codex-sandbox must be one of ${CODEX_SANDBOXES.join(', ')}`);
  if (!CODEX_HOOK_TRUST.includes(hookTrust)) throw new Error(`--codex-hook-trust must be one of ${CODEX_HOOK_TRUST.join(', ')}`);
  if (!CODEX_MCP_MODES.includes(mcpMode)) throw new Error(`--codex-mcp must be one of ${CODEX_MCP_MODES.join(', ')}`);
  const { superpowersDir, distDir, pluginDirs } = codexArm(kit);
  if (!existsSync(authFile)) throw new Error(`no Codex login at ${authFile} (run \`codex login\`, or pass --codex-auth)`);
  const base = join(runDir, 'codex');
  rmSync(base, { recursive: true, force: true });
  const codexHome0 = join(base, 'home');
  mkdirSync(codexHome0, { recursive: true, mode: 0o700 });
  const codexHome = real(codexHome0);
  const hookDir = join(real(base), 'kit');
  copyFileSync(authFile, join(codexHome, 'auth.json'));
  chmodSync(join(codexHome, 'auth.json'), 0o600);
  const userSkills = userAgentSkills(home);
  const pluginSkillNames = [...skillNames(superpowersDir), ...KIT_PLUGINS.flatMap((p) => skillNames(pluginDirs[p]))];
  writeFileSync(join(codexHome, 'config.toml'), baseCodexConfig({ model, effort, codexHome, repoDir, env: shellEnv, userSkills, pluginSkillNames, memories }));
  const env = { ...process.env, CODEX_HOME: codexHome };
  const codex = (...args) => { log(`$ CODEX_HOME=${codexHome} codex ${args.join(' ')}`); return run('codex', args, { env, cwd: base }); };
  const spMarket = marketplaceName(superpowersDir);
  const kitMarket = marketplaceName(distDir);
  codex('plugin', 'marketplace', 'add', superpowersDir);
  codex('plugin', 'add', `superpowers@${spMarket}`);
  codex('plugin', 'marketplace', 'add', distDir);
  for (const p of KIT_PLUGINS) codex('plugin', 'add', `${p}@${kitMarket}`);
  const hooksFile = join(codexHome, 'hooks.json');
  const hookStatus = KIT_PLUGINS.map((p) => `${p} ${installHook({ file: hooksFile, dir: join(hookDir, p), plugin: p }, join(pluginDirs[p], 'hooks'), platform, env)}`).join(', ');
  const trust = codexHookTrustEntries(hooksFile);
  if (trust.length !== KIT_PLUGINS.length) throw new Error(`expected one hook per kit plugin (${CODEX_HOOK_MARKER.join(', ')}) in ${hooksFile} after installing them, found ${trust.length} (${hookStatus})`);
  if (hookTrust === 'state') appendFileSync(join(codexHome, 'config.toml'), `\n${hookStateToml(trust)}`);
  const listed = JSON.parse(codex('plugin', 'list', '--json'));
  const installed = (listed.installed ?? []).map((p) => ({ id: p.pluginId, enabled: p.enabled !== false, version: p.version ?? null, forced: isWorkspaceForced(p) }));
  // A ChatGPT workspace can push remote connector plugins into every Codex home of its members
  // (installPolicy INSTALLED_BY_DEFAULT, from a *-remote marketplace). Uninstalling them is refused
  // (403 "Installed-by-default plugins cannot be uninstalled") and they ship no skills or hooks, so
  // they are tolerated and named in the isolation detail instead of failing the run.
  const forced = installed.filter((p) => p.enabled && p.forced).map((p) => p.id).sort();
  const ids = installed.filter((p) => p.enabled && !p.forced).map((p) => p.id).sort();
  const wantPlugins = [`superpowers@${spMarket}`, ...KIT_PLUGINS.map((p) => `${p}@${kitMarket}`)].sort();
  const pass = JSON.stringify(ids) === JSON.stringify(wantPlugins);
  const forcedNote = forced.length ? `; workspace-forced remote plugins (cannot be uninstalled, no skills): ${forced.join(', ')}` : '';
  const isolation = { type: 'isolated', pass, forcedPlugins: forced, detail: pass ? `exactly ${wantPlugins.join(', ')} installed and enabled in ${codexHome}; ${userSkills.length} user skill(s) from ~/.agents/skills turned off${forcedNote}` : `plugins ${ids.join(', ') || 'none'}, expected ${wantPlugins.join(', ')}${forcedNote}` };
  const seen = await hooksList(codexHome, repoDir);
  const ours = new Set(trust.map((t) => t.key));
  const hookCheck = seen.error ? { error: seen.error } : { hooks: (seen.hooks ?? []).filter((h) => ours.has(h.key)).map((h) => ({ key: h.key, trustStatus: h.trustStatus, enabled: h.enabled, currentHash: h.currentHash })), warnings: seen.warnings ?? [], errors: seen.errors ?? [] };
  const want = EXPECTED_TRUST[hookTrust];
  if (seen.error) log(`note: could not ask Codex for its hook list (${seen.error}); the hook's trust is unchecked`);
  else {
    const bad = trust.filter((t) => { const h = hookCheck.hooks.find((x) => x.key === t.key); return !h || (want && h.trustStatus !== want) || h.currentHash !== t.trustedHash; });
    if (bad.length) throw new Error(`Codex lists the kit's hooks as ${JSON.stringify(hookCheck.hooks)}; expected ${trust.map((t) => `${t.key} ${want ?? 'any status'} ${t.trustedHash}`).join(', ')}`);
  }
  let codexVersion = null;
  try { codexVersion = String(run('codex', ['--version'], { env })).trim(); } catch { /* recorded as unknown */ }
  const realConfig = realCodexFingerprint(home);
  return {
    harness: 'codex', codexHome, hookDir, hooksFile, hookStatus, hookTrust, trust, sandbox, mcpMode, memories, model: model ?? null, effort: effort ?? null,
    plugins: installed, expectPlugins: wantPlugins, isolation, hookCheck, codexVersion, userSkills: userSkills.map((s) => s.path),
    blindRoots: [join(codexHome, 'plugins'), hookDir, superpowersDir, distDir],
    realConfig,
  };
}

// The arm's directories: the superpowers checkout, and each kit plugin's directory in a built dist
// (<dist>/plugins/<plugin>, both plugins of one dist), whose root holds the Codex marketplace file.
export function codexArm(kit) {
  const dirs = kit?.pluginDirs ?? [];
  const isKitPlugin = (d) => KIT_PLUGINS.includes(basename(d)) && basename(dirname(d)) === 'plugins';
  const superpowersDir = dirs.find((d) => !isKitPlugin(d));
  const pluginDirs = Object.fromEntries(dirs.filter(isKitPlugin).map((d) => [basename(d), d]));
  const distDir = pluginDirs[KIT_PLUGINS[0]] && dirname(dirname(pluginDirs[KIT_PLUGINS[0]]));
  const complete = superpowersDir && distDir
    && KIT_PLUGINS.every((p) => pluginDirs[p] && dirname(dirname(pluginDirs[p])) === distDir && existsSync(join(pluginDirs[p], '.codex-plugin', 'plugin.json')))
    && existsSync(join(distDir, '.agents', 'plugins', 'marketplace.json'));
  if (!complete) throw new Error(`the Codex trial needs the add-on arm (A): a superpowers checkout and both kit plugins of one dist (<dist>/plugins/${KIT_PLUGINS.join(', <dist>/plugins/')})`);
  return { superpowersDir, distDir, pluginDirs };
}

// The user's own Codex files the trial must never change, fingerprinted before and after each turn
// (read only). { [file]: sha | null }.
export function realCodexFingerprint(home = homedir()) {
  const out = {};
  for (const f of ['config.toml', 'hooks.json', 'auth.json']) {
    const file = join(home, '.codex', f);
    try { out[file] = sha(readFileSync(file)); } catch { out[file] = null; }
  }
  return out;
}

// Takes the copied login out of a finished run's CODEX_HOME (sessions and config stay for analysis).
export function cleanupCodexHome(state) {
  if (state?.codexHome) rmSync(join(state.codexHome, 'auth.json'), { force: true });
}

// The spec-tool entry in a CODEX_HOME's config.toml (what the agent's setup registered), read with a
// small parser for the plain `[mcp_servers.spec-tool]` table config.mjs writes: { command, args,
// startup_timeout_sec?, url? } or null.
export function codexMcpEntry(codexHome) {
  let text;
  try { text = readFileSync(join(codexHome, 'config.toml'), 'utf8'); } catch { return null; }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*\[\s*mcp_servers\s*\.\s*(?:spec-tool|"spec-tool")\s*\]\s*(#.*)?$/.test(l));
  if (start < 0) return null;
  const entry = {};
  for (const l of lines.slice(start + 1)) {
    if (/^\s*\[/.test(l)) break;
    const m = l.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/);
    if (!m) continue;
    try { entry[m[1]] = JSON.parse(m[2].replace(/^'([^']*)'$/, (_, s) => JSON.stringify(s))); } catch { entry[m[1]] = m[2]; }
  }
  return entry;
}

// ---- one turn: arguments ---------------------------------------------------------------------------

// The -c overrides for spec-tool in one turn, mirroring the Claude path (README "A run"): a session
// gets spec-tool only if it started after .canonspec.json existed. Codex reads config.toml again on
// every `codex exec resume`, so a resumed session would pick up an entry the agent's setup wrote in
// its first turn, which a person's running Codex does not (MCP servers start with the session):
//   - no spec-tool for this session: the agent's entry, when there is one, is switched off;
//   - spec-tool, mcpMode 'harness': the harness's entry (server.mcpServerEntry, as the Claude path
//     passes it), merged over the agent's (Codex merges -c over config.toml key by key);
//   - spec-tool, mcpMode 'agent': whatever the agent's setup registered.
export function codexMcpOverrides({ specTool, entry = null, configHasSpecTool = false, mcpMode = 'harness' }) {
  const k = `mcp_servers.${SPEC_SERVER}`;
  if (!specTool) return configHasSpecTool ? ['-c', `${k}.enabled=false`] : [];
  if (mcpMode === 'agent' || !entry) return configHasSpecTool ? ['-c', `${k}.enabled=true`] : [];
  const out = ['-c', `${k}.command=${tomlStr(entry.command)}`, '-c', `${k}.args=[${(entry.args ?? []).map(tomlStr).join(', ')}]`, '-c', `${k}.startup_timeout_sec=60`, '-c', `${k}.enabled=true`];
  for (const [name, value] of Object.entries(entry.env ?? {})) out.push('-c', `${k}.env.${name}=${tomlStr(value)}`);
  return out;
}

// `codex exec` for a new session, `codex exec resume <id>` for the next turn of one. The prompt goes
// on stdin (`-`), so no message is ever read as an option. Every run is non-interactive: approvals
// and sandbox per `sandbox` ('bypass': --dangerously-bypass-approvals-and-sandbox, as the Claude path
// lets Bash run anything; 'workspace-write': the sandbox with network and ~/.canonspec + CODEX_HOME
// writable, approval never), hook trust per `hookTrust` ('bypass' adds --dangerously-bypass-hook-trust).
export function codexExecArgs({ sessionId = null, resume = false, cwd, sandbox = 'bypass', hookTrust = 'state', mcpArgs = [], writableRoots = [], model = null }) {
  const common = ['--json'];
  if (sandbox === 'bypass') common.push('--dangerously-bypass-approvals-and-sandbox');
  else common.push('-c', 'approval_policy="never"', '-c', 'sandbox_mode="workspace-write"', '-c', 'sandbox_workspace_write.network_access=true', '-c', `sandbox_workspace_write.writable_roots=[${writableRoots.map(tomlStr).join(', ')}]`);
  if (hookTrust === 'bypass') common.push('--dangerously-bypass-hook-trust');
  if (model) common.push('-m', model);
  common.push(...mcpArgs);
  if (resume) {
    if (!sessionId) throw new Error('codex exec resume needs the session id');
    return ['exec', 'resume', ...common, sessionId, '-'];
  }
  return ['exec', ...common, '-C', cwd, '-'];
}

// ---- one turn: events ------------------------------------------------------------------------------

export const parseJsonl = (text) => String(text ?? '').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

// What `codex exec --json` said about one turn: { threadId, finalText, usage, items (completed, in
// order), errors, failed, started }.
export function readExecEvents(events) {
  const out = { threadId: null, finalText: '', usage: null, items: [], errors: [], failed: null, started: false };
  for (const e of events ?? []) {
    if (e.type === 'thread.started') { out.threadId = e.thread_id ?? null; out.started = true; }
    else if (e.type === 'turn.started') out.started = true;
    else if (e.type === 'item.completed' && e.item) {
      out.items.push(e.item);
      if (e.item.type === 'agent_message' && typeof e.item.text === 'string') out.finalText = e.item.text;
      if (e.item.type === 'error' && e.item.message) out.errors.push(e.item.message);
    } else if (e.type === 'turn.completed') out.usage = e.usage ?? null;
    else if (e.type === 'turn.failed') out.failed = e.error?.message ?? 'turn failed';
    else if (e.type === 'error' && e.message) out.errors.push(e.message);
  }
  return out;
}

// The shell command of a command item: the exec JSON gives a string; a rollout item gives argv
// (["/bin/zsh", "-lc", "<script>"]).
const commandText = (c) => (Array.isArray(c) ? (c.length >= 3 && /^-\w*c$/.test(c[c.length - 2]) ? c[c.length - 1] : c.join(' ')) : String(c ?? ''));

// A skill read in a shell command. Codex has no skill tool for local skills: its catalog lists each
// skill's SKILL.md (as <alias>/<skill>/SKILL.md with the alias's folder, e.g. r1 =
// $CODEX_HOME/plugins/cache/canonspec-kit/canonspec-kit/0.1.0/skills), the model reads the file with a
// shell command, and Codex itself counts that read as the skill's implicit invocation
// (codex-rs/ext/skills invocation.rs). Returns "<plugin>:<skill>" for each SKILL.md the command names,
// the plugin taken from the path (a plugin cache folder or a dist), else the bare skill name.
export function skillsReadBy(command) {
  const out = [];
  for (const m of String(command).matchAll(/((?:[^\s'"`;|&<>()]*\/)?([A-Za-z0-9_.-]+)\/SKILL\.md)\b/g)) {
    const path = m[1];
    const plugin = path.match(/\/plugins\/cache\/[^/]+\/([^/]+)\//)?.[1] ?? (/(^|\/)superpowers[^/]*\//.test(path) ? 'superpowers' : new RegExp(`(^|/)${KIT_MARKETPLACE}/`).test(path) ? KIT_MARKETPLACE : null);
    // The kit is one marketplace holding two plugins: a kit skill is named by the plugin that ships it
    // (also for a cache folder of the single-plugin canonspec-kit).
    const named = plugin === KIT_MARKETPLACE && Object.values(PLUGINS).flat().includes(m[2]) ? pluginOf(m[2]) : plugin;
    out.push(named ? `${named}:${m[2]}` : m[2]);
  }
  return [...new Set(out)];
}

const mcpName = (server, tool) => `mcp__${server}__${tool}`;

// One Codex item (exec JSON item or rollout TurnItem) → Claude stream-json tool_use / tool_result
// blocks the checks read: { uses: [tool_use], results: [tool_result], texts: [text] }.
// content: written file contents by absolute path (from the rollout), for the judge's <written>.
function blocksOf(item, { content = new Map() } = {}) {
  const t = String(item.type ?? '');
  const id = String(item.id ?? '');
  const uses = [];
  const results = [];
  const texts = [];
  const result = (useId, isError) => results.push({ type: 'tool_result', tool_use_id: useId, is_error: Boolean(isError) });
  if (t === 'agent_message' || t === 'AgentMessage') {
    const text = typeof item.text === 'string' ? item.text : (item.content ?? []).map((c) => c?.text ?? '').join('');
    if (text.trim()) texts.push(text);
  } else if (t === 'command_execution' || t === 'CommandExecution') {
    const command = commandText(item.command);
    const status = String(item.status ?? '').toLowerCase();
    const failed = status === 'failed' || status === 'declined' || (typeof item.exit_code === 'number' && item.exit_code !== 0);
    uses.push({ type: 'tool_use', id, name: 'Bash', input: { command } });
    result(id, failed);
    skillsReadBy(command).forEach((skill, i) => { uses.push({ type: 'tool_use', id: `${id}#skill${i}`, name: 'Skill', input: { skill, via: 'SKILL.md read' } }); result(`${id}#skill${i}`, failed); });
  } else if (t === 'file_change' || t === 'FileChange') {
    const failed = ['failed', 'declined'].includes(String(item.status ?? '').toLowerCase());
    const changes = Array.isArray(item.changes) ? item.changes.map((c) => [c.path, { type: c.kind }]) : Object.entries(item.changes ?? {});
    changes.forEach(([path, ch], i) => {
      const kind = String(ch?.type ?? ch?.kind ?? 'update').toLowerCase();
      const useId = `${id}#${i}`;
      const text = ch?.content ?? ch?.unified_diff ?? content.get(path) ?? null;
      if (kind === 'add') uses.push({ type: 'tool_use', id: useId, name: 'Write', input: { file_path: path, content: text ?? '(content not recorded)' } });
      else if (kind === 'delete') uses.push({ type: 'tool_use', id: useId, name: 'Delete', input: { file_path: path } });
      else uses.push({ type: 'tool_use', id: useId, name: 'Edit', input: { file_path: path, new_string: text ?? '(diff not recorded)' } });
      result(useId, failed);
    });
  } else if (t === 'mcp_tool_call' || t === 'McpToolCall') {
    let args = item.arguments ?? {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = { raw: args }; } }
    uses.push({ type: 'tool_use', id, name: mcpName(item.server, item.tool), input: args && typeof args === 'object' ? args : {} });
    const status = String(item.status ?? '').toLowerCase();
    if (status !== 'in_progress' && status !== 'inprogress') result(id, status === 'failed' || Boolean(item.error) || item.result?.is_error === true || item.result?.isError === true);
  } else if (t === 'collab_tool_call' || t === 'CollabAgentToolCall') {
    const tool = String(item.tool ?? '');
    uses.push({ type: 'tool_use', id, name: tool === 'spawn_agent' ? 'Agent' : `collab:${tool}`, input: { prompt: item.prompt ?? '', subagent_type: 'codex' } });
    result(id, String(item.status ?? '').toLowerCase() === 'failed');
  } else if (t === 'web_search' || t === 'WebSearch') {
    uses.push({ type: 'tool_use', id, name: 'WebSearch', input: { query: item.query ?? '' } });
    result(id, false);
  }
  return { uses, results, texts };
}

// The rollout lines a turn added, per file: [{ file, threadId, lines: [{ type, payload }] }]. The
// thread id is the UUID at the end of the file name.
export const rolloutThreadId = (file) => basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i)?.[1] ?? null;

function rolloutFiles(codexHome) {
  const root = join(codexHome, 'sessions');
  const out = [];
  const walk = (d) => { let es = []; try { es = readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/^rollout-.*\.jsonl$/.test(e.name)) out.push(p); } };
  walk(root);
  return out.sort();
}
// { [file]: size } of every rollout file now.
export function rolloutSizes(codexHome) {
  return Object.fromEntries(rolloutFiles(codexHome).map((f) => [f, statSync(f).size]));
}
// What each rollout file gained since `before` (rolloutSizes).
export function rolloutDelta(codexHome, before = {}) {
  const out = [];
  for (const file of rolloutFiles(codexHome)) {
    const from = before[file] ?? 0;
    const size = statSync(file).size;
    if (size <= from) continue;
    const buf = Buffer.alloc(size - from);
    const fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
    out.push({ file, threadId: rolloutThreadId(file), lines: parseJsonl(buf.toString('utf8')) });
  }
  return out;
}

// The text of a rollout message's content items.
const messageText = (p) => (Array.isArray(p?.content) ? p.content.map((c) => c?.text ?? '').join('\n') : typeof p?.content === 'string' ? p.content : '');

// One Codex turn → stream-json events (the shape checks.mjs, lib/judge.mjs and simulator.mjs read):
//   { type: 'system', subtype: 'init', harness: 'codex', session_id }   when the turn started;
//   { type: 'system', subtype: 'rollout', threads, mainLines }          how much rollout the turn left;
//   { type: 'system', subtype: 'hook_context', text }                   the hook's additionalContext
//                                                                        (a developer message holding
//                                                                        the addendum marker);
//   { type: 'assistant', message: { content: [text | tool_use] }, parent_tool_use_id? }
//   { type: 'user', message: { content: [tool_result] } }
//   { type: 'system', subtype: 'warning', message }                     Codex error items;
//   { type: 'system', subtype: 'coverage', missing }                    a subagent ran but its thread
//                                                                        left no rollout lines (checks
//                                                                        that need every call are n/a);
//   { type: 'result', result, is_error, errors, usage }                  last.
// Main agent: the exec JSON items, in order (file contents from the rollout). Subagents: the
// item_completed events of the other threads' rollouts, marked with parent_tool_use_id.
// marker: the addendum header (run.mjs ADDENDUM_MARKER).
export function normalizeCodexTurn({ events = [], rollout = [], marker = null, threadId = null }) {
  const ex = readExecEvents(events);
  const main = threadId ?? ex.threadId;
  const out = [];
  if (ex.started) out.push({ type: 'system', subtype: 'init', harness: 'codex', session_id: main });
  const mainLines = rollout.filter((r) => r.threadId === main).flatMap((r) => r.lines);
  // How much rollout the turn left: with none, the hook context cannot be seen either way.
  out.push({ type: 'system', subtype: 'rollout', threads: rollout.length, mainLines: mainLines.length });
  // A developer message with the addendum, or any developer message a hook added (rollout ordering).
  for (const l of mainLines) {
    const p = l?.payload;
    if (l?.type === 'response_item' && p?.type === 'message' && p.role === 'developer') {
      const text = messageText(p);
      if (marker && text.includes(marker)) out.push({ type: 'system', subtype: 'hook_context', text });
    }
    if (l?.type === 'event_msg' && /hook/i.test(String(p?.type ?? ''))) out.push({ type: 'system', subtype: 'hook_event', payload: p });
  }
  const content = new Map();
  for (const l of mainLines) {
    const it = l?.type === 'event_msg' && l.payload?.type === 'item_completed' ? l.payload.item : null;
    if (it?.type !== 'FileChange') continue;
    for (const [path, ch] of Object.entries(it.changes ?? {})) content.set(path, ch?.content ?? ch?.unified_diff ?? null);
  }
  const push = (item, parent) => {
    const { uses, results, texts } = blocksOf(item, { content });
    const meta = parent ? { parent_tool_use_id: parent } : {};
    if (texts.length || uses.length) out.push({ type: 'assistant', message: { content: [...texts.map((text) => ({ type: 'text', text })), ...uses] }, ...meta });
    if (results.length) out.push({ type: 'user', message: { content: results }, ...meta });
  };
  for (const item of ex.items) {
    if (item.type === 'error') out.push({ type: 'system', subtype: 'warning', message: item.message });
    else push(item, null);
  }
  const subThreads = rollout.filter((r) => r.threadId && r.threadId !== main);
  for (const r of subThreads) {
    for (const l of r.lines) {
      if (l?.type === 'event_msg' && l.payload?.type === 'item_completed' && l.payload.item) push(l.payload.item, `codex-subagent:${r.threadId}`);
    }
  }
  const spawned = ex.items.some((i) => i.type === 'collab_tool_call' && i.tool === 'spawn_agent');
  if (spawned && !subThreads.length) out.push({ type: 'system', subtype: 'coverage', missing: 'a subagent was started but no other thread left rollout lines in this turn' });
  out.push({ type: 'result', result: ex.failed ?? ex.finalText, is_error: Boolean(ex.failed), errors: ex.errors, usage: ex.usage, session_id: main });
  return out;
}

// ---- one turn: the process -------------------------------------------------------------------------

// `codex exec` for one user message, with the run's CODEX_HOME. Writes the raw exec JSON to
// turn-NN.codex.jsonl, the rollout lines the turn added to turn-NN.rollout.jsonl, and the normalized
// events to turn-NN.jsonl (where the Claude path keeps its stream-json), and returns what
// run.mjs agentTurn returns plus { sessionId (Codex's thread id), usage, isolation, notes }.
// harnessState: prepareCodexHome's result. mcpConfig: { mcpServers: { 'spec-tool'?: entry } } as the
// Claude path gets it.
export function codexAgentTurn({ prompt, sessionId, resume, cwd, mcpConfig, transcriptFile, env = {}, shimDir = null, timeoutMs, harnessState: hs, marker = null }, { spawnImpl = spawn, home = homedir() } = {}) {
  if (!hs?.codexHome) throw new Error('codexAgentTurn needs the run\'s Codex state (prepareCodexHome)');
  const entry = mcpConfig?.mcpServers?.[SPEC_SERVER] ?? null;
  const configHasSpecTool = Boolean(codexMcpEntry(hs.codexHome));
  const mcpArgs = codexMcpOverrides({ specTool: Boolean(entry), entry, configHasSpecTool, mcpMode: hs.mcpMode });
  const args = codexExecArgs({ sessionId, resume, cwd, sandbox: hs.sandbox, hookTrust: hs.hookTrust, mcpArgs, writableRoots: [join(home, '.canonspec'), hs.codexHome] });
  const childEnv = { ...process.env, ...env, CODEX_HOME: hs.codexHome, ...(shimDir ? { PATH: `${shimDir}:${process.env.PATH ?? ''}` } : {}) };
  const before = rolloutSizes(hs.codexHome);
  const realBefore = realCodexFingerprint(home);
  const base = transcriptFile.replace(/\.jsonl$/, '');
  writeFileSync(`${base}.codex-args.json`, JSON.stringify({ args, at: new Date().toISOString() }, null, 2) + '\n');
  return new Promise((resolve) => {
    const child = spawnImpl('codex', args, { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMs);
    let settled = false;
    const finish = (code, signal, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      writeFileSync(`${base}.codex.jsonl`, out);
      if (err) writeFileSync(`${base}.codex-stderr.txt`, err + extra);
      const raw = parseJsonl(out);
      let rollout = [];
      try { rollout = rolloutDelta(hs.codexHome, before); } catch { /* none */ }
      writeFileSync(`${base}.rollout.jsonl`, rollout.flatMap((r) => r.lines.map((l) => JSON.stringify({ file: r.file, threadId: r.threadId, line: l }))).join('\n') + (rollout.length ? '\n' : ''));
      const threadId = readExecEvents(raw).threadId ?? (resume ? sessionId : null);
      const events = normalizeCodexTurn({ events: raw, rollout, marker, threadId });
      writeFileSync(transcriptFile, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
      const notes = [];
      const realAfter = realCodexFingerprint(home);
      const changed = Object.keys(realAfter).filter((f) => realAfter[f] !== realBefore[f]);
      if (changed.length) notes.push(`the user's real Codex file(s) changed during this turn: ${changed.join(', ')}`);
      const leaked = (hs.userSkills ?? []).filter((p) => rollout.some((r) => r.lines.some((l) => JSON.stringify(l).includes(p))));
      const isolation = leaked.length ? { type: 'isolated', pass: false, detail: `user skill(s) in the session's context: ${leaked.join(', ')}` } : hs.isolation ?? { type: 'isolated', pass: true, detail: 'codex' };
      resolve({ code, signal, stderr: err + extra, events, timedOut, sessionId: threadId, usage: readExecEvents(raw).usage, isolation, notes });
    };
    child.on('error', (e) => finish(-1, null, `\nspawn error: ${e.message}`));
    child.on('close', (code, signal) => finish(code, signal));
    child.stdin.on('error', () => { /* the process went away first */ });
    child.stdin.end(prompt);
  });
}

// ---- tokens ----------------------------------------------------------------------------------------

export const TOKEN_FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens'];

// turn.completed usage is the thread's running total, and a resumed thread starts from the total in
// its rollout (codex-rs/core session restores token info on resume), so a turn's tokens are its
// difference from the session's previous turn, as sessionCosts does for Claude's dollars. A total
// lower than the previous one is taken as a fresh count. turns: [{ sessionId, usage }].
export function sessionTokens(turns) {
  const last = {};
  const zero = () => Object.fromEntries(TOKEN_FIELDS.map((f) => [f, 0]));
  const perTurn = turns.map(({ sessionId, usage }) => {
    if (!usage) return zero();
    const prev = last[sessionId] ?? zero();
    last[sessionId] = usage;
    const reset = TOKEN_FIELDS.some((f) => (usage[f] ?? 0) < (prev[f] ?? 0));
    return Object.fromEntries(TOKEN_FIELDS.map((f) => [f, (usage[f] ?? 0) - (reset ? 0 : prev[f] ?? 0)]));
  });
  const sum = (rows) => Object.fromEntries(TOKEN_FIELDS.map((f) => [f, rows.reduce((s, r) => s + (r[f] ?? 0), 0)]));
  return { perTurn, total: sum(perTurn), sum };
}

// ---- persona wording -------------------------------------------------------------------------------

// The project files and the simulator speak of Claude Code; on Codex the persona uses Codex.
export function personaForHarness(persona, harness) {
  if (harness !== 'codex') return persona;
  const swap = (s) => (typeof s === 'string' ? s.replaceAll('Claude Code', 'Codex') : s);
  return { ...persona, who: swap(persona.who), goals: persona.goals.map(swap), decisions: persona.decisions.map(swap) };
}
export const harnessDisplayName = (harness) => (harness === 'codex' ? 'Codex' : 'Claude Code');

