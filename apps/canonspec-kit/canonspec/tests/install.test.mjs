import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  detectHarnesses,
  planInstall,
  detectSuperpowers,
  detectOldKit,
  superpowersInstallCommand,
  mergeOpencodePlugin,
  mergeCodexHook,
  removeCodexHook,
  codexHookCommand,
  codexHookEntry,
  opencodePluginKey,
  CODEX_HOOK_MARKER,
  UNKNOWN,
  parseArgs,
  main,
  realExec,
} from '../bin/install.mjs';
import { PLUGINS, MARKETPLACE } from '../lib/layout.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'canonspec-kit-install-'));
const config = JSON.parse(
  readFileSync(new URL('../kit.config.json', import.meta.url), 'utf8'),
);
const installBin = fileURLToPath(new URL('../bin/install.mjs', import.meta.url));
const repoUrl = 'https://example.com/x';
const MK = 'canonspec-kit';
const CORE = 'canonspec';
const DEV = 'canonspec-dev';
const OC = `canonspec@git+${repoUrl}.git`;
const OC_DEV = [OC, { canonspecDev: true }];
// The same entry in the V2 `plugins` list's shape.
const OC_DEV_V2 = { package: OC, options: { canonspecDev: true } };
const OLD_OC = `canonspec-kit@git+${repoUrl}.git`;
const claudeInstall = (p, ...extra) => ['claude', 'plugin', 'install', p, '--marketplace', repoUrl, ...extra];
const SP_OPENCODE = 'superpowers@git+https://github.com/obra/superpowers.git';
const all3 = { claude: true, codex: true, opencode: true };
const haveSp = { claude: true, codex: true, opencode: true };

test('detectHarnesses finds only the executables on the given PATH', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'codex'), '#!/bin/sh\n');
  chmodSync(join(dir, 'codex'), 0o755);
  writeFileSync(join(dir, 'claude'), '#!/bin/sh\n'); // not executable
  chmodSync(join(dir, 'claude'), 0o644);
  assert.deepEqual(detectHarnesses(dir), { claude: false, codex: true, opencode: false });
  assert.deepEqual(detectHarnesses(['/nonexistent-dir', dir].join(delimiter)), {
    claude: false,
    codex: true,
    opencode: false,
  });
  assert.deepEqual(detectHarnesses(''), { claude: false, codex: false, opencode: false });
  rmSync(dir, { recursive: true, force: true });
});

test('planInstall emits the recorded commands with marketplace and repoUrl substituted', () => {
  const opts = { repoUrl, marketplace: MK, configHome: '/h/.config', codexHome: '/h/.codex', kitDir: '/h/.canonspec/kit', superpowers: haveSp };
  // Coding: both plugins, canonspec first (Codex has no dependency field, so the installer adds both).
  assert.deepEqual(planInstall(all3, { ...opts, dev: true }), [
    { harness: 'claude', kind: 'refresh', optional: true, command: ['claude', 'plugin', 'marketplace', 'update', MK] },
    { harness: 'claude', kind: 'kit', plugin: CORE, command: ['claude', 'plugin', 'install', CORE, '--marketplace', repoUrl] },
    { harness: 'claude', kind: 'kit', plugin: DEV, command: ['claude', 'plugin', 'install', DEV, '--marketplace', repoUrl] },
    { harness: 'codex', kind: 'kit', command: ['codex', 'plugin', 'marketplace', 'add', repoUrl] },
    { harness: 'codex', kind: 'refresh', optional: true, command: ['codex', 'plugin', 'marketplace', 'upgrade', MK] },
    { harness: 'codex', kind: 'kit', plugin: CORE, command: ['codex', 'plugin', 'add', `${CORE}@${MK}`] },
    { harness: 'codex', kind: 'kit', plugin: DEV, command: ['codex', 'plugin', 'add', `${DEV}@${MK}`] },
    { harness: 'codex', kind: 'codexHook', hookEdit: { file: '/h/.codex/hooks.json', dir: '/h/.canonspec/kit/canonspec', plugin: CORE } },
    { harness: 'codex', kind: 'codexHook', hookEdit: { file: '/h/.codex/hooks.json', dir: '/h/.canonspec/kit/canonspec-dev', plugin: DEV } },
    {
      harness: 'opencode',
      kind: 'kit',
      command: null,
      configEdit: { file: '/h/.config/opencode/opencode.json', key: 'plugin', value: [OC, { canonspecDev: true }] },
    },
  ]);
  // Not coding: canonspec only; a canonspec-dev hook left from an earlier install goes.
  assert.deepEqual(planInstall(all3, { ...opts, dev: false }), [
    { harness: 'claude', kind: 'refresh', optional: true, command: ['claude', 'plugin', 'marketplace', 'update', MK] },
    { harness: 'claude', kind: 'kit', plugin: CORE, command: ['claude', 'plugin', 'install', CORE, '--marketplace', repoUrl] },
    { harness: 'codex', kind: 'kit', command: ['codex', 'plugin', 'marketplace', 'add', repoUrl] },
    { harness: 'codex', kind: 'refresh', optional: true, command: ['codex', 'plugin', 'marketplace', 'upgrade', MK] },
    { harness: 'codex', kind: 'kit', plugin: CORE, command: ['codex', 'plugin', 'add', `${CORE}@${MK}`] },
    { harness: 'codex', kind: 'codexHook', hookEdit: { file: '/h/.codex/hooks.json', dir: '/h/.canonspec/kit/canonspec', plugin: CORE } },
    { harness: 'codex', kind: 'codexHook', hookRemove: { file: '/h/.codex/hooks.json', dir: '/h/.canonspec/kit/canonspec-dev', plugin: DEV } },
    { harness: 'opencode', kind: 'kit', command: null, configEdit: { file: '/h/.config/opencode/opencode.json', key: 'plugin', value: OC } },
  ]);
});

test('planInstall skips harnesses that were not found and never doubles .git', () => {
  assert.deepEqual(planInstall({ claude: false, codex: false, opencode: false }, { repoUrl, marketplace: MK }), []);
  const [oc] = planInstall(
    { claude: false, codex: false, opencode: true },
    { repoUrl: `${repoUrl}.git`, marketplace: MK, configHome: '/c', superpowers: haveSp },
  );
  assert.equal(oc.configEdit.value, OC);
});

test('--no-dev plans canonspec only and never superpowers', () => {
  for (const superpowers of [{}, { claude: false, codex: false, opencode: false }, { claude: UNKNOWN, codex: UNKNOWN, opencode: UNKNOWN }]) {
    const plan = planInstall(all3, { repoUrl, marketplace: MK, configHome: '/c', codexHome: '/x', kitDir: '/k', superpowers, dev: false });
    assert.ok(!plan.some((s) => s.kind === 'superpowers'), JSON.stringify(plan));
    assert.ok(!JSON.stringify(plan).includes('superpowers'), 'not even a notice');
    assert.ok(!plan.some((s) => s.plugin === DEV && s.command), 'no canonspec-dev install');
    assert.equal(plan.find((s) => s.harness === 'opencode').configEdit.value, OC, 'plain string, no canonspecDev option');
  }
});

test('--dev plans superpowers (when missing), canonspec, canonspec-dev', () => {
  const plan = planInstall(all3, { repoUrl, marketplace: MK, configHome: '/c', codexHome: '/x', kitDir: '/k', superpowers: { claude: false, codex: false, opencode: false }, dev: true });
  const order = (h) => plan.filter((s) => s.harness === h && s.kind !== 'codexHook' && s.kind !== 'refresh').map((s) => (s.kind === 'superpowers' ? 'superpowers' : s.plugin ?? 'marketplace'));
  assert.deepEqual(order('claude'), ['superpowers', CORE, DEV]);
  assert.deepEqual(order('codex'), ['superpowers', 'marketplace', CORE, DEV]);
  // OpenCode: superpowers comes earlier in the list than canonspec.
  assert.deepEqual(plan.filter((s) => s.harness === 'opencode').map((s) => s.configEdit.value), [SP_OPENCODE, [OC, { canonspecDev: true }]]);
  assert.deepEqual(plan.filter((s) => s.kind === 'codexHook').map((s) => s.hookEdit.plugin), [CORE, DEV]);
});

test('superpowersInstallCommand gives the recorded command per harness', () => {
  assert.deepEqual(superpowersInstallCommand('claude'), ['claude', 'plugin', 'install', 'superpowers@anthropic-plugin-directory']);
  assert.deepEqual(superpowersInstallCommand('codex'), ['codex', 'plugin', 'add', 'superpowers@openai-curated']);
  assert.deepEqual(superpowersInstallCommand('opencode'), { configEdit: { key: 'plugin', value: SP_OPENCODE } });
});

