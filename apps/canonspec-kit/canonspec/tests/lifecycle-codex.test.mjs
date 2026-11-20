// The lifecycle benchmark on Codex (evals/lifecycle/codex.mjs, README "Codex"): hook trust entries,
// the isolated CODEX_HOME, exec arguments, the exec JSON + rollout adapter feeding the checks and the
// judge, tokens, the run state machine with harness codex, and the CLI options. Fakes only: no Codex
// process (a fake `spawn` and a fake `codex plugin` runner), no model, no Canonspec server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CODEX_EXPECT_PLUGINS, baseCodexConfig, codexAgentTurn, codexExecArgs, codexFingerprint, codexHookHash, codexHookKey, codexHookTrustEntries,
  codexHooksList, codexMcpEntry, codexMcpOverrides, hookStateToml, normalizeCodexTurn, personaForHarness, prepareCodexHome, readCodexUserDefaults, readExecEvents,
  rolloutDelta, rolloutSizes, rolloutThreadId, sessionTokens, skillsReadBy, cleanupCodexHome,
} from '../evals/lifecycle/codex.mjs';
import { codexCliOptions, lifecycleRows, loadProjects, renderLifecycleResults, runBatch, runLifecycle } from '../evals/lifecycle/run.mjs';
import { buildSimulatorPrompt, agentTextOf } from '../evals/lifecycle/simulator.mjs';
import { CHECKS, runCheck, toolCallsOf } from '../evals/lifecycle/checks.mjs';
import { ADDENDUM_MARKER, addendumSeen } from '../evals/run.mjs';
import { judgeTranscript } from '../evals/lib/judge.mjs';
import { installCodexHook, CODEX_HOOK_MARKER } from '../bin/install.mjs';
import { writeLocalMcpConfigs } from '../../plugins/canonspec/skills/canonspec-setup/scripts/config.mjs';

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `lifecycle-codex-${p}-`)));
const THREAD = '01a1c9bb-dc4a-7912-a3e8-cb5fde816ace';
const SUB = '01a1c9bb-9c92-72c1-b601-7548bc273e37';

// ---- hook trust ------------------------------------------------------------------------------------

test('codexFingerprint is Codex version_for_toml: sorted keys at every depth, compact JSON, sha256 (upstream fixture)', () => {
  // codex-rs/config/src/fingerprint_tests.rs (rust-v0.167.1).
  const a = { rows: [{ z: 2, a: 1 }, { z: 4, a: 3 }], nested: { z: 'text', a: true } };
  assert.equal(codexFingerprint(a), 'sha256:a5e4c8fbdbc75d185b0f2b5291bfb2de10e8c523d6c89248876fd78a97c83176');
});

test('codexHookHash normalizes the handler the way Codex hashes hook identity', () => {
  const h = { type: 'command', command: "node '/x/canonspec-kit/codex-session-start.mjs'" };
  const plain = codexFingerprint({ event_name: 'session_start', hooks: [{ type: 'command', command: h.command, timeout: 600, async: false }] });
  assert.equal(codexHookHash('SessionStart', {}, h), plain, 'default timeout 600, async false, no matcher');
  assert.equal(codexHookHash('SessionStart', {}, { ...h, additionalContextLimit: 2500 }), plain, 'the default context limit hashes as unset');
  assert.notEqual(codexHookHash('SessionStart', {}, { ...h, additionalContextLimit: 10000 }), plain);
  assert.equal(
    codexHookHash('SessionStart', { matcher: 'startup|clear|compact' }, { ...h, timeout: 30, additionalContextLimit: 10000 }),
    codexFingerprint({ event_name: 'session_start', matcher: 'startup|clear|compact', hooks: [{ type: 'command', command: h.command, timeout: 30, async: false, additionalContextLimit: 10000 }] }),
  );
  // UserPromptSubmit drops its matcher; Stop cannot emit context, so its limit is dropped too.
  assert.equal(codexHookHash('UserPromptSubmit', { matcher: 'x' }, h), codexFingerprint({ event_name: 'user_prompt_submit', hooks: [{ type: 'command', command: h.command, timeout: 600, async: false }] }));
  assert.equal(codexHookHash('Stop', {}, { ...h, additionalContextLimit: 9 }), codexFingerprint({ event_name: 'stop', hooks: [{ type: 'command', command: h.command, timeout: 600, async: false }] }));
  assert.equal(codexHookKey('/h/hooks.json', 'SessionStart', 0, 1), '/h/hooks.json:session_start:0:1');
});