test('planInstall adds a superpowers step only where it is missing', () => {
  const opts = { repoUrl, marketplace: MK, configHome: '/h/.config', codexHome: '/h/.codex', kitDir: '/k', dev: true };
  const none = planInstall(all3, { ...opts, superpowers: { claude: false, codex: false, opencode: false } });
  const sp = none.filter((s) => s.kind === 'superpowers');
  assert.deepEqual(sp.map((s) => s.harness), ['claude', 'codex', 'opencode']);
  // Superpowers goes in before the kit, in every harness.
  for (const h of ['claude', 'codex', 'opencode']) {
    const steps = none.filter((s) => s.harness === h);
    assert.equal(steps[0].kind, 'superpowers', h);
  }
  const [claudeSp, codexSp, ocSp] = sp;
  assert.deepEqual(claudeSp.command, ['claude', 'plugin', 'install', 'superpowers@anthropic-plugin-directory']);
  assert.deepEqual(claudeSp.fallback, [['claude', 'plugin', 'install', 'superpowers@claude-plugins-official']]);
  assert.deepEqual(codexSp.command, ['codex', 'plugin', 'add', 'superpowers@openai-curated']);
  assert.deepEqual(codexSp.fallback, [
    ['codex', 'plugin', 'marketplace', 'add', 'obra/superpowers'],
    ['codex', 'plugin', 'add', 'superpowers@superpowers-dev'],
  ]);
  assert.deepEqual(ocSp.configEdit, { file: '/h/.config/opencode/opencode.json', key: 'plugin', value: SP_OPENCODE });

  const some = planInstall(all3, { ...opts, superpowers: { claude: true, codex: false, opencode: true } });
  assert.deepEqual(some.filter((s) => s.kind === 'superpowers').map((s) => s.harness), ['codex']);
  assert.deepEqual(planInstall(all3, { ...opts, superpowers: haveSp }).filter((s) => s.kind === 'superpowers'), []);

  // Project scope: Claude's superpowers goes in at the same scope; Codex is skipped whole.
  const proj = planInstall(all3, { ...opts, scope: 'project', cwd: '/proj', superpowers: {} });
  const projSp = proj.filter((s) => s.kind === 'superpowers');
  assert.deepEqual(projSp.map((s) => s.harness), ['claude', 'opencode']);
  assert.deepEqual(projSp[0].command.slice(-2), ['--scope', 'project']);
  assert.deepEqual(projSp[0].fallback[0].slice(-2), ['--scope', 'project']);
  assert.equal(projSp[0].cwd, '/proj');
  assert.equal(projSp[1].configEdit.file, '/proj/opencode.json');
});

test('planInstall never plans an uninstall or disable of superpowers', () => {
  for (const superpowers of [{}, haveSp, { claude: true, codex: false, opencode: false }]) {
    for (const [scope, dev] of [['user', true], ['project', true], ['user', false]]) {
      const plan = planInstall(all3, { repoUrl, marketplace: MK, configHome: '/c', codexHome: '/x', kitDir: '/k', scope, cwd: '/p', superpowers, dev });
      const commands = plan.flatMap((s) => [s.command, ...(s.fallback ?? [])]).filter(Boolean);
      for (const c of commands) {
        const text = c.join(' ');
        assert.doesNotMatch(text, /\b(uninstall|remove|disable|rm)\b/, text);
      }
    }
  }
});

test('detectSuperpowers reads each harness', () => {
  const dir = tmp();
  const ocFile = join(dir, 'opencode.json');
  writeFileSync(ocFile, JSON.stringify({ plugin: [SP_OPENCODE] }));
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'claude')
      return JSON.stringify([{ id: 'other@m', scope: 'user' }, { id: 'superpowers@anthropic-plugin-directory', scope: 'user', enabled: false }]);
    if (cmd === 'codex')
      return JSON.stringify({ installed: [{ name: 'superpowers', pluginId: 'superpowers@openai-curated' }], available: [] });
    throw new Error('unexpected');
  };
  assert.deepEqual(detectSuperpowers(all3, { run, opencodeConfigFile: ocFile }), haveSp);
  assert.deepEqual(calls, [
    ['claude', 'plugin', 'list', '--json'],
    ['codex', 'plugin', 'list', '--json'],
  ]);
  // V2 key and a pinned spec count too.
  writeFileSync(ocFile, JSON.stringify({ plugins: [`${SP_OPENCODE}#v7.0.2`] }));
  assert.equal(detectSuperpowers({ opencode: true }, { run, opencodeConfigFile: ocFile }).opencode, true);
  // Project scope reads the user config and the project's opencode.json: either one counts.
  assert.equal(detectSuperpowers({ opencode: true }, { run, opencodeConfigFile: [ocFile, join(dir, 'missing.json')] }).opencode, true);
  // A name that merely contains superpowers does not count.
  const lookalike = (cmd) =>
    cmd === 'claude' ? JSON.stringify([{ id: 'superpowers-extra@m' }]) : JSON.stringify({ installed: [{ name: 'superpowers-lab' }] });
  writeFileSync(ocFile, JSON.stringify({ plugin: ['superpowers-lab@git+https://example.com/x.git'] }));
  assert.deepEqual(detectSuperpowers(all3, { run: lookalike, opencodeConfigFile: ocFile }), {
    claude: false,
    codex: false,
    opencode: false,
  });
  // empty lists / missing config / harness absent => false
  assert.deepEqual(
    detectSuperpowers(all3, { run: (cmd) => (cmd === 'claude' ? '[]' : '{"installed":[]}'), opencodeConfigFile: join(dir, 'missing.json') }),
    { claude: false, codex: false, opencode: false },
  );
  assert.deepEqual(detectSuperpowers({ claude: false, codex: false, opencode: false }, { run, opencodeConfigFile: ocFile }), {
    claude: false,
    codex: false,
    opencode: false,
  });
  rmSync(dir, { recursive: true, force: true });
});

test('detectSuperpowers reports unknown, never false, when a listing fails', () => {
  const dir = tmp();
  const missing = join(dir, 'missing.json');
  const cli = (out) => ({ run: () => out, opencodeConfigFile: missing });
  // The command fails: non-zero exit or the 20 s timeout both make execFileSync throw.
  const runFails = { run: () => { throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }); }, opencodeConfigFile: missing };
  assert.deepEqual(detectSuperpowers({ claude: true, codex: true }, runFails), { claude: UNKNOWN, codex: UNKNOWN, opencode: false });
  // Output that is not JSON.
  assert.deepEqual(detectSuperpowers({ claude: true, codex: true }, cli('Error: not logged in')), { claude: UNKNOWN, codex: UNKNOWN, opencode: false });
  // JSON of another shape.
  assert.deepEqual(detectSuperpowers({ claude: true, codex: true }, cli('{"plugins":[]}')), { claude: UNKNOWN, codex: UNKNOWN, opencode: false });
  assert.deepEqual(detectSuperpowers({ claude: true }, cli('[{"name":"superpowers"}]')).claude, UNKNOWN);
  // OpenCode config that is JSONC, malformed, or whose plugin list is not a list.
  const oc = join(dir, 'opencode.json');
  for (const text of [`{\n  // mine\n  "plugin": ["${SP_OPENCODE}"]\n}\n`, '{"plugin": [', '{"plugin": "superpowers"}']) {
    writeFileSync(oc, text);
    assert.equal(detectSuperpowers({ opencode: true }, { opencodeConfigFile: oc }).opencode, UNKNOWN, text);
    // superpowers found in another config still counts.
    const good = join(dir, 'good.json');
    writeFileSync(good, JSON.stringify({ plugin: [SP_OPENCODE] }));
    assert.equal(detectSuperpowers({ opencode: true }, { opencodeConfigFile: [good, oc] }).opencode, true, text);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('planInstall: unknown superpowers plans no install, only a note', () => {
  const plan = planInstall(all3, {
    repoUrl,
    marketplace: MK,
    configHome: '/c',
    codexHome: '/x',
    kitDir: '/k',
    superpowers: { claude: UNKNOWN, codex: UNKNOWN, opencode: UNKNOWN },
    dev: true,
  });
  const sp = plan.filter((s) => s.kind === 'superpowers');
  assert.deepEqual(
    sp,
    ['claude', 'codex', 'opencode'].map((h) => ({
      harness: h,
      kind: 'superpowers',
      command: null,
      notice: `could not check for superpowers in ${h}; install it yourself if missing`,
    })),
  );
  assert.ok(!plan.some((s) => s.configEdit?.value === SP_OPENCODE));
});

test('detectOldKit returns the installed old kit ids per harness', () => {
  const dir = tmp();
  const ocFile = join(dir, 'opencode.json');
  writeFileSync(
    ocFile,
    JSON.stringify({ plugin: [SP_OPENCODE, 'canonspec-agent@git+https://github.com/x/canonspec-agent.git', OC_DEV, OLD_OC] }),
  );
  const run = (cmd) => {
    if (cmd === 'claude')
      return JSON.stringify([{ id: 'screen-spec-agent@screen-spec-agent' }, { id: 'superpowers@m' }, { id: 'canonspec-kit@canonspec-kit' }, { id: 'canonspec@canonspec-kit' }, { id: 'canonspec-dev@canonspec-kit' }]);
    if (cmd === 'codex') return JSON.stringify({ installed: [{ name: 'canonspec-agent', pluginId: 'canonspec-agent@canonspec-agent' }, { name: 'canonspec', pluginId: 'canonspec@canonspec-kit' }] });
    throw new Error('unexpected');
  };
  // The single-plugin canonspec-kit is an old kit too; the new canonspec plugins are not.
  assert.deepEqual(detectOldKit(all3, { run, opencodeConfigFile: ocFile }), [
    'claude:screen-spec-agent@screen-spec-agent',
    'claude:canonspec-kit@canonspec-kit',
    'codex:canonspec-agent@canonspec-agent',
    'opencode:canonspec-agent@git+https://github.com/x/canonspec-agent.git',
    `opencode:${OLD_OC}`,
  ]);
  assert.deepEqual(detectOldKit(all3, { run: () => '[]', opencodeConfigFile: join(dir, 'none.json') }), []);
  rmSync(dir, { recursive: true, force: true });
});

test('mergeOpencodePlugin adds non-destructively, is idempotent, skips non-JSON', () => {
  const dir = tmp();
  const f = join(dir, 'opencode.json');
  const value = OC;
  // missing file => created
  assert.equal(mergeOpencodePlugin(f, 'plugin', value).status, 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { plugin: [value] });
  assert.equal(mergeOpencodePlugin(f, 'plugin', value).status, 'exists');
  // preserves other keys and entries
  writeFileSync(f, JSON.stringify({ theme: 'x', plugin: ['a'] }));
  assert.equal(mergeOpencodePlugin(f, 'plugin', value).status, 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { theme: 'x', plugin: ['a', value] });
  // JSONC with comments => untouched, snippet returned
  const jsonc = '{\n  // hi\n  "plugin": []\n}\n';
  writeFileSync(f, jsonc);
  const r = mergeOpencodePlugin(f, 'plugin', value);
  assert.equal(r.status, 'skipped');
  assert.match(r.snippet, /"plugin"/);
  assert.equal(readFileSync(f, 'utf8'), jsonc);
  // plugin key of wrong type => skipped
  writeFileSync(f, '{"plugin":"nope"}');
  assert.equal(mergeOpencodePlugin(f, 'plugin', value).status, 'skipped');
  rmSync(dir, { recursive: true, force: true });
});

test('mergeOpencodePlugin: switching between dev and core-only replaces the entry, never adds a second', () => {
  const dir = tmp();
  const f = join(dir, 'opencode.json');
  writeFileSync(f, JSON.stringify({ plugin: [SP_OPENCODE, OC, 'other@git+https://example.com/o.git'] }));
  assert.equal(mergeOpencodePlugin(f, 'plugin', OC_DEV).status, 'updated');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).plugin, [SP_OPENCODE, 'other@git+https://example.com/o.git', OC_DEV]);
  assert.equal(mergeOpencodePlugin(f, 'plugin', OC_DEV).status, 'exists');
  assert.equal(mergeOpencodePlugin(f, 'plugin', OC).status, 'updated');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).plugin, [SP_OPENCODE, 'other@git+https://example.com/o.git', OC]);
  // An entry under the other key (or pinned to a ref) is the same plugin: moved, not doubled.
  writeFileSync(f, JSON.stringify({ plugin: [`${OC}#v1`], plugins: [SP_OPENCODE] }));
  assert.equal(mergeOpencodePlugin(f, 'plugins', OC_DEV).status, 'updated');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { plugin: [], plugins: [SP_OPENCODE, OC_DEV] });
  // The old canonspec-kit entry comes from the same repository but is another plugin: left for the old-kit question.
  writeFileSync(f, JSON.stringify({ plugin: [OLD_OC] }));
  assert.equal(mergeOpencodePlugin(f, 'plugin', OC).status, 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).plugin, [OLD_OC, OC]);
  rmSync(dir, { recursive: true, force: true });
});