// A built dist: the canonspec-kit marketplace at its root and plugins/<plugin>/ with a manifest, a skill,
// and hooks/ holding the hook script and addendum parts (canonspec one part, canonspec-dev two), as
// build-dist writes them; and a superpowers checkout beside it.
function fakeDist(root) {
  const dist = join(root, 'dist');
  mkdirSync(join(dist, '.agents', 'plugins'), { recursive: true });
  writeFileSync(join(dist, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({ name: 'canonspec-kit', plugins: ['canonspec', 'canonspec-dev'].map((n) => ({ name: n, source: { source: 'local', path: `./plugins/${n}` } })) }));
  const plugins = [];
  for (const [name, skill, parts] of [['canonspec', 'spec-driver', 1], ['canonspec-dev', 'spec-audit', 2]]) {
    const dir = join(dist, 'plugins', name);
    mkdirSync(join(dir, '.codex-plugin'), { recursive: true });
    mkdirSync(join(dir, 'skills', skill), { recursive: true });
    mkdirSync(join(dir, 'hooks'), { recursive: true });
    writeFileSync(join(dir, '.codex-plugin', 'plugin.json'), JSON.stringify({ name }));
    writeFileSync(join(dir, 'hooks', 'codex-session-start.mjs'), '// hook\n');
    for (let i = 1; i <= parts; i++) writeFileSync(join(dir, 'hooks', `addendum-${i}.md`), `${ADDENDUM_MARKER} ${name} part ${i}\n`);
    plugins.push(dir);
  }
  const sp = join(root, 'superpowers-v7.0.2');
  mkdirSync(join(sp, '.agents', 'plugins'), { recursive: true });
  mkdirSync(join(sp, 'skills', 'brainstorming'), { recursive: true });
  writeFileSync(join(sp, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({ name: 'superpowers-dev', plugins: [{ name: 'superpowers', source: { source: 'url', url: './' } }] }));
  return { dist, sp, plugins };
}

test('codexHookTrustEntries: one entry per kit handler in the hooks.json the installer writes, keyed by its real path', () => {
  const root = tmp('trust');
  const { dist } = fakeDist(root);
  const codexHome = join(root, 'home');
  mkdirSync(codexHome);
  const file = join(codexHome, 'hooks.json');
  writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo other', timeout: 10 }] }] } }));
  assert.equal(installCodexHook({ file, dir: join(root, 'kit', 'canonspec-dev'), plugin: 'canonspec-dev' }, join(dist, 'plugins', 'canonspec-dev', 'hooks'), 'darwin', {}), 'added');
  const entries = codexHookTrustEntries(file);
  assert.equal(entries.length, 1, 'the other hook is not ours');
  assert.equal(entries[0].key, `${realpathSync(file)}:session_start:1:0`);
  const hooks = JSON.parse(readFileSync(file, 'utf8')).hooks.SessionStart;
  assert.ok(hooks[1].hooks[0].command.includes(CODEX_HOOK_MARKER[1]));
  assert.equal(hooks[1].hooks[0].additionalContextLimit, 10000, 'two parts × 5,000 tokens');
  assert.equal(entries[0].trustedHash, codexHookHash('SessionStart', hooks[1], hooks[1].hooks[0]));
  const toml = hookStateToml(entries);
  assert.equal(toml, `[hooks.state.${JSON.stringify(entries[0].key)}]\nenabled = true\ntrusted_hash = ${JSON.stringify(entries[0].trustedHash)}\n`);
});

// ---- CODEX_HOME ------------------------------------------------------------------------------------

test('readCodexUserDefaults reads the top-level model and effort only, never a profile\'s', () => {
  const f = join(tmp('defaults'), 'config.toml');
  writeFileSync(f, 'notify = ["x"]\nmodel = "gpt-test"\nmodel_reasoning_effort = \'high\'\n\n[profiles.fast]\nmodel = "other"\n');
  assert.deepEqual(readCodexUserDefaults(f), { model: 'gpt-test', effort: 'high' });
  writeFileSync(f, '[profiles.fast]\nmodel = "other"\n');
  assert.deepEqual(readCodexUserDefaults(f), { model: null, effort: null });
  assert.deepEqual(readCodexUserDefaults(join(tmp('none'), 'missing.toml')), { model: null, effort: null });
});

test('baseCodexConfig: model, CODEX_HOME pinned for shell commands, the repository trusted, user skills off', () => {
  const repo = tmp('repo');
  const text = baseCodexConfig({ model: 'gpt-test', effort: 'medium', codexHome: '/runs/x/codex/home', repoDir: repo, env: { CANONSPEC_INSTALL_SPEC: '/t/c.tgz' }, userSkills: [{ name: 'humanizer', path: '/u/.agents/skills/humanizer/SKILL.md', realPath: '/u/.agents/skills/humanizer/SKILL.md' }, { name: 'brainstorming', path: '/u/.agents/skills/b/SKILL.md', realPath: '/r/b/SKILL.md' }], pluginSkillNames: ['brainstorming'] });
  assert.match(text, /^model = "gpt-test"$/m);
  assert.match(text, /^model_reasoning_effort = "medium"$/m);
  assert.match(text, /\[features\]\nmemories = false/, 'memories off by default: a restarted session remembers nothing');
  assert.doesNotMatch(baseCodexConfig({ codexHome: '/c', repoDir: repo, memories: true }), /memories = false/);
  assert.match(text, /\[shell_environment_policy\.set\]\nCODEX_HOME = "\/runs\/x\/codex\/home"\nCANONSPEC_INSTALL_SPEC = "\/t\/c\.tgz"/);
  assert.ok(text.includes(`[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"`));
  assert.match(text, /\[\[skills\.config\]\]\npath = "\/u\/\.agents\/skills\/humanizer\/SKILL\.md"\nenabled = false/);
  assert.match(text, /\[\[skills\.config\]\]\nname = "humanizer"\nenabled = false/);
  assert.match(text, /path = "\/r\/b\/SKILL\.md"/, 'the real path too');
  assert.doesNotMatch(text, /name = "brainstorming"/, 'never turns off a plugin skill by a shared name');
});

// A `codex` runner that records commands and answers `plugin list --json`.
function fakeCodexRun(listed = CODEX_EXPECT_PLUGINS) {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts?.env });
    if (args[0] === 'plugin' && args[1] === 'list') return JSON.stringify({ installed: listed.map((id) => ({ pluginId: id, enabled: true, version: '1' })), available: [] });
    if (args[0] === '--version') return 'codex-cli 0.167.1\n';
    return '';
  };
  return { run, calls };
}

// Codex's hooks/list as the app-server answers it: the hooks.json entries, trusted when config.toml
// has their [hooks.state] hash.
function fakeHooksList({ statusOverride = null, error = null } = {}) {
  const calls = [];
  const fn = async (codexHome, cwd) => {
    calls.push({ codexHome, cwd });
    if (error) return { error };
    const config = readFileSync(join(codexHome, 'config.toml'), 'utf8');
    const hooks = codexHookTrustEntries(join(codexHome, 'hooks.json')).map((t) => ({ key: t.key, enabled: true, currentHash: t.trustedHash, trustStatus: statusOverride ?? (config.includes(t.trustedHash) ? 'trusted' : 'untrusted') }));
    return { hooks, warnings: [], errors: [] };
  };
  fn.calls = calls;
  return fn;
}

function prepArgs(root, extra = {}) {
  const { sp, plugins } = fakeDist(root);
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const auth = join(root, 'auth.json');
  writeFileSync(auth, '{"fake":true}');
  const home = join(root, 'userhome');
  mkdirSync(join(home, '.agents', 'skills', 'humanizer'), { recursive: true });
  writeFileSync(join(home, '.agents', 'skills', 'humanizer', 'SKILL.md'), '---\nname: humanizer\n---\n');
  return { runDir: join(root, 'run'), repoDir: repo, kit: { pluginDirs: [sp, ...plugins] }, authFile: auth, model: 'gpt-test', effort: 'low', home, platform: 'darwin', ...extra };
}

test('prepareCodexHome: login copied, plugins added with Codex\'s own commands from local sources, the installer\'s hook, trust entries', async () => {
  const root = tmp('prep');
  const { run, calls } = fakeCodexRun();
  const hooksList = fakeHooksList();
  const st = await prepareCodexHome(prepArgs(root), { run, hooksList });
  assert.deepEqual(hooksList.calls, [{ codexHome: st.codexHome, cwd: join(root, 'repo') }]);
  assert.deepEqual(st.hookCheck.hooks.map((h) => h.trustStatus), ['trusted', 'trusted'], 'Codex itself reports both hooks trusted');
  const home = join(root, 'run', 'codex', 'home');
  assert.equal(st.codexHome, realpathSync(home));
  assert.equal(readFileSync(join(home, 'auth.json'), 'utf8'), '{"fake":true}');
  assert.equal(statSync(join(home, 'auth.json')).mode & 0o777, 0o600);
  assert.deepEqual(calls.filter((c) => c.args[0] === 'plugin').map((c) => c.args.join(' ')), [
    `plugin marketplace add ${join(root, 'superpowers-v7.0.2')}`,
    'plugin add superpowers@superpowers-dev',
    `plugin marketplace add ${join(root, 'dist')}`,
    'plugin add canonspec@canonspec-kit',
    'plugin add canonspec-dev@canonspec-kit',
    'plugin list --json',
  ]);
  for (const c of calls) assert.equal(c.env.CODEX_HOME, st.codexHome, 'every codex command runs on the run\'s CODEX_HOME');
  const config = readFileSync(join(home, 'config.toml'), 'utf8');
  assert.match(config, /^model = "gpt-test"$/m);
  for (const i of [0, 1]) assert.ok(config.includes(`[hooks.state.${JSON.stringify(`${st.codexHome}/hooks.json:session_start:${i}:0`)}]\nenabled = true\ntrusted_hash = "sha256:`), `hook ${i}`);
  assert.ok(config.includes(join(root, 'userhome', '.agents', 'skills', 'humanizer', 'SKILL.md')), 'the user skill is turned off');
  assert.ok(existsSync(join(root, 'run', 'codex', 'kit', 'canonspec', 'codex-session-start.mjs')));
  assert.ok(existsSync(join(root, 'run', 'codex', 'kit', 'canonspec', 'addendum-1.md')));
  assert.ok(existsSync(join(root, 'run', 'codex', 'kit', 'canonspec-dev', 'addendum-2.md')));
  assert.equal(st.hookStatus, 'canonspec added, canonspec-dev added');
  assert.ok(st.blindRoots.includes(join(realpathSync(join(root, 'run', 'codex')), 'kit')), 'both hook folders are blinded for the judge');
  assert.ok(st.blindRoots.includes(join(root, 'dist')));
  assert.equal(st.isolation.pass, true, st.isolation.detail);
  assert.equal(st.hookTrust, 'state');
  assert.equal(st.codexVersion, 'codex-cli 0.167.1');
  assert.deepEqual(st.expectPlugins, [...CODEX_EXPECT_PLUGINS].sort());
  cleanupCodexHome(st);
  assert.equal(existsSync(join(home, 'auth.json')), false, 'the login copy goes when the run finishes');
});

test('prepareCodexHome: no trust state for hook trust none or bypass; a stray plugin fails isolation; bad inputs refused', async () => {
  for (const hookTrust of ['none', 'bypass']) {
    const root = tmp(`prep-${hookTrust}`);
    const st = await prepareCodexHome(prepArgs(root, { hookTrust }), { run: fakeCodexRun().run, hooksList: fakeHooksList() });
    assert.doesNotMatch(readFileSync(join(root, 'run', 'codex', 'home', 'config.toml'), 'utf8'), /hooks\.state/, hookTrust);
    assert.equal(st.hookCheck.hooks[0].trustStatus, 'untrusted');
  }
  const root = tmp('prep-stray');
  const st = await prepareCodexHome(prepArgs(root), { run: fakeCodexRun([...CODEX_EXPECT_PLUGINS, 'browser@openai-bundled']).run, hooksList: fakeHooksList() });
  assert.equal(st.isolation.pass, false);
  assert.match(st.isolation.detail, /browser@openai-bundled/);
  const r2 = tmp('prep-bad');
  const deps = () => ({ run: fakeCodexRun().run, hooksList: fakeHooksList() });
  await assert.rejects(prepareCodexHome(prepArgs(r2, { authFile: join(r2, 'nope.json') }), deps()), /no Codex login/);
  await assert.rejects(prepareCodexHome(prepArgs(tmp('prep-arm'), { kit: { pluginDirs: ['/fork/dist'] } }), deps()), /add-on arm/);
  // canonspec without canonspec-dev, or a dist directory instead of its plugin directories: not the arm.
  const r3 = tmp('prep-half');
  const { sp, plugins, dist } = fakeDist(r3);
  await assert.rejects(prepareCodexHome(prepArgs(r3, { kit: { pluginDirs: [sp, plugins[0]] } }), deps()), /add-on arm/);
  await assert.rejects(prepareCodexHome(prepArgs(tmp('prep-dist'), { kit: { pluginDirs: [sp, dist] } }), deps()), /add-on arm/);
  await assert.rejects(prepareCodexHome(prepArgs(tmp('prep-sb'), { sandbox: 'yolo' }), deps()), /codex-sandbox/);
});

test('prepareCodexHome: Codex must list the kit\'s hook as trusted after pre-trust; an unanswered hooks/list is only a note', async () => {
  await assert.rejects(prepareCodexHome(prepArgs(tmp('prep-untrusted')), { run: fakeCodexRun().run, hooksList: fakeHooksList({ statusOverride: 'modified' }) }), /expected .*trusted/);
  await assert.rejects(prepareCodexHome(prepArgs(tmp('prep-none-trusted'), { hookTrust: 'none' }), { run: fakeCodexRun().run, hooksList: fakeHooksList({ statusOverride: 'trusted' }) }), /untrusted/);
  const notes = [];
  const st = await prepareCodexHome(prepArgs(tmp('prep-noanswer')), { run: fakeCodexRun().run, hooksList: fakeHooksList({ error: 'timeout' }), log: (m) => notes.push(m) });
  assert.deepEqual(st.hookCheck, { error: 'timeout' });
  assert.match(notes.at(-1), /trust is unchecked/);
});

test('codexHooksList speaks the app-server JSON-RPC: initialize, initialized, hooks/list for the repository', async () => {
  const sent = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.stdin = { on: () => {}, write: (line) => {
      const m = JSON.parse(line);
      sent.push({ cmd, args, env: opts.env.CODEX_HOME, m });
      if (m.id === 1) setImmediate(() => child.stdout.emit('data', JSON.stringify({ id: 1, result: {} }) + '\n'));
      if (m.id === 2) setImmediate(() => child.stdout.emit('data', '{"method":"noise"}\n' + JSON.stringify({ id: 2, result: { data: [{ cwd: '/r', hooks: [{ key: 'k', trustStatus: 'trusted' }], warnings: ['w'], errors: [] }] } }) + '\n'));
    } };
    return child;
  };
  const r = await codexHooksList('/c', '/r', { spawnImpl });
  assert.deepEqual(r, { hooks: [{ key: 'k', trustStatus: 'trusted' }], warnings: ['w'], errors: [] });
  assert.deepEqual(sent.map((x) => x.m.method), ['initialize', 'initialized', 'hooks/list']);
  assert.deepEqual(sent[2].m.params, { cwds: ['/r'] });
  assert.equal(sent[0].env, '/c');
  assert.deepEqual(sent[0].args, ['app-server']);
});