// ---- Codex hook ----
const SCRIPT = '/h/.canonspec/kit/canonspec/codex-session-start.mjs';
const DEV_SCRIPT = '/h/.canonspec/kit/canonspec-dev/codex-session-start.mjs';
const OLD_SCRIPT = '/h/.canonspec/kit/canonspec-kit/codex-session-start.mjs';
const isOurs = (c) => CODEX_HOOK_MARKER.some((m) => c.includes(m));
const foreign = { matcher: 'startup', hooks: [{ type: 'command', command: 'python3 ~/.codex/hooks/mine.py' }] };

test('codex hook command quotes the script path (home with a space)', () => {
  const posix = codexHookCommand('/Users/a b/.canonspec/kit/canonspec/codex-session-start.mjs', 'darwin');
  assert.equal(posix, "node '/Users/a b/.canonspec/kit/canonspec/codex-session-start.mjs'");
  assert.equal(codexHookCommand("/home/o'neil/x/canonspec/codex-session-start.mjs", 'linux'), "node '/home/o'\\''neil/x/canonspec/codex-session-start.mjs'");
  const win = codexHookCommand('C:\\Users\\A B\\.canonspec\\kit\\canonspec-dev\\codex-session-start.mjs', 'win32');
  assert.equal(win, 'node "C:/Users/A B/.canonspec/kit/canonspec-dev/codex-session-start.mjs"');
  for (const c of [posix, win]) assert.ok(isOurs(c), c);
  // One marker per plugin, and the single-plugin kit's (removed on migration).
  assert.deepEqual(CODEX_HOOK_MARKER, ['canonspec/codex-session-start.mjs', 'canonspec-dev/codex-session-start.mjs', 'canonspec-kit/codex-session-start.mjs']);
});

test('codexHookEntry: SessionStart group with a context limit per addendum part', () => {
  const e = codexHookEntry(SCRIPT, { partCount: 2, platform: 'linux' });
  assert.deepEqual(e, {
    matcher: 'startup|clear|compact',
    hooks: [{ type: 'command', command: `node '${SCRIPT}'`, timeout: 30, additionalContextLimit: 10000 }],
  });
});

test('mergeCodexHook is idempotent and keeps foreign hooks', () => {
  const dir = tmp();
  const f = join(dir, 'codex', 'hooks.json');
  const entry = codexHookEntry(SCRIPT, { partCount: 1, platform: 'linux' });
  // missing file => created
  assert.equal(mergeCodexHook(f, entry, CORE), 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { hooks: { SessionStart: [entry] } });
  assert.equal(mergeCodexHook(f, entry, CORE), 'exists');
  // foreign hooks (other events and other SessionStart groups) survive
  const pre = { hooks: { SessionStart: [foreign], Stop: [foreign] }, other: 1 };
  writeFileSync(f, JSON.stringify(pre));
  assert.equal(mergeCodexHook(f, entry, CORE), 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { hooks: { SessionStart: [foreign, entry], Stop: [foreign] }, other: 1 });
  assert.equal(mergeCodexHook(f, entry, CORE), 'exists');
  // a stale entry of ours is replaced, not duplicated
  const newer = codexHookEntry(SCRIPT, { partCount: 2, platform: 'linux' });
  assert.equal(mergeCodexHook(f, newer, CORE), 'added');
  const after = JSON.parse(readFileSync(f, 'utf8')).hooks.SessionStart;
  assert.deepEqual(after, [foreign, newer]);
  // not plain JSON / wrong shapes => untouched
  for (const bad of ['{ // c\n}', '[]', '{"hooks":[]}', '{"hooks":{"SessionStart":{}}}']) {
    writeFileSync(f, bad);
    assert.equal(mergeCodexHook(f, entry, CORE), 'skipped', bad);
    assert.equal(readFileSync(f, 'utf8'), bad);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('mergeCodexHook: one entry per plugin; the old canonspec-kit entry goes', () => {
  const dir = tmp();
  const f = join(dir, 'hooks.json');
  const core = codexHookEntry(SCRIPT, { partCount: 1, platform: 'linux' });
  const dev = codexHookEntry(DEV_SCRIPT, { partCount: 2, platform: 'linux' });
  const old = codexHookEntry(OLD_SCRIPT, { partCount: 2, platform: 'linux' });
  writeFileSync(f, JSON.stringify({ hooks: { SessionStart: [foreign, old] } }));
  assert.equal(mergeCodexHook(f, core, CORE), 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).hooks.SessionStart, [foreign, core]);
  assert.equal(mergeCodexHook(f, dev, DEV), 'added');
  assert.equal(mergeCodexHook(f, core, CORE), 'exists', "the other plugin's entry is not a stale one of this plugin");
  assert.equal(mergeCodexHook(f, dev, DEV), 'exists');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).hooks.SessionStart, [foreign, core, dev]);
  assert.throws(() => mergeCodexHook(f, core, 'superpowers'), /plugin/);
  // removeCodexHook with plugins removes only theirs.
  assert.equal(removeCodexHook(f, [DEV]), 'removed');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).hooks.SessionStart, [foreign, core]);
  assert.equal(removeCodexHook(f, [DEV]), 'absent');
  // A path that merely ends in "canonspec" is not ours.
  const lookalike = codexHookEntry('/opt/notcanonspec/codex-session-start.mjs', { partCount: 1, platform: 'linux' });
  writeFileSync(f, JSON.stringify({ hooks: { SessionStart: [lookalike] } }));
  assert.equal(removeCodexHook(f), 'absent');
  rmSync(dir, { recursive: true, force: true });
});

test('removeCodexHook removes only ours', () => {
  const dir = tmp();
  const f = join(dir, 'hooks.json');
  assert.equal(removeCodexHook(f), 'absent');
  const ours = codexHookEntry(SCRIPT, { partCount: 1, platform: 'linux' });
  const dev = codexHookEntry(DEV_SCRIPT, { partCount: 1, platform: 'linux' });
  const winOld = codexHookEntry('C:\\Users\\a\\.canonspec\\kit\\canonspec-kit\\codex-session-start.mjs', { partCount: 1, platform: 'win32' });
  // a group that mixes a foreign handler with ours keeps the foreign one
  const mixed = { matcher: 'startup', hooks: [...foreign.hooks, ...ours.hooks] };
  writeFileSync(f, JSON.stringify({ hooks: { SessionStart: [foreign, ours, mixed, dev, winOld], Stop: [foreign] } }));
  assert.equal(removeCodexHook(f), 'removed');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), {
    hooks: { SessionStart: [foreign, { matcher: 'startup', hooks: foreign.hooks }], Stop: [foreign] },
  });
  assert.equal(removeCodexHook(f), 'absent');
  rmSync(dir, { recursive: true, force: true });
});