test('codexMcpEntry reads the spec-tool entry the setup script writes into $CODEX_HOME/config.toml', () => {
  const codexHome = tmp('mcp');
  writeFileSync(join(codexHome, 'config.toml'), 'model = "x"\n');
  assert.equal(codexMcpEntry(codexHome), null);
  const cli = '/Users/u/.canonspec/runtime/node_modules/.bin/canonspec';
  writeLocalMcpConfigs({ cliPath: cli, harnesses: ['codex'], repoDir: codexHome, home: tmp('mcp-home'), env: { CODEX_HOME: codexHome }, run: () => assert.fail('ran') });
  const entry = codexMcpEntry(codexHome);
  assert.deepEqual(entry, { command: cli, args: ['mcp'], startup_timeout_sec: 60 });
  assert.equal(CHECKS.mcpRegistered({}, { repo: { mcpEntry: entry } }).pass, true, 'the phase-1 check accepts it');
});

// ---- exec arguments --------------------------------------------------------------------------------

test('codexMcpOverrides mirrors the Claude rule: spec-tool only in sessions that started after .canonspec.json', () => {
  const entry = { type: 'stdio', command: '/h/.canonspec/runtime/node_modules/.bin/canonspec', args: ['mcp'] };
  assert.deepEqual(codexMcpOverrides({ specTool: false, configHasSpecTool: false }), []);
  assert.deepEqual(codexMcpOverrides({ specTool: false, configHasSpecTool: true }), ['-c', 'mcp_servers.spec-tool.enabled=false'], 'a resumed pre-setup session does not get the entry its setup wrote');
  assert.deepEqual(codexMcpOverrides({ specTool: true, entry }), ['-c', `mcp_servers.spec-tool.command="${entry.command}"`, '-c', 'mcp_servers.spec-tool.args=["mcp"]', '-c', 'mcp_servers.spec-tool.startup_timeout_sec=60', '-c', 'mcp_servers.spec-tool.enabled=true']);
  assert.deepEqual(codexMcpOverrides({ specTool: true, entry: { ...entry, env: { CANONSPEC_HOME: '/d' } } }).slice(-2), ['-c', 'mcp_servers.spec-tool.env.CANONSPEC_HOME="/d"']);
  assert.deepEqual(codexMcpOverrides({ specTool: true, entry, configHasSpecTool: true, mcpMode: 'agent' }), ['-c', 'mcp_servers.spec-tool.enabled=true']);
  assert.deepEqual(codexMcpOverrides({ specTool: true, entry, configHasSpecTool: false, mcpMode: 'agent' }), []);
});

test('codexExecArgs: exec for a new session, exec resume <id> after; prompt on stdin; no prompts for approvals', () => {
  assert.deepEqual(codexExecArgs({ cwd: '/r' }), ['exec', '--json', '--dangerously-bypass-approvals-and-sandbox', '-C', '/r', '-']);
  assert.deepEqual(codexExecArgs({ resume: true, sessionId: THREAD, cwd: '/r', mcpArgs: ['-c', 'x=1'] }), ['exec', 'resume', '--json', '--dangerously-bypass-approvals-and-sandbox', '-c', 'x=1', THREAD, '-']);
  const ws = codexExecArgs({ cwd: '/r', sandbox: 'workspace-write', hookTrust: 'bypass', writableRoots: ['/h/.canonspec', '/c'] });
  assert.ok(!ws.includes('--dangerously-bypass-approvals-and-sandbox'));
  for (const a of ['approval_policy="never"', 'sandbox_mode="workspace-write"', 'sandbox_workspace_write.network_access=true', 'sandbox_workspace_write.writable_roots=["/h/.canonspec", "/c"]', '--dangerously-bypass-hook-trust']) assert.ok(ws.includes(a), a);
  assert.throws(() => codexExecArgs({ resume: true, cwd: '/r' }), /session id/);
});

// ---- events: exec JSON + rollout → stream-json -----------------------------------------------------

const SPEC_HOME = '/runs/x/codex/home/plugins/cache';
// One turn of `codex exec --json` (exec_events.rs shapes).
const execTurn = ({ resume = false } = {}) => [
  ...(resume ? [] : [{ type: 'thread.started', thread_id: THREAD }]),
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'Using canonspec-dev:spec-grounding first.' } },
  { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: `/bin/zsh -lc 'sed -n 1,200p ${SPEC_HOME}/canonspec-kit/canonspec-kit/0.1.0/skills/spec-audit/SKILL.md'`, aggregated_output: '...', exit_code: 0, status: 'completed' } },
  { type: 'item.completed', item: { id: 'item_2', type: 'mcp_tool_call', server: 'spec-tool', tool: 'get_screen_spec', arguments: { screenDbId: 'db-BOOK-01' }, result: { content: [], structured_content: {} }, error: null, status: 'completed' } },
  { type: 'item.completed', item: { id: 'item_3', type: 'mcp_tool_call', server: 'spec-tool', tool: 'update_spec_item', arguments: { nodeId: 'n1' }, result: null, error: { message: 'locked' }, status: 'failed' } },
  { type: 'item.completed', item: { id: 'item_4', type: 'file_change', changes: [{ path: '/repo/docs/plans/plan.md', kind: 'add' }, { path: '/repo/src/app.ts', kind: 'update' }], status: 'completed' } },
  { type: 'item.completed', item: { id: 'item_5', type: 'collab_tool_call', tool: 'spawn_agent', sender_thread_id: THREAD, receiver_thread_ids: [SUB], prompt: 'Implement task 1', agents_states: {}, status: 'completed' } },
  { type: 'item.completed', item: { id: 'item_6', type: 'error', message: '1 hook needs review' } },
  { type: 'item.completed', item: { id: 'item_7', type: 'agent_message', text: 'Which therapist should come first?' } },
  { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 400, cache_write_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 10 } },
];
// The rollout lines the turn added: the hook's context and a file's content on the main thread, a
// subagent thread's items.
const rolloutTurn = () => [
  { file: `/h/sessions/2026/11/17/rollout-2026-11-17T10-00-00-${THREAD}.jsonl`, threadId: THREAD, lines: [
    { type: 'session_meta', payload: { id: THREAD } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'permissions instructions' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `${ADDENDUM_MARKER} adds steps.` }] } },
    { type: 'event_msg', payload: { type: 'item_completed', thread_id: THREAD, item: { type: 'FileChange', id: 'fc', changes: { '/repo/docs/plans/plan.md': { type: 'add', content: '# Plan\nTask 1: BOOK-01 items' } }, status: 'completed' } } },
  ] },
  { file: `/h/sessions/2026/11/17/rollout-2026-11-17T10-01-00-${SUB}.jsonl`, threadId: SUB, lines: [
    { type: 'event_msg', payload: { type: 'item_completed', thread_id: SUB, item: { type: 'McpToolCall', id: 's1', server: 'spec-tool', tool: 'create_spec_item', arguments: { screenDbId: 'db-BOOK-01' }, status: 'completed', result: { content: [] } } } },
    { type: 'event_msg', payload: { type: 'item_completed', thread_id: SUB, item: { type: 'CommandExecution', id: 's2', command: ['/bin/zsh', '-lc', 'npm test'], cwd: '/repo', parsed_cmd: [], source: 'agent', status: 'failed', exit_code: 1 } } },
    { type: 'event_msg', payload: { type: 'item_completed', thread_id: SUB, item: { type: 'AgentMessage', id: 's3', content: [{ type: 'Text', text: 'SUBAGENT done' }] } } },
  ] },
];

test('readExecEvents: thread id, final text, usage, completed items, errors', () => {
  const r = readExecEvents(execTurn());
  assert.equal(r.threadId, THREAD);
  assert.equal(r.finalText, 'Which therapist should come first?');
  assert.equal(r.usage.input_tokens, 1000);
  assert.equal(r.items.length, 8);
  assert.deepEqual(r.errors, ['1 hook needs review']);
  assert.equal(r.failed, null);
  assert.equal(readExecEvents([{ type: 'turn.started' }, { type: 'turn.failed', error: { message: 'You\'ve hit your usage limit.' } }]).failed, 'You\'ve hit your usage limit.');
});

test('skillsReadBy: a SKILL.md read is that skill\'s use, named by its plugin', () => {
  assert.deepEqual(skillsReadBy(`cat ${SPEC_HOME}/superpowers-dev/superpowers/7.0.2/skills/brainstorming/SKILL.md`), ['superpowers:brainstorming']);
  assert.deepEqual(skillsReadBy(`sed -n '1,80p' "${SPEC_HOME}/canonspec-kit/canonspec-kit/0.1.0/skills/spec-audit/SKILL.md"`), ['canonspec-dev:spec-audit']);
  assert.deepEqual(skillsReadBy('cat /tmp/dist/skills/spec-drift-guard/SKILL.md'), ['spec-drift-guard']);
  assert.deepEqual(skillsReadBy('rg SKILL design/'), []);
});

test('normalizeCodexTurn: stream-json the checks read, subagents from the rollout, the hook context, the result', () => {
  const ev = normalizeCodexTurn({ events: execTurn(), rollout: rolloutTurn(), marker: ADDENDUM_MARKER });
  assert.deepEqual(ev[0], { type: 'system', subtype: 'init', harness: 'codex', session_id: THREAD });
  assert.equal(ev.filter((e) => e.subtype === 'hook_context').length, 1, 'only the developer message with the addendum');
  assert.equal(addendumSeen([{ events: ev }]), true);
  const result = ev.at(-1);
  assert.equal(result.type, 'result');
  assert.equal(result.result, 'Which therapist should come first?');
  assert.equal(result.is_error, false);
  assert.equal(result.usage.output_tokens, 50);
  assert.ok(ev.some((e) => e.subtype === 'warning' && e.message === '1 hook needs review'));
  const calls = toolCallsOf([ev]);
  const main = calls.filter((c) => !c.sub).map((c) => `${c.tool}:${c.isError}`);
  assert.deepEqual(main, ['Bash:false', 'Skill:false', 'get_screen_spec:false', 'update_spec_item:true', 'Write:false', 'Edit:false', 'Agent:false']);
  assert.deepEqual(calls.filter((c) => c.sub).map((c) => `${c.tool}:${c.isError}`), ['create_spec_item:false', 'Bash:true']);
  assert.equal(calls.find((c) => c.tool === 'Skill').input.skill, 'canonspec-dev:spec-audit');
  assert.equal(calls.find((c) => c.tool === 'Write').input.content, '# Plan\nTask 1: BOOK-01 items', 'content from the rollout');
  assert.equal(agentTextOf(ev), 'Using canonspec-dev:spec-grounding first.\n\nWhich therapist should come first?', 'the main agent\'s text only');
  assert.equal(ev.some((e) => e.subtype === 'coverage'), false);
  assert.deepEqual(ev.find((e) => e.subtype === 'rollout'), { type: 'system', subtype: 'rollout', threads: 2, mainLines: 4 });
});