// ---- CLI ----
test('CLI --dry-run prints one block per detected harness and touches nothing', () => {
  const bin = tmp();
  const home = tmp();
  for (const n of ['claude', 'opencode']) {
    // fake harnesses: dry-run may only run the read-only `plugin list --json`
    writeFileSync(join(bin, n), `#!/bin/sh\necho "$@" >> "${join(bin, 'calls.log')}"\nexit 1\n`);
    chmodSync(join(bin, n), 0o755);
  }
  const env = { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const out = execFileSync(process.execPath, [installBin, '--dry-run', '--repo', repoUrl], { env, encoding: 'utf8' });
  // No canonspec-kit installed: the code question's default is no, so canonspec only and no superpowers.
  assert.match(out, new RegExp(`claude plugin install canonspec --marketplace ${repoUrl}`));
  assert.ok(out.includes(JSON.stringify(OC)), out);
  assert.doesNotMatch(out, /plugin install canonspec-dev|canonspecDev/);
  assert.doesNotMatch(out, /superpowers@|could not check for superpowers/);
  assert.match(out, /--dev/, 'says how to answer the code question');
  assert.doesNotMatch(out, /codex/);
  // one read-only list call per harness, shared by the superpowers and old-kit checks, and the
  // read-only `opencode --version` that picks OpenCode's plugin key
  const calls = readFileSync(join(bin, 'calls.log'), 'utf8').trim().split('\n');
  assert.deepEqual(calls, ['plugin list --json', '--version']);
  assert.equal((out.match(/^  (claude|opencode):$/gm) ?? []).length, 2);
  assert.doesNotMatch(out, /REPLACES|replaces upstream/i);
  assert.match(out, /never uninstalls, disables or changes superpowers/);
  assert.match(out, /Next: in a project repo, ask your agent to set up Canonspec \(the setup skill\)\./);
  assert.throws(() => readFileSync(join(home, '.config/opencode/opencode.json')));
  // --dev: superpowers where missing, then both plugins.
  const dev = execFileSync(process.execPath, [installBin, '--dry-run', '--dev', '--repo', repoUrl], { env, encoding: 'utf8' });
  assert.match(dev, new RegExp(`claude plugin install canonspec-dev --marketplace ${repoUrl}`));
  // claude's listing failed (the fake exits 1): superpowers may be there, so nothing is planned for it
  assert.doesNotMatch(dev, /superpowers@anthropic-plugin-directory/);
  assert.match(dev, /could not check for superpowers in claude; install it yourself if missing/);
  // OpenCode has no config yet, so superpowers is known to be missing and the plan adds it
  assert.ok(dev.includes(SP_OPENCODE));
  assert.ok(dev.includes(JSON.stringify(OC_DEV)), dev);
  assert.match(dev, /never uninstalls, disables or changes superpowers/);
  assert.throws(() => readFileSync(join(home, '.config/opencode/opencode.json')));
  rmSync(bin, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

test('CLI defaults --repo to kit.config.json distRepo', () => {
  const bin = tmp();
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'claude'), 0o755);
  const out = execFileSync(process.execPath, [installBin, '--dry-run'], {
    env: { PATH: bin, HOME: bin },
    encoding: 'utf8',
  });
  assert.ok(out.includes(config.distRepo));
  rmSync(bin, { recursive: true, force: true });
});

test('parseArgs validates --only, --scope, --repo, --dev/--no-dev and sets defaults', () => {
  assert.deepEqual(parseArgs([], 'D'), { dryRun: false, repo: 'D', only: null, scope: 'user', yes: false, removeOldKit: false, dev: null });
  const o = parseArgs(['--yes', '--only', 'claude,opencode', '--scope', 'project', '--dry-run', '--remove-old-kit'], 'D');
  assert.deepEqual(o.only, ['claude', 'opencode']);
  assert.equal(o.scope, 'project');
  assert.equal(o.yes, true);
  assert.equal(o.removeOldKit, true);
  assert.equal(parseArgs(['--dev'], 'D').dev, true);
  assert.equal(parseArgs(['--no-dev'], 'D').dev, false);
  assert.throws(() => parseArgs(['--dev', '--no-dev'], 'D'), /--dev.*--no-dev/);
  assert.throws(() => parseArgs(['--only', 'claude,vim'], 'D'), /unknown harness.*vim/);
  assert.throws(() => parseArgs(['--only'], 'D'), /--only/);
  assert.throws(() => parseArgs(['--scope', 'local'], 'D'), /--scope/);
  assert.throws(() => parseArgs(['--scope'], 'D'), /--scope/);
  assert.throws(() => parseArgs(['--repo', '--yes'], 'D'), /--repo/);
  assert.throws(() => parseArgs(['--repo'], 'D'), /--repo/);
});

test('planInstall scope project: claude scoped, codex skipped, opencode in cwd', () => {
  const plan = planInstall(all3, { repoUrl, marketplace: MK, configHome: '/h/.config', scope: 'project', cwd: '/proj', superpowers: haveSp, dev: true });
  assert.deepEqual(plan.slice(0, 3), [
    { harness: 'claude', kind: 'refresh', optional: true, command: ['claude', 'plugin', 'marketplace', 'update', MK], cwd: '/proj' },
    { harness: 'claude', kind: 'kit', plugin: CORE, command: claudeInstall(CORE, '--scope', 'project'), cwd: '/proj' },
    { harness: 'claude', kind: 'kit', plugin: DEV, command: claudeInstall(DEV, '--scope', 'project'), cwd: '/proj' },
  ]);
  const codex = plan.filter((s) => s.harness === 'codex');
  assert.equal(codex.length, 1);
  assert.equal(codex[0].command, null);
  assert.match(codex[0].skipped, /Codex has no project scope; skipped \(use --scope user to install globally\)/);
  const oc = plan.find((s) => s.harness === 'opencode');
  assert.equal(oc.configEdit.file, '/proj/opencode.json');
});

test('planInstall --only limits harnesses', () => {
  const plan = planInstall(all3, { repoUrl, marketplace: MK, only: ['codex'] });
  assert.deepEqual([...new Set(plan.map((s) => s.harness))], ['codex']);
});

// A built dist: each plugin's hooks/ with the Codex hook script and its addendum parts (canonspec one
// part, canonspec-dev two), as build-dist writes them.
function fakeDist() {
  const dir = tmp();
  for (const [plugin, parts] of [[CORE, 1], [DEV, 2]]) {
    const hooks = join(dir, 'plugins', plugin, 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'codex-session-start.mjs'), '// hook\n');
    for (let i = 1; i <= parts; i++) writeFileSync(join(hooks, `addendum-${i}.md`), `${plugin} part ${i}\n`);
    writeFileSync(join(hooks, 'session-start'), '#!/bin/sh\n');
  }
  return dir;
}

function fakeDeps(extra = {}, { list = {} } = {}) {
  const execs = [];
  // Best-effort marketplace refreshes (quiet calls), kept apart so the install sequences read as before.
  const refreshes = [];
  const bin = tmp();
  for (const n of ['claude', 'codex', 'opencode']) {
    writeFileSync(join(bin, n), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, n), 0o755);
  }
  const home = join(tmp(), 'my home');
  mkdirSync(home);
  const cwd = tmp();
  const distDir = fakeDist();
  return {
    execs,
    refreshes,
    home,
    env: { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), CODEX_HOME: join(home, '.codex') },
    cwd,
    kitDir: join(home, '.canonspec', 'kit'),
    ocFile: join(home, '.config', 'opencode', 'opencode.json'),
    deps: {
      cwd,
      distDir,
      platform: 'linux',
      // Empty listings by default; null makes that harness's listing fail.
      listRun: (cmd) => {
        const out = { claude: '[]', codex: '{"installed":[]}', ...list }[cmd];
        if (out === null || out === undefined) throw new Error('list failed');
        return out;
      },
      exec: (cmd, args, o) => { (o?.quiet ? refreshes : execs).push([cmd, ...args]); return 0; },
      ...extra,
    },
    cleanup: () => [bin, home, cwd, distDir].forEach((d) => rmSync(d, { recursive: true, force: true })),
  };
}

// superpowers is installed everywhere in these fakes unless a test says otherwise.
const spInstalled = {
  claude: JSON.stringify([{ id: 'superpowers@anthropic-plugin-directory' }]),
  codex: JSON.stringify({ installed: [{ name: 'superpowers', pluginId: 'superpowers@openai-curated' }] }),
};