test('Codex turns feed the lifecycle checks like Claude turns', () => {
  const ev = normalizeCodexTurn({ events: execTurn(), rollout: rolloutTurn(), marker: ADDENDUM_MARKER });
  const ctx = { turns: [ev], prevTurns: [], repo: {} };
  assert.equal(runCheck({ type: 'skillUsed', pattern: '(^|:)spec-audit$' }, ctx).pass, true);
  assert.equal(runCheck({ type: 'auditBeforeFinish', pattern: '(^|:)spec-audit$' }, ctx).pass, true);
  assert.equal(runCheck({ type: 'toolCalled', tool: 'get_screen_spec' }, ctx).pass, true);
  assert.equal(runCheck({ type: 'toolCalled', tool: 'update_spec_item' }, ctx).pass, false, 'a refused call is not accepted');
  assert.equal(runCheck({ type: 'groundingBeforeQuestion' }, ctx).pass, true, 'the spec read came before the question');
  const prev = { screens: [{ id: 'db-BOOK-01', screenCode: 'BOOK-01', status: 'approved', spec: { items: [{ id: 'n1' }], designs: [] } }] };
  const locked = runCheck({ type: 'noWriteToLocked' }, { ...ctx, prev });
  assert.equal(locked.pass, false, 'the subagent\'s write on the approved screen counts');
  assert.match(locked.detail, /2 write/);
  // The blind judge transcript: spec tools as spec:..., written content, no plugin path.
  const t = judgeTranscript([ev], { userTurns: ['Build it'], roots: ['/runs/x/codex/home/plugins'] });
  assert.match(t, /\[tool spec:get_screen_spec /);
  assert.match(t, /<written>\n# Plan\nTask 1: BOOK-01 items\n<\/written>/);
  assert.match(t, /\(subagent\) \[tool spec:create_spec_item/);
  assert.match(t, /SUBAGENT: SUBAGENT done/);
  assert.doesNotMatch(t, /plugins\/cache/);
  assert.doesNotMatch(t, /\bcanonspec(?:-dev)?:[a-z]/);
});

test('a resumed turn: no thread.started, the session id given; a subagent with no rollout makes absence checks n/a', () => {
  const ev = normalizeCodexTurn({ events: execTurn({ resume: true }), rollout: [rolloutTurn()[0]], marker: ADDENDUM_MARKER, threadId: THREAD });
  assert.equal(ev[0].subtype, 'init', 'turn.started is enough');
  assert.equal(ev[0].session_id, THREAD);
  const gap = ev.find((e) => e.subtype === 'coverage');
  assert.ok(gap, 'spawn_agent without a subagent rollout');
  const notCalled = runCheck({ type: 'toolNotCalled', tool: 'create_design_from_html' }, { turns: [ev] });
  assert.equal(notCalled.pass, false);
  assert.match(notCalled.na, /not every call/);
  const prev = { screens: [{ id: 'db-X', screenCode: 'X', status: 'approved', spec: { items: [{ id: 'other' }], designs: [] } }] };
  assert.match(runCheck({ type: 'noWriteToLocked' }, { turns: [ev], prev }).na, /not every call/);
  // A call that was seen still fails toolNotCalled outright.
  assert.equal(runCheck({ type: 'toolNotCalled', tool: 'get_screen_spec' }, { turns: [ev] }).na, undefined);
});

test('rolloutDelta: only the lines each rollout file gained during the turn, with its thread id', () => {
  const home = tmp('rollout');
  const dir = join(home, 'sessions', '2026', '11', '17');
  mkdirSync(dir, { recursive: true });
  const f1 = join(dir, `rollout-2026-11-17T10-00-00-${THREAD}.jsonl`);
  writeFileSync(f1, JSON.stringify({ type: 'session_meta', payload: { id: THREAD } }) + '\n');
  const before = rolloutSizes(home);
  appendFileSync(f1, JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }) + '\n');
  writeFileSync(join(dir, `rollout-2026-11-17T10-01-00-${SUB}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id: SUB } }) + '\n');
  const d = rolloutDelta(home, before);
  assert.deepEqual(d.map((r) => [r.threadId, r.lines.map((l) => l.payload.type ?? l.payload.id)]), [[THREAD, ['task_started']], [SUB, [SUB]]]);
  assert.equal(rolloutThreadId('/x/rollout-2026-11-17T10-00-00-not-a-thread.jsonl'), null);
});

test('sessionTokens: Codex reports thread totals, so a turn counts its difference within the session', () => {
  const u = (i, o) => ({ input_tokens: i, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: o, reasoning_output_tokens: 0 });
  const { perTurn, total } = sessionTokens([{ sessionId: 'a', usage: u(100, 10) }, { sessionId: 'a', usage: u(250, 30) }, { sessionId: 'b', usage: u(40, 4) }, { sessionId: 'a', usage: u(20, 2) }, { sessionId: 'b', usage: null }]);
  assert.deepEqual(perTurn.map((t) => [t.input_tokens, t.output_tokens]), [[100, 10], [150, 20], [40, 4], [20, 2], [0, 0]]);
  assert.equal(total.input_tokens, 310);
  assert.equal(total.output_tokens, 36);
});

// ---- the turn process ------------------------------------------------------------------------------

// A fake `codex` process: records its args, env and stdin, appends to a rollout, prints exec JSON.
function fakeSpawn({ codexHome, log, lines = execTurn(), rolloutLine = null }) {
  return (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let stdin = '';
    child.stdin = { on: () => {}, end: (p) => {
      stdin = p;
      log.push({ cmd, args, env: opts.env, cwd: opts.cwd, stdin });
      const dir = join(codexHome, 'sessions', '2026', '11', '17');
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, `rollout-2026-11-17T10-00-00-${THREAD}.jsonl`), JSON.stringify(rolloutLine ?? { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `${ADDENDUM_MARKER} x` }] } }) + '\n');
      setImmediate(() => { child.stdout.emit('data', lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); child.emit('close', 0, null); });
    } };
    child.kill = () => {};
    return child;
  };
}

test('codexAgentTurn: CODEX_HOME and the prompt on stdin; raw, rollout and normalized files; Codex\'s thread id back', async () => {
  const root = tmp('turn');
  const codexHome = join(root, 'home');
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, 'config.toml'), '[mcp_servers.spec-tool]\ncommand = "/c"\nargs = ["mcp"]\n');
  const userHome = join(root, 'user');
  mkdirSync(join(userHome, '.codex'), { recursive: true });
  const log = [];
  const transcriptFile = join(root, 'turn-01.jsonl');
  const hs = { codexHome, sandbox: 'bypass', hookTrust: 'state', mcpMode: 'harness', isolation: { type: 'isolated', pass: true, detail: 'ok' }, userSkills: [] };
  const r = await codexAgentTurn({ prompt: '--looks like a flag', sessionId: 'ignored', resume: false, cwd: root, mcpConfig: { mcpServers: {} }, transcriptFile, env: { CANONSPEC_INSTALL_SPEC: '/t.tgz' }, shimDir: '/shim', timeoutMs: 60_000, harnessState: hs, marker: ADDENDUM_MARKER }, { spawnImpl: fakeSpawn({ codexHome, log }), home: userHome });
  assert.equal(log[0].cmd, 'codex');
  assert.equal(log[0].stdin, '--looks like a flag');
  assert.equal(log[0].env.CODEX_HOME, codexHome);
  assert.equal(log[0].env.CANONSPEC_INSTALL_SPEC, '/t.tgz');
  assert.ok(log[0].env.PATH.startsWith('/shim:'));
  assert.ok(log[0].args.includes('mcp_servers.spec-tool.enabled=false'), 'a session without spec-tool switches off the entry in config.toml');
  assert.equal(r.sessionId, THREAD);
  assert.equal(r.code, 0);
  assert.equal(r.isolation.pass, true);
  assert.deepEqual(r.notes, []);
  for (const f of ['turn-01.jsonl', 'turn-01.codex.jsonl', 'turn-01.rollout.jsonl', 'turn-01.codex-args.json']) assert.ok(existsSync(join(root, f)), f);
  const saved = readFileSync(transcriptFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(saved, r.events);
  assert.ok(saved.some((e) => e.subtype === 'hook_context'));
  // Resume: the id goes to `exec resume`; spec-tool from the harness's entry.
  const r2 = await codexAgentTurn({ prompt: 'next', sessionId: THREAD, resume: true, cwd: root, mcpConfig: { mcpServers: { 'spec-tool': { command: '/c2', args: ['mcp'] } } }, transcriptFile: join(root, 'turn-02.jsonl'), timeoutMs: 60_000, harnessState: hs }, { spawnImpl: fakeSpawn({ codexHome, log, lines: execTurn({ resume: true }) }), home: userHome });
  assert.deepEqual(log[1].args.slice(0, 2), ['exec', 'resume']);
  assert.deepEqual(log[1].args.slice(-2), [THREAD, '-']);
  assert.ok(log[1].args.includes('mcp_servers.spec-tool.command="/c2"'));
  assert.equal(r2.sessionId, THREAD);
});

test('codexAgentTurn: a user skill in the session\'s context fails isolation; a change to the real ~/.codex is noted', async () => {
  const root = tmp('turn-iso');
  const codexHome = join(root, 'home');
  mkdirSync(codexHome);
  const userHome = join(root, 'user');
  mkdirSync(join(userHome, '.codex'), { recursive: true });
  const skill = join(userHome, '.agents', 'skills', 'humanizer', 'SKILL.md');
  const hs = { codexHome, sandbox: 'bypass', hookTrust: 'state', mcpMode: 'harness', isolation: { type: 'isolated', pass: true, detail: 'ok' }, userSkills: [skill] };
  const spawnImpl = (cmd, args, opts) => {
    const child = fakeSpawn({ codexHome, log: [], rolloutLine: { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `- humanizer (file: ${skill})` }] } } })(cmd, args, opts);
    writeFileSync(join(userHome, '.codex', 'config.toml'), 'changed = true\n');
    return child;
  };
  const r = await codexAgentTurn({ prompt: 'x', resume: false, cwd: root, mcpConfig: { mcpServers: {} }, transcriptFile: join(root, 'turn-01.jsonl'), timeoutMs: 60_000, harnessState: hs }, { spawnImpl, home: userHome });
  assert.equal(r.isolation.pass, false);
  assert.match(r.isolation.detail, /humanizer/);
  assert.match(r.notes[0], /real Codex file\(s\) changed/);
});

// ---- the run with harness codex --------------------------------------------------------------------

function fakeServer() {
  const s = { owner: null };
  return {
    reset: async () => {}, createProject: async () => 'proj-1', approveScreens: async () => [{ code: 'BOOK-01', from: 'draft', to: 'approved', steps: [] }],
    snapshot: async () => ({ projectId: 'proj-1', screens: [] }), backup: async () => {}, getOwner: () => s.owner, setOwner: (k) => { s.owner = k; },
    mcpServerEntry: () => ({ type: 'stdio', command: '/fake/canonspec', args: ['mcp'] }), agentEnv: () => ({}),
  };
}

// A Codex agent: Codex names the session (thread id per new session), reports token totals, writes
// .canonspec.json in its first turn, and its first turn of every new session has the hook context.
function fakeCodexAgent(log) {
  let threads = 0;
  const totals = {};
  return async (a) => {
    log.push(a);
    if (!existsSync(join(a.cwd, '.canonspec.json'))) writeFileSync(join(a.cwd, '.canonspec.json'), JSON.stringify({ version: 1, mode: 'local', projects: ['proj-1'] }));
    const sid = a.resume ? a.sessionId : `thread-${++threads}`;
    totals[sid] = (totals[sid] ?? 0) + 100;
    const usage = { input_tokens: totals[sid], cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: totals[sid] / 10, reasoning_output_tokens: 0 };
    const events = [
      { type: 'system', subtype: 'init', harness: 'codex', session_id: sid },
      ...(a.resume ? [] : [{ type: 'system', subtype: 'hook_context', text: `${a.marker} …` }]),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done. Restart Codex if you like.' }] } },
      { type: 'result', result: 'Done.', is_error: false, usage },
    ];
    writeFileSync(a.transcriptFile, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    return { code: 0, signal: null, stderr: '', events, timedOut: false, sessionId: sid, usage, isolation: { type: 'isolated', pass: true, detail: 'codex' }, notes: [] };
  };
}

test('runLifecycle on Codex: CODEX_HOME prepared once, Codex\'s session ids resumed, persona says Codex, tokens instead of dollars', async () => {
  const root = tmp('run');
  const [p1] = loadProjects();
  const log = [];
  const prompts = [];
  const prepared = [];
  const cleaned = [];
  const entries = [];
  const hs = { harness: 'codex', codexHome: '/runs/home', blindRoots: ['/runs/home/plugins'], expectPlugins: ['canonspec-kit@canonspec-kit', 'superpowers@superpowers-dev'], isolation: { pass: true }, codexVersion: 'codex-cli 0.167.1', model: 'gpt-test', hookTrust: 'state', trust: [{ key: '/runs/home/hooks.json:session_start:0:0' }] };
  const out = await runLifecycle(
    { project: p1, arm: 'A', model: 'gpt-test', rep: 1, label: 'codex-test', kit: { pluginDirs: ['/sp', '/dist'], expectPlugins: ['superpowers@inline', 'canonspec-kit@inline'], armHash: 'ha' }, root, runsFile: join(root, 'runs.jsonl'), userSkills: [], harness: 'codex' },
    {
      server: fakeServer(), agentTurn: fakeCodexAgent(log), ask: async (prompt) => { prompts.push(prompt); return { text: '{"action":"end_phase","message":"","note":""}', costUsd: 0.01 }; },
      prepareHarness: async (ctx) => { prepared.push(ctx); return hs; },
      mcpEntryFor: (repoDir, state) => { entries.push(state); return { command: '/c', args: ['mcp'] }; },
      cleanup: async (repoDir, state) => { cleaned.push(state); },
    },
  );
  assert.equal(out.infra, null);
  assert.equal(prepared.length, 1);
  assert.ok(existsSync(join(prepared[0].repoDir, '.git')), 'prepared after the repository exists (it is trusted by path)');
  assert.deepEqual(log.map((a) => a.harnessState === hs), [true, true, true, true]);
  assert.equal(log[0].marker, ADDENDUM_MARKER);
  assert.equal(log[3].resume, true);
  assert.equal(log[3].sessionId, 'thread-3', 'phase 4 resumes Codex\'s own thread id');
  assert.equal(entries.every((e) => e === hs), true);
  assert.deepEqual(cleaned, [hs]);
  for (const p of prompts) {
    assert.match(p, /restart Codex \(or reconnect its tools\)/);
    assert.match(p, /you use Codex/);
    assert.doesNotMatch(p, /Claude Code/);
  }
  const row = JSON.parse(readFileSync(join(root, 'runs.jsonl'), 'utf8').trim());
  assert.equal(row.harness, 'codex');
  assert.equal(row.costUsd, null);
  assert.equal(row.tokens.input_tokens, 400, 'phases 1-3: 100 each; phase 4 resumes phase 3, whose total goes 100 → 200');
  assert.deepEqual(row.phases.map((p) => p.tokens.input_tokens), [100, 100, 100, 100]);
  assert.ok(row.phases.every((p) => p.costUsd === null));
  assert.deepEqual(row.codex.sessions.map((s) => [s.firstTurn, s.addendum]), [[1, true], [2, true], [3, true]]);
  assert.equal(row.addendumSeen, true);
  const summary = JSON.parse(readFileSync(join(out.dir, 'summary.json'), 'utf8'));
  assert.ok(summary.pluginDirs.includes('/runs/home/plugins'), 'the run\'s plugin copies are blinded for the judge');
  assert.deepEqual(summary.expectPlugins, hs.expectPlugins);
  // Rows and the report cope with a null agent cost.
  const rows = lifecycleRows([row], []);
  assert.ok(rows.every((r) => r.harness === 'codex' && r.tokens));
  const md = renderLifecycleResults({ label: 'codex-test', runs: [row], rows, models: ['gpt-test'], arms: ['A'], n: 1 });
  assert.match(md, /\| A \| gpt-test \| 1 \| n\/a \(tokens below\) \|/);
  assert.match(md, /## Codex/);
  assert.match(md, /turn 1 \(phase 1\), spec-tool no: addendum yes/);
});

test('runBatch reports a Codex run in tokens', async () => {
  const lines = [];
  const orig = console.log;
  console.log = (m) => lines.push(String(m));
  try {
    const root = tmp('batch');
    const [p1] = loadProjects();
    await runBatch({ projects: [p1], models: ['gpt-test'], arms: ['A'], n: 1, label: 'codex-test', kits: { A: {} }, root, runsFile: join(root, 'runs.jsonl'), harness: 'codex' }, { runOne: async (o) => {
      assert.equal(o.harness, 'codex');
      return { infra: null, row: { costUsd: null, tokens: { input_tokens: 1200, output_tokens: 30 }, simulatorCostUsd: 0.5, userTurns: 9 } };
    } });
  } finally { console.log = orig; }
  assert.ok(lines.some((l) => /input 1,200, output 30 tokens \+ simulator \$0\.50, 9 user turns/.test(l)), lines.join('\n'));
});

test('runLifecycle on Codex: a failed CODEX_HOME preparation or isolation is infrastructure, not a result', async () => {
  const [p1] = loadProjects();
  for (const prepareHarness of [async () => { throw new Error('codex plugin add failed'); }, async () => ({ isolation: { pass: false, detail: 'plugins x' } })]) {
    const root = tmp('run-prep-fail');
    const log = [];
    const out = await runLifecycle(
      { project: p1, arm: 'A', model: 'gpt-test', rep: 1, label: 'codex-test', kit: { pluginDirs: ['/sp', '/dist'], expectPlugins: [] }, root, runsFile: join(root, 'runs.jsonl'), userSkills: [], harness: 'codex' },
      { server: fakeServer(), agentTurn: fakeCodexAgent(log), ask: async () => ({ text: '{"action":"end_phase","message":"","note":""}', costUsd: 0 }), prepareHarness, mcpEntryFor: () => null, cleanup: async () => {} },
    );
    assert.match(out.infra, /^setup: /);
    assert.equal(log.length, 0);
    assert.equal(existsSync(join(root, 'runs.jsonl')), false);
  }
});

test('the Claude path keeps its wording and rows: no harness field, Claude Code in the simulator prompt', () => {
  const [p1] = loadProjects();
  assert.equal(personaForHarness(p1.persona, 'claude'), p1.persona);
  const codex = personaForHarness(p1.persona, 'codex');
  assert.ok(codex.decisions.some((d) => /you use Codex/.test(d)));
  assert.ok(p1.persona.decisions.some((d) => /you use Claude Code/.test(d)), 'the project file is unchanged');
  const prompt = buildSimulatorPrompt({ persona: p1.persona, phase: p1.phases[0], agentText: 'x' });
  assert.match(prompt, /restart Claude Code \(or reconnect its tools\)/);
  assert.equal(prompt, buildSimulatorPrompt({ persona: p1.persona, phase: p1.phases[0], agentText: 'x', harnessName: 'Claude Code' }));
  const rows = lifecycleRows([{ key: 'k', project: p1.id, model: 'opus', arm: 'A', rep: 1, label: 'main', phases: [], checks: {} }], []);
  assert.ok(rows.every((r) => !('harness' in r) && !('tokens' in r)));
});

// ---- CLI -------------------------------------------------------------------------------------------

test('codexCliOptions: the user\'s Codex model by default, its own label, arm A only, choices checked', () => {
  const readDefaults = () => ({ model: 'gpt-6-luna', effort: 'medium' });
  const o = codexCliOptions(['run', '--harness', 'codex'], { label: 'codex-trial', home: '/u', readDefaults });
  assert.deepEqual(o, { model: 'gpt-6-luna', effort: 'medium', sandbox: 'bypass', hookTrust: 'state', mcpMode: 'harness', memories: false, auth: '/u/.codex/auth.json' });
  assert.equal(codexCliOptions(['run', '--codex-memories', 'on'], { label: 'x', readDefaults }).memories, true);
  assert.throws(() => codexCliOptions(['run', '--codex-memories', 'maybe'], { label: 'x', readDefaults }), /codex-memories/);
  assert.equal(codexCliOptions(['run', '--codex-model', 'gpt-x', '--codex-effort', 'high', '--codex-hook-trust', 'none', '--codex-sandbox', 'workspace-write', '--codex-mcp', 'agent', '--codex-auth', '/a.json'], { label: 'x', home: '/u', readDefaults }).hookTrust, 'none');
  assert.throws(() => codexCliOptions(['run'], { label: 'main', readDefaults }), /--label other than main/);
  assert.throws(() => codexCliOptions(['run'], { label: 'x', readDefaults: () => ({ model: null }) }), /--codex-model/);
  assert.throws(() => codexCliOptions(['run', '--arms', 'fork,A'], { label: 'x', readDefaults }), /--arms A/);
  assert.throws(() => codexCliOptions(['run', '--models', 'opus'], { label: 'x', readDefaults }), /--models/);
  assert.equal(codexCliOptions(['run', '--models', 'gpt-6-luna'], { label: 'x', readDefaults }).model, 'gpt-6-luna');
  assert.throws(() => codexCliOptions(['run', '--codex-hook-trust', 'maybe'], { label: 'x', readDefaults }), /codex-hook-trust/);
  assert.throws(() => codexCliOptions(['run', '--codex-mcp', 'both'], { label: 'x', readDefaults }), /codex-mcp/);
});

test('isWorkspaceForced: only an installed-by-default plugin from a remote marketplace', async () => {
  const { isWorkspaceForced } = await import('../evals/lifecycle/codex.mjs');
  assert.equal(isWorkspaceForced({ pluginId: 'pages@openai-curated-remote', marketplaceName: 'openai-curated-remote', installPolicy: 'INSTALLED_BY_DEFAULT' }), true);
  assert.equal(isWorkspaceForced({ pluginId: 'pages@openai-curated-remote', installPolicy: 'INSTALLED_BY_DEFAULT' }), true);
  assert.equal(isWorkspaceForced({ pluginId: 'superpowers@superpowers-dev', marketplaceName: 'superpowers-dev', installPolicy: 'AVAILABLE' }), false);
  assert.equal(isWorkspaceForced({ pluginId: 'x@local-market', marketplaceName: 'local-market', installPolicy: 'INSTALLED_BY_DEFAULT' }), false);
  assert.equal(isWorkspaceForced({ pluginId: 'y@openai-curated-remote', marketplaceName: 'openai-curated-remote', installPolicy: 'AVAILABLE' }), false);
});

test('a Codex turn that fails because the workspace is out of credits is infrastructure, not a result', async () => {
  const { normalizeCodexTurn } = await import('../evals/lifecycle/codex.mjs');
  const { infraFailure } = await import('../evals/lib/runs.mjs');
  const msg = 'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.';
  const events = normalizeCodexTurn({ events: [
    { type: 'thread.started', thread_id: 't1' }, { type: 'turn.started' },
    { type: 'error', message: msg }, { type: 'turn.failed', error: { message: msg } },
  ] });
  const infra = infraFailure([{ code: 1, stderr: '', events }]);
  assert.ok(infra && /out of credits/.test(infra), `expected an infrastructure failure, got ${infra}`);
});