test('non-TTY without --yes installs nothing, prints plan, exits 1', async () => {
  const f = fakeDeps({ isTTY: false });
  const out = [];
  const err = [];
  const code = await main(['--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => err.push(m) });
  assert.equal(code, 1);
  assert.deepEqual(f.execs, []);
  const text = [...out, ...err].join('\n');
  assert.match(text, /re-run with --yes to install non-interactively/);
  assert.match(text, /never uninstalls, disables or changes superpowers/);
  assert.match(text, /claude plugin install/);
  assert.equal(existsSync(join(f.env.CODEX_HOME, 'hooks.json')), false);
  f.cleanup();
});

test('--yes with --only installs only those harnesses', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const code = await main(['--yes', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(f.execs, [claudeInstall(CORE)]);
  f.cleanup();
});

test('missing superpowers is installed before the plugins (--dev)', async () => {
  const f = fakeDeps({ isTTY: false });
  const code = await main(['--yes', '--dev', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(f.execs, [['claude', 'plugin', 'install', 'superpowers@anthropic-plugin-directory'], claudeInstall(CORE), claudeInstall(DEV)]);
  f.cleanup();
  // --no-dev never touches superpowers, missing or not.
  const g = fakeDeps({ isTTY: false });
  assert.equal(await main(['--yes', '--no-dev', '--only', 'claude', '--repo', repoUrl], g.env, { ...g.deps, log() {}, error() {} }), 0);
  assert.deepEqual(g.execs, [claudeInstall(CORE)]);
  g.cleanup();
});

test('a failed superpowers install tries the fallback commands', async () => {
  const execs = [];
  const exec = (cmd, args) => {
    execs.push([cmd, ...args].join(' '));
    return args.includes('superpowers@openai-curated') ? 1 : 0;
  };
  const f = fakeDeps({ isTTY: false, exec });
  const code = await main(['--yes', '--dev', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(execs, [
    'codex plugin add superpowers@openai-curated',
    'codex plugin marketplace add obra/superpowers',
    'codex plugin add superpowers@superpowers-dev',
    `codex plugin marketplace add ${repoUrl}`,
    `codex plugin marketplace upgrade ${MK}`,
    `codex plugin add canonspec@${MK}`,
    `codex plugin add canonspec-dev@${MK}`,
  ]);
  f.cleanup();
});

// A machine with the old single-plugin kit has the marketplace cached with only that plugin; Claude Code and
// Codex then answer "plugin canonspec not found in marketplace canonspec-kit" until it is refreshed (real runs,
// 2026-11-20). The refresh is best effort: a new or local-path marketplace has nothing to refresh.
test('the marketplace is refreshed before the plugins install, and a failed refresh does not stop the install', async () => {
  const calls = [];
  const exec = (cmd, args, o) => {
    calls.push({ cmd: [cmd, ...args].join(' '), quiet: Boolean(o?.quiet) });
    return o?.quiet ? 1 : 0; // every refresh fails
  };
  const f = fakeDeps({ isTTY: false, exec });
  const out = [];
  const code = await main(['--yes', '--no-dev', '--only', 'claude,codex', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.equal(code, 0);
  assert.deepEqual(calls, [
    { cmd: `claude plugin marketplace update ${MK}`, quiet: true },
    { cmd: `claude plugin install canonspec --marketplace ${repoUrl}`, quiet: false },
    { cmd: `codex plugin marketplace add ${repoUrl}`, quiet: false },
    { cmd: `codex plugin marketplace upgrade ${MK}`, quiet: true },
    { cmd: `codex plugin add canonspec@${MK}`, quiet: false },
  ]);
  assert.doesNotMatch(out.join('\n'), /command failed/);
  f.cleanup();
});

test('codex install copies each plugin\'s hook and addendum parts to its kit dir and writes hooks.json', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const coreDir = join(f.kitDir, CORE);
  const devDir = join(f.kitDir, DEV);
  // a stale part from an older install must not survive
  mkdirSync(devDir, { recursive: true });
  writeFileSync(join(devDir, 'addendum-3.md'), 'stale');
  const code = await main(['--yes', '--dev', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(readdirSync(coreDir).sort(), ['addendum-1.md', 'codex-session-start.mjs']);
  assert.deepEqual(readdirSync(devDir).sort(), ['addendum-1.md', 'addendum-2.md', 'codex-session-start.mjs']);
  assert.equal(readFileSync(join(devDir, 'addendum-2.md'), 'utf8'), 'canonspec-dev part 2\n');
  assert.equal(readFileSync(join(coreDir, 'addendum-1.md'), 'utf8'), 'canonspec part 1\n');
  const hooks = JSON.parse(readFileSync(join(f.env.CODEX_HOME, 'hooks.json'), 'utf8'));
  assert.deepEqual(hooks, {
    hooks: {
      SessionStart: [
        codexHookEntry(join(coreDir, 'codex-session-start.mjs'), { partCount: 1, platform: 'linux' }),
        codexHookEntry(join(devDir, 'codex-session-start.mjs'), { partCount: 2, platform: 'linux' }),
      ],
    },
  });
  assert.match(hooks.hooks.SessionStart[0].hooks[0].command, /'.*my home.*'/);
  f.cleanup();
});

test('codex hooks: one entry per plugin after two runs, old entry gone', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const hooksFile = join(f.env.CODEX_HOME, 'hooks.json');
  const oldDir = join(f.kitDir, 'canonspec-kit');
  mkdirSync(oldDir, { recursive: true });
  writeFileSync(join(oldDir, 'codex-session-start.mjs'), '// old\n');
  mkdirSync(f.env.CODEX_HOME, { recursive: true });
  writeFileSync(hooksFile, JSON.stringify({ hooks: { SessionStart: [foreign, codexHookEntry(join(oldDir, 'codex-session-start.mjs'), { partCount: 2, platform: 'linux' })] } }));
  const run = (args) => main([...args, '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(await run(['--yes', '--dev']), 0);
  assert.equal(await run(['--yes', '--dev']), 0);
  const commands = () => JSON.parse(readFileSync(hooksFile, 'utf8')).hooks.SessionStart.flatMap((g) => g.hooks.map((h) => h.command));
  assert.deepEqual(commands(), [
    foreign.hooks[0].command,
    `node '${join(f.kitDir, CORE, 'codex-session-start.mjs')}'`,
    `node '${join(f.kitDir, DEV, 'codex-session-start.mjs')}'`,
  ]);
  assert.equal(existsSync(oldDir), false, 'the single-plugin kit\'s hook folder goes with its entry');
  // A core-only run keeps the core hook and removes the canonspec-dev one.
  assert.equal(await run(['--yes', '--no-dev']), 0);
  assert.deepEqual(commands(), [foreign.hooks[0].command, `node '${join(f.kitDir, CORE, 'codex-session-start.mjs')}'`]);
  assert.equal(existsSync(join(f.kitDir, DEV)), false);
  f.cleanup();
});

test('codex hook from a source checkout (no rendered parts) fails without writing hooks.json', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const empty = tmp();
  const err = [];
  const code = await main(['--yes', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, distDir: empty, log() {}, error: (m) => err.push(m) });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /addendum/);
  assert.equal(existsSync(join(f.env.CODEX_HOME, 'hooks.json')), false);
  rmSync(empty, { recursive: true, force: true });
  f.cleanup();
});

test('a failed listing never installs a second superpowers', async () => {
  // claude list fails, codex list prints something else; OpenCode's config is JSONC that lists superpowers.
  const f = fakeDeps({ isTTY: false }, { list: { claude: null, codex: 'Error: not logged in' } });
  mkdirSync(dirname(f.ocFile), { recursive: true });
  const jsonc = `{\n  // mine\n  "plugin": ["${SP_OPENCODE}"]\n}\n`;
  writeFileSync(f.ocFile, jsonc);
  const out = [];
  const code = await main(['--yes', '--dev', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.equal(code, 0);
  assert.ok(!f.execs.some((c) => c.join(' ').includes('superpowers')), JSON.stringify(f.execs));
  assert.deepEqual(f.execs, [
    claudeInstall(CORE),
    claudeInstall(DEV),
    ['codex', 'plugin', 'marketplace', 'add', repoUrl],
    ['codex', 'plugin', 'add', `${CORE}@${MK}`],
    ['codex', 'plugin', 'add', `${DEV}@${MK}`],
  ]);
  const text = out.join('\n');
  for (const h of ['claude', 'codex', 'opencode']) {
    assert.match(text, new RegExp(`could not check for superpowers in ${h}; install it yourself if missing`));
  }
  assert.equal(readFileSync(f.ocFile, 'utf8'), jsonc, 'the JSONC config is left alone');
  f.cleanup();
});

// ---- the code question ----------------------------------------------------------------------------

test('asks "Do you use the agent to write code?" once per run, default yes when canonspec-kit is installed, default no otherwise', async () => {
  const installQ = /^Install into (claude|codex|opencode) /;
  // Nothing installed: [y/N]; an empty answer means no → canonspec only.
  {
    const f = fakeDeps({ isTTY: true }, { list: spInstalled });
    const asked = [];
    const prompt = async (q) => { asked.push(q); return installQ.test(q) ? 'y' : ''; };
    assert.equal(await main(['--repo', repoUrl], f.env, { ...f.deps, prompt, log() {}, error() {} }), 0);
    assert.deepEqual(asked.filter((q) => !installQ.test(q)), ['Do you use the agent to write code? [y/N] '], 'asked once, before the harness questions');
    assert.equal(asked[0], 'Do you use the agent to write code? [y/N] ');
    assert.equal(asked.filter((q) => installQ.test(q)).length, 3);
    assert.ok(!f.execs.some((c) => c.join(' ').includes(DEV)), JSON.stringify(f.execs));
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')).plugin, [OC]);
    f.cleanup();
  }
  // canonspec-kit installed (in any harness): [Y/n]; an empty answer means yes → canonspec + canonspec-dev.
  {
    const f = fakeDeps({ isTTY: true }, { list: { ...spInstalled, codex: JSON.stringify({ installed: [{ pluginId: 'superpowers@openai-curated' }, { pluginId: 'canonspec-kit@canonspec-kit' }] }) } });
    const asked = [];
    const prompt = async (q) => { asked.push(q); return installQ.test(q) ? 'y' : /^Remove/.test(q) ? 'n' : ''; };
    assert.equal(await main(['--repo', repoUrl], f.env, { ...f.deps, prompt, log() {}, error() {} }), 0);
    assert.equal(asked.filter((q) => /write code/.test(q)).length, 1);
    assert.equal(asked[0], 'Do you use the agent to write code? [Y/n] ');
    assert.ok(f.execs.some((c) => c.join(' ') === claudeInstall(DEV).join(' ')), JSON.stringify(f.execs));
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')).plugin, [SP_OPENCODE, OC_DEV], 'superpowers goes in with canonspec-dev');
    f.cleanup();
  }
  // An explicit answer wins over the default; --dev / --no-dev answer it without asking.
  {
    const f = fakeDeps({ isTTY: true }, { list: spInstalled });
    const asked = [];
    await main(['--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, prompt: async (q) => { asked.push(q); return 'y'; }, log() {}, error() {} });
    assert.deepEqual(f.execs, [claudeInstall(CORE), claudeInstall(DEV)]);
    f.cleanup();
    const g = fakeDeps({ isTTY: true }, { list: spInstalled });
    const asked2 = [];
    await main(['--no-dev', '--only', 'claude', '--repo', repoUrl], g.env, { ...g.deps, prompt: async (q) => { asked2.push(q); return 'y'; }, log() {}, error() {} });
    assert.deepEqual(asked2, ['Install into claude (user)? [y/N] ']);
    assert.deepEqual(g.execs, [claudeInstall(CORE)]);
    g.cleanup();
  }
  // --yes without --dev/--no-dev takes the default: yes with canonspec-kit installed.
  {
    const f = fakeDeps({ isTTY: false }, { list: { claude: JSON.stringify([{ id: 'superpowers@anthropic-plugin-directory' }, { id: 'canonspec-kit@canonspec-kit' }]) } });
    const out = [];
    assert.equal(await main(['--yes', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) }), 0);
    assert.deepEqual(f.execs, [claudeInstall(CORE), claudeInstall(DEV)]);
    assert.match(out.join('\n'), /--no-dev/);
    f.cleanup();
  }
});

// A re-run must never downgrade a dev install it cannot see, nor remove anything because a listing failed.
test('an OpenCode dev entry counts as a dev install: --yes keeps the tuple, the question defaults to yes', async () => {
  const f = fakeDeps({ isTTY: false });
  mkdirSync(dirname(f.ocFile), { recursive: true });
  writeFileSync(f.ocFile, JSON.stringify({ plugin: [SP_OPENCODE, OC_DEV] }));
  const out = [];
  assert.equal(await main(['--yes', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) }), 0);
  assert.match(out.join('\n'), /write code\? yes \(the default/);
  assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')), { plugin: [SP_OPENCODE, OC_DEV] });
  f.cleanup();
  const g = fakeDeps({ isTTY: true });
  mkdirSync(dirname(g.ocFile), { recursive: true });
  writeFileSync(g.ocFile, JSON.stringify({ plugin: [SP_OPENCODE, OC_DEV] }));
  const asked = [];
  await main(['--only', 'opencode', '--repo', repoUrl], g.env, { ...g.deps, prompt: async (q) => { asked.push(q); return /write code/.test(q) ? '' : 'y'; }, log() {}, error() {} });
  assert.equal(asked[0], 'Do you use the agent to write code? [Y/n] ');
  assert.deepEqual(JSON.parse(readFileSync(g.ocFile, 'utf8')), { plugin: [SP_OPENCODE, OC_DEV] });
  g.cleanup();
});

test('a failed Codex listing never removes the canonspec-dev hook', async () => {
  const devHook = (f) => {
    const devDir = join(f.kitDir, DEV);
    mkdirSync(devDir, { recursive: true });
    writeFileSync(join(devDir, 'codex-session-start.mjs'), '// dev\n');
    mkdirSync(f.env.CODEX_HOME, { recursive: true });
    writeFileSync(join(f.env.CODEX_HOME, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [codexHookEntry(join(devDir, 'codex-session-start.mjs'), { partCount: 2, platform: 'linux' })] } }));
    return devDir;
  };
  const devCommands = (f) => JSON.parse(readFileSync(join(f.env.CODEX_HOME, 'hooks.json'), 'utf8')).hooks.SessionStart.flatMap((g) => g.hooks.map((h) => h.command)).filter((c) => c.includes(`/${DEV}/`));
  // The existing canonspec-dev hook is itself a sign of a dev install: the default is yes, the hook stays.
  {
    const f = fakeDeps({ isTTY: false }, { list: { codex: null } });
    const devDir = devHook(f);
    const out = [];
    assert.equal(await main(['--yes', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) }), 0);
    assert.doesNotMatch(out.join('\n'), /removed the canonspec-dev/);
    assert.match(out.join('\n'), /write code\? yes \(the default/);
    assert.equal(devCommands(f).length, 1);
    assert.ok(existsSync(devDir));
    f.cleanup();
  }
  // Defaulted to no with the Codex listing failed (no hook left to see): no removal step is planned.
  {
    const f = fakeDeps({ isTTY: false }, { list: { codex: null } });
    const out = [];
    assert.equal(await main(['--yes', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) }), 0);
    assert.doesNotMatch(out.join('\n'), /remove the canonspec-dev SessionStart hook/);
    assert.match(out.join('\n'), /could not list the Codex plugins/);
    f.cleanup();
  }
  // An explicit --no-dev still removes it.
  {
    const f = fakeDeps({ isTTY: false }, { list: { codex: null } });
    const devDir = devHook(f);
    assert.equal(await main(['--yes', '--no-dev', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
    assert.equal(devCommands(f).length, 0);
    assert.equal(existsSync(devDir), false);
    f.cleanup();
  }
});

// ---- old kits ---------------------------------------------------------------------------------------

const oldKitList = {
  claude: JSON.stringify([{ id: 'superpowers@anthropic-plugin-directory' }, { id: 'screen-spec-agent@screen-spec-agent' }]),
  codex: spInstalled.codex,
};

test('old kit found → asks before removing; --yes without --remove-old-kit keeps it', async () => {
  // Interactive: the install question comes first, then the old-kit question; n keeps it.
  {
    const f = fakeDeps({ isTTY: true }, { list: oldKitList });
    const asked = [];
    const prompt = async (q) => {
      asked.push(q);
      return /Remove|write code/.test(q) ? 'n' : 'y';
    };
    const code = await main(['--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, prompt, log() {}, error() {} });
    assert.equal(code, 0);
    assert.match(asked[1], /Install into claude/);
    assert.match(asked[2], /Remove the old kit screen-spec-agent@screen-spec-agent from claude once the new plugins are installed \(it duplicates the superpowers skills\)\? \[y\/N\]/);
    assert.deepEqual(f.execs, [claudeInstall(CORE)]);
    f.cleanup();
  }
  // Interactive: y installs the kit, then removes the old one.
  {
    const f = fakeDeps({ isTTY: true }, { list: oldKitList });
    const code = await main(['--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, prompt: async () => 'y', log() {}, error() {} });
    assert.equal(code, 0);
    assert.deepEqual(f.execs, [claudeInstall(CORE), claudeInstall(DEV), ['claude', 'plugin', 'uninstall', 'screen-spec-agent@screen-spec-agent']]);
    f.cleanup();
  }
  // --yes alone keeps it and says how to remove it.
  {
    const f = fakeDeps({ isTTY: false }, { list: oldKitList });
    const out = [];
    const code = await main(['--yes', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
    assert.equal(code, 0);
    assert.deepEqual(f.execs, [claudeInstall(CORE)]);
    assert.match(out.join('\n'), /--remove-old-kit/);
    f.cleanup();
  }
  // --yes --remove-old-kit removes it in every harness, never superpowers.
  {
    const f = fakeDeps({ isTTY: false }, {
      list: {
        claude: oldKitList.claude,
        codex: JSON.stringify({ installed: [{ name: 'superpowers', pluginId: 'superpowers@openai-curated' }, { name: 'canonspec-agent', pluginId: 'canonspec-agent@canonspec-agent' }] }),
      },
    });
    mkdirSync(dirname(f.ocFile), { recursive: true });
    const oldOc = 'screen-spec-agent@git+https://github.com/x/screen-spec-agent.git';
    writeFileSync(f.ocFile, JSON.stringify({ theme: 't', plugin: [SP_OPENCODE, oldOc] }));
    const code = await main(['--yes', '--remove-old-kit', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
    assert.equal(code, 0);
    const removals = f.execs.filter((c) => /uninstall|remove/.test(c.join(' ')));
    assert.deepEqual(removals, [
      ['claude', 'plugin', 'uninstall', 'screen-spec-agent@screen-spec-agent'],
      ['codex', 'plugin', 'remove', 'canonspec-agent@canonspec-agent'],
    ]);
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')), { theme: 't', plugin: [SP_OPENCODE, OC] });
    f.cleanup();
  }
});

// The single-plugin canonspec-kit, as a re-run of the installer finds it.
const canonspecKitList = {
  claude: JSON.stringify([{ id: 'superpowers@anthropic-plugin-directory' }, { id: 'canonspec-kit@canonspec-kit' }]),
  codex: JSON.stringify({ installed: [{ pluginId: 'superpowers@openai-curated' }, { name: 'canonspec-kit', pluginId: 'canonspec-kit@canonspec-kit' }] }),
};

test('migration offers to remove canonspec-kit in claude, codex and opencode', async () => {
  const withOldOpencode = (f) => {
    mkdirSync(dirname(f.ocFile), { recursive: true });
    writeFileSync(f.ocFile, JSON.stringify({ plugin: [SP_OPENCODE, OLD_OC] }));
  };
  const removals = (f) => f.execs.filter((c) => /uninstall|remove/.test(c.join(' '))).map((c) => c.join(' '));
  // Interactive, yes to everything: the plugins go in first, then canonspec-kit goes, in each harness.
  {
    const f = fakeDeps({ isTTY: true }, { list: canonspecKitList });
    withOldOpencode(f);
    const asked = [];
    const out = [];
    const code = await main(['--repo', repoUrl], f.env, { ...f.deps, prompt: async (q) => { asked.push(q); return /write code/.test(q) ? '' : 'y'; }, log: (m) => out.push(m), error: (m) => out.push(m) });
    assert.equal(code, 0);
    for (const h of ['claude', 'codex', 'opencode']) {
      const i = asked.findIndex((q) => q.startsWith(`Install into ${h} `));
      assert.match(asked[i + 1], new RegExp(`^Remove the old kit canonspec-kit@\\S+ from ${h} once the new plugins are installed \\(canonspec and canonspec-dev replace it\\)\\? \\[y/N\\] $`), asked[i + 1]);
    }
    assert.deepEqual(f.execs, [
      claudeInstall(CORE),
      claudeInstall(DEV),
      ['claude', 'plugin', 'uninstall', 'canonspec-kit@canonspec-kit'],
      ['codex', 'plugin', 'marketplace', 'add', repoUrl],
      ['codex', 'plugin', 'add', `${CORE}@${MK}`],
      ['codex', 'plugin', 'add', `${DEV}@${MK}`],
      ['codex', 'plugin', 'remove', 'canonspec-kit@canonspec-kit'],
    ]);
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')).plugin, [SP_OPENCODE, OC_DEV], 'canonspec-kit gone, canonspec kept');
    assert.match(out.join('\n'), /old kit canonspec-kit@canonspec-kit found/);
    f.cleanup();
  }
  // Removal only after the install answer is yes: declining the harness keeps canonspec-kit without asking.
  {
    const f = fakeDeps({ isTTY: true }, { list: canonspecKitList });
    withOldOpencode(f);
    const asked = [];
    const code = await main(['--repo', repoUrl], f.env, { ...f.deps, prompt: async (q) => { asked.push(q); return /write code/.test(q) ? '' : 'n'; }, log() {}, error() {} });
    assert.equal(code, 0);
    assert.ok(!asked.some((q) => /^Remove/.test(q)), JSON.stringify(asked));
    assert.deepEqual(f.execs, []);
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')).plugin, [SP_OPENCODE, OLD_OC]);
    f.cleanup();
  }
  // --yes: kept without --remove-old-kit, removed with it.
  {
    const f = fakeDeps({ isTTY: false }, { list: canonspecKitList });
    withOldOpencode(f);
    assert.equal(await main(['--yes', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
    assert.deepEqual(removals(f), []);
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')).plugin, [SP_OPENCODE, OLD_OC, OC_DEV]);
    f.cleanup();
  }
  {
    const f = fakeDeps({ isTTY: false }, { list: canonspecKitList });
    withOldOpencode(f);
    assert.equal(await main(['--yes', '--remove-old-kit', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
    assert.deepEqual(removals(f), ['claude plugin uninstall canonspec-kit@canonspec-kit', 'codex plugin remove canonspec-kit@canonspec-kit']);
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')).plugin, [SP_OPENCODE, OC_DEV]);
    f.cleanup();
  }
});

test('opencode: removing the canonspec-kit entry keeps canonspec@git+…', async () => {
  // canonspec is already in from an earlier run; canonspec-kit (same repository) is still listed.
  for (const entry of [OC, OC_DEV]) {
    const f = fakeDeps({ isTTY: false });
    mkdirSync(dirname(f.ocFile), { recursive: true });
    writeFileSync(f.ocFile, JSON.stringify({ plugin: [OLD_OC, entry] }));
    assert.equal(await main(['--yes', '--no-dev', '--remove-old-kit', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
    assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')), { plugin: [OC] }, JSON.stringify(entry));
    f.cleanup();
  }
  // Switching back to dev replaces the entry.
  const f = fakeDeps({ isTTY: false });
  mkdirSync(dirname(f.ocFile), { recursive: true });
  writeFileSync(f.ocFile, JSON.stringify({ plugin: [SP_OPENCODE, OC] }));
  assert.equal(await main(['--yes', '--dev', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
  assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')), { plugin: [SP_OPENCODE, OC_DEV] });
  f.cleanup();
});

test('answering n skips a harness, y installs it; default is No', async () => {
  const f = fakeDeps({ isTTY: true }, { list: spInstalled });
  const asked = [];
  const answers = { claude: 'n', codex: 'y', opencode: '' };
  const prompt = async (q) => {
    asked.push(q);
    if (/write code/.test(q)) return 'n';
    return answers[['claude', 'codex', 'opencode'].find((h) => q.includes(`into ${h} `))];
  };
  const code = await main(['--repo', repoUrl], f.env, { ...f.deps, prompt, log() {}, error() {} });
  assert.equal(code, 0);
  assert.equal(asked.length, 4);
  assert.match(asked[1], /Install into claude \(user\)\? \[y\/N\]/);
  assert.deepEqual(f.execs, [
    ['codex', 'plugin', 'marketplace', 'add', repoUrl],
    ['codex', 'plugin', 'add', `${CORE}@${MK}`],
  ]);
  assert.throws(() => readFileSync(f.ocFile));
  f.cleanup();
});

test('scope project via --yes: claude scoped, codex skipped, opencode.json in cwd, warns without .git', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const out = [];
  const code = await main(['--yes', '--dev', '--scope', 'project', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.equal(code, 0);
  assert.deepEqual(f.execs, [claudeInstall(CORE, '--scope', 'project'), claudeInstall(DEV, '--scope', 'project')]);
  // superpowers was not found in the OpenCode config, so it goes in beside the plugins
  assert.deepEqual(JSON.parse(readFileSync(join(f.cwd, 'opencode.json'), 'utf8')), { plugin: [SP_OPENCODE, OC_DEV] });
  const text = out.join('\n');
  assert.match(text, /Codex has no project scope/);
  assert.match(text, /not a git repository root/);
  assert.equal(existsSync(join(f.env.CODEX_HOME, 'hooks.json')), false);
  f.cleanup();
});

// A user must never end up with neither kit: declining the install keeps the old kit without asking,
// and a failed install keeps it too.
test('old kit: removed only after the new kit installed', async () => {
  {
    const f = fakeDeps({ isTTY: true }, { list: oldKitList });
    const asked = [];
    const prompt = async (q) => { asked.push(q); return /Install|write code/.test(q) ? 'n' : 'y'; };
    const out = [];
    const code = await main(['--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, prompt, log: (m) => out.push(m), error: (m) => out.push(m) });
    assert.equal(code, 0);
    assert.equal(asked.length, 2, 'no old-kit question after the install was declined');
    assert.deepEqual(f.execs, []);
    assert.match(out.join('\n'), /kept the old kit screen-spec-agent@screen-spec-agent/);
    f.cleanup();
  }
  {
    const exec = (cmd, args) => (args.includes('install') && args.includes(CORE) ? 1 : 0);
    const f = fakeDeps({ isTTY: false, exec }, { list: oldKitList });
    const out = [];
    const code = await main(['--yes', '--remove-old-kit', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, exec: (cmd, args) => { f.execs.push([cmd, ...args]); return exec(cmd, args); }, log: (m) => out.push(m), error: (m) => out.push(m) });
    assert.equal(code, 1);
    assert.ok(!f.execs.some((c) => c.includes('uninstall')), JSON.stringify(f.execs));
    assert.match(out.join('\n'), /kept the old kit screen-spec-agent@screen-spec-agent: the new plugins did not install/);
    f.cleanup();
  }
});

// ---- OpenCode 2.0.4+ reads `plugins`, older versions `plugin` -----------------------------------------

test('opencodePluginKey follows the OpenCode version', () => {
  assert.equal(opencodePluginKey('1.18.27'), 'plugin');
  assert.equal(opencodePluginKey('2.0.3'), 'plugin');
  assert.equal(opencodePluginKey('2.0.4'), 'plugins');
  assert.equal(opencodePluginKey('opencode 2.1.0\n'), 'plugins');
  assert.equal(opencodePluginKey('v10.0.0'), 'plugins');
  assert.equal(opencodePluginKey(''), null);
  assert.equal(opencodePluginKey(undefined), null);
});

test('installer writes the key the installed OpenCode reads, detects superpowers under either', async () => {
  for (const [version, key] of [['2.0.4\n', 'plugins'], ['1.18.27\n', 'plugin']]) {
    const f = fakeDeps({ isTTY: false }, { list: { opencode: version } });
    const code = await main(['--yes', '--dev', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
    assert.equal(code, 0);
    const cfg = JSON.parse(readFileSync(f.ocFile, 'utf8'));
    // The V2 `plugins` list rejects the [spec, options] tuple (OpenCode 2.3.2 drops it); it takes { package, options }.
    assert.deepEqual(cfg, { [key]: [SP_OPENCODE, key === 'plugins' ? OC_DEV_V2 : OC_DEV] }, version);
    f.cleanup();
  }
  // superpowers listed under the other key still counts: not installed twice.
  const f = fakeDeps({ isTTY: false }, { list: { opencode: '2.0.4' } });
  mkdirSync(dirname(f.ocFile), { recursive: true });
  writeFileSync(f.ocFile, JSON.stringify({ plugin: [SP_OPENCODE] }));
  assert.equal(await main(['--yes', '--dev', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
  assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')), { plugin: [SP_OPENCODE], plugins: [OC_DEV_V2] });
  f.cleanup();
  // Version unknown: the key the config already uses, else plugin.
  const g = fakeDeps({ isTTY: false });
  mkdirSync(dirname(g.ocFile), { recursive: true });
  writeFileSync(g.ocFile, JSON.stringify({ plugins: [SP_OPENCODE] }));
  assert.equal(await main(['--yes', '--only', 'opencode', '--repo', repoUrl], g.env, { ...g.deps, log() {}, error() {} }), 0);
  assert.deepEqual(JSON.parse(readFileSync(g.ocFile, 'utf8')), { plugins: [SP_OPENCODE, OC] });
  g.cleanup();
});

test('a V2 { package, options } dev entry counts as a dev install, and --no-dev replaces it with the plain spec', async () => {
  const f = fakeDeps({ isTTY: false }, { list: { opencode: '2.3.2' } });
  mkdirSync(dirname(f.ocFile), { recursive: true });
  writeFileSync(f.ocFile, JSON.stringify({ plugins: [SP_OPENCODE, OC_DEV_V2] }));
  const out = [];
  assert.equal(await main(['--yes', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) }), 0);
  assert.match(out.join('\n'), /write code\? yes \(the default/);
  assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')), { plugins: [SP_OPENCODE, OC_DEV_V2] });
  assert.equal(await main(['--yes', '--no-dev', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
  assert.deepEqual(JSON.parse(readFileSync(f.ocFile, 'utf8')), { plugins: [SP_OPENCODE, OC] });
  f.cleanup();
});

test('a core-only run says canonspec-dev is kept where it is installed, with the uninstall command, and removes nothing', async () => {
  const devId = `${DEV}@${MK}`;
  const list = {
    claude: JSON.stringify([{ id: devId }]),
    codex: JSON.stringify({ installed: [{ pluginId: devId, name: DEV }] }),
  };
  const f = fakeDeps({ isTTY: false }, { list });
  const out = [];
  assert.equal(await main(['--yes', '--no-dev', '--only', 'claude,codex', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) }), 0);
  const kept = out.join('\n').split('\n').filter((l) => /was kept and still loads there/.test(l));
  assert.equal(kept.length, 2, kept.join('\n'));
  assert.ok(kept.some((l) => l.includes(`installed in claude`) && l.endsWith(`claude plugin uninstall ${devId}`)));
  assert.ok(kept.some((l) => l.includes(`installed in codex`) && l.endsWith(`codex plugin remove ${devId}`)));
  assert.ok(!f.execs.some((c) => c.includes('uninstall') || c.includes('remove')), JSON.stringify(f.execs));
  f.cleanup();
  const g = fakeDeps({ isTTY: false });
  const out2 = [];
  assert.equal(await main(['--yes', '--no-dev', '--only', 'claude,codex', '--repo', repoUrl], g.env, { ...g.deps, log: (m) => out2.push(m), error: (m) => out2.push(m) }), 0);
  assert.doesNotMatch(out2.join('\n'), /still loads there/);
  g.cleanup();
});

// ---- Codex on Windows runs hooks with cmd.exe /C: % expands even inside double quotes ----------------

test('codexHookCommand on Windows: the user folder as %USERPROFILE%, so $, ` and % in it stay literal', () => {
  const env = { USERPROFILE: 'C:\\Users\\A$b `c %PATH% é' };
  const script = 'C:\\Users\\A$b `c %PATH% é\\.canonspec\\kit\\canonspec\\codex-session-start.mjs';
  const cmd = codexHookCommand(script, 'win32', env);
  assert.equal(cmd, 'node "%USERPROFILE%/.canonspec/kit/canonspec/codex-session-start.mjs"');
  assert.ok(isOurs(cmd));
  // Case-insensitive drive and folder match; a trailing separator on USERPROFILE.
  assert.equal(codexHookCommand('c:\\users\\a$b `c %path% é\\x\\canonspec\\codex-session-start.mjs', 'win32', { USERPROFILE: env.USERPROFILE + '\\' }), 'node "%USERPROFILE%/x/canonspec/codex-session-start.mjs"');
  // Outside the user folder, no %: quoted as before; with a %, refused (cmd cannot escape it in quotes).
  assert.equal(codexHookCommand('D:\\Kits $x\\canonspec\\codex-session-start.mjs', 'win32', env), 'node "D:/Kits $x/canonspec/codex-session-start.mjs"');
  assert.throws(() => codexHookCommand('D:\\50%off\\canonspec\\codex-session-start.mjs', 'win32', env), /%/);
  // POSIX is unchanged.
  assert.equal(codexHookCommand('/home/a$b/x/canonspec/codex-session-start.mjs', 'linux', env), "node '/home/a$b/x/canonspec/codex-session-start.mjs'");
});

test('codex install on Windows writes the %USERPROFILE% form into hooks.json', async () => {
  const f = fakeDeps({ isTTY: false, platform: 'win32' }, { list: spInstalled });
  const env = { ...f.env, USERPROFILE: f.home };
  const code = await main(['--yes', '--dev', '--only', 'codex', '--repo', repoUrl], env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  const hooks = JSON.parse(readFileSync(join(f.env.CODEX_HOME, 'hooks.json'), 'utf8'));
  assert.deepEqual(hooks.hooks.SessionStart.map((g) => g.hooks[0].command), [
    'node "%USERPROFILE%/.canonspec/kit/canonspec/codex-session-start.mjs"',
    'node "%USERPROFILE%/.canonspec/kit/canonspec-dev/codex-session-start.mjs"',
  ]);
  f.cleanup();
});

test('the installer\'s plugin and marketplace names match the kit layout', () => {
  assert.deepEqual(Object.keys(PLUGINS), [CORE, DEV]);
  assert.equal(MARKETPLACE, MK);
  assert.equal(config.name, MARKETPLACE, 'the installer reads the marketplace name from kit.config.json');
});

// Finding 12: a kept old kit shows its skills twice beside the new plugins.
test('a kept old kit gets one line: its skills show twice until it is removed, with the removal command', async () => {
  const f = fakeDeps({ isTTY: false }, { list: oldKitList });
  const out = [];
  const code = await main(['--yes', '--no-dev', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.equal(code, 0);
  const lines = out.filter((l) => /show twice/.test(l));
  assert.equal(lines.length, 1, out.join('\n'));
  assert.match(lines[0], /screen-spec-agent@screen-spec-agent/);
  assert.match(lines[0], /claude plugin uninstall screen-spec-agent@screen-spec-agent/);
  f.cleanup();
});

test('no twice-shown line when the old kit is removed', async () => {
  const f = fakeDeps({ isTTY: false }, { list: oldKitList });
  const out = [];
  await main(['--yes', '--no-dev', '--remove-old-kit', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.doesNotMatch(out.join('\n'), /show twice/);
  f.cleanup();
});

// Finding 13: a quiet refresh runs with stdio ignored, so a credential prompt would hang with nothing on screen.
test('realExec: a quiet call that exceeds its timeout stops and is not a success', () => {
  const started = Date.now();
  const status = realExec(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { quiet: true, timeoutMs: 200 });
  assert.notEqual(status, 0);
  assert.ok(Date.now() - started < 5000, 'killed at the timeout');
});

test('a refresh that times out (null status) is a best-effort failure: install goes on, neutral message', async () => {
  const calls = [];
  const exec = (cmd, args, o) => {
    calls.push([cmd, ...args].join(' '));
    return o?.quiet ? null : 0;
  };
  const f = fakeDeps({ isTTY: false, exec });
  const out = [];
  const code = await main(['--yes', '--no-dev', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.equal(code, 0);
  assert.ok(calls.includes(`claude plugin install canonspec --marketplace ${repoUrl}`));
  const text = out.join('\n');
  assert.match(text, /could not refresh the marketplace \(fine for a new or local one\); continuing/);
  assert.doesNotMatch(text, /nothing to refresh/);
  f.cleanup();
});
