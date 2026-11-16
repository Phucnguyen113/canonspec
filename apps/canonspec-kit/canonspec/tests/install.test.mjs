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
} from '../bin/install.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'canonspec-kit-install-'));
const config = JSON.parse(
  readFileSync(new URL('../kit.config.json', import.meta.url), 'utf8'),
);
const installBin = fileURLToPath(new URL('../bin/install.mjs', import.meta.url));
const repoUrl = 'https://example.com/x';
const name = 'canonspec-kit';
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

test('planInstall emits the recorded commands with name and repoUrl substituted', () => {
  const plan = planInstall(all3, {
    repoUrl,
    name,
    configHome: '/h/.config',
    codexHome: '/h/.codex',
    kitDir: '/h/.canonspec/kit/canonspec-kit',
    superpowers: haveSp,
  });
  assert.deepEqual(plan, [
    {
      harness: 'claude',
      kind: 'kit',
      command: ['claude', 'plugin', 'install', name, '--marketplace', repoUrl],
    },
    { harness: 'codex', kind: 'kit', command: ['codex', 'plugin', 'marketplace', 'add', repoUrl] },
    { harness: 'codex', kind: 'kit', command: ['codex', 'plugin', 'add', `${name}@${name}`] },
    {
      harness: 'codex',
      kind: 'codexHook',
      hookEdit: { file: '/h/.codex/hooks.json', dir: '/h/.canonspec/kit/canonspec-kit' },
    },
    {
      harness: 'opencode',
      kind: 'kit',
      command: null,
      configEdit: {
        file: '/h/.config/opencode/opencode.json',
        key: 'plugin',
        value: `${name}@git+${repoUrl}.git`,
      },
    },
  ]);
});

test('planInstall skips harnesses that were not found and never doubles .git', () => {
  assert.deepEqual(planInstall({ claude: false, codex: false, opencode: false }, { repoUrl, name }), []);
  const [oc] = planInstall(
    { claude: false, codex: false, opencode: true },
    { repoUrl: `${repoUrl}.git`, name, configHome: '/c', superpowers: haveSp },
  );
  assert.equal(oc.configEdit.value, `${name}@git+${repoUrl}.git`);
});

test('superpowersInstallCommand gives the recorded command per harness', () => {
  assert.deepEqual(superpowersInstallCommand('claude'), ['claude', 'plugin', 'install', 'superpowers@anthropic-plugin-directory']);
  assert.deepEqual(superpowersInstallCommand('codex'), ['codex', 'plugin', 'add', 'superpowers@openai-curated']);
  assert.deepEqual(superpowersInstallCommand('opencode'), { configEdit: { key: 'plugin', value: SP_OPENCODE } });
});

test('planInstall adds a superpowers step only where it is missing', () => {
  const opts = { repoUrl, name, configHome: '/h/.config', codexHome: '/h/.codex', kitDir: '/k' };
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
    for (const scope of ['user', 'project']) {
      const plan = planInstall(all3, { repoUrl, name, configHome: '/c', codexHome: '/x', kitDir: '/k', scope, cwd: '/p', superpowers });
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
    name,
    configHome: '/c',
    codexHome: '/x',
    kitDir: '/k',
    superpowers: { claude: UNKNOWN, codex: UNKNOWN, opencode: UNKNOWN },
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
    JSON.stringify({ plugin: [SP_OPENCODE, 'canonspec-agent@git+https://github.com/x/canonspec-agent.git'] }),
  );
  const run = (cmd) => {
    if (cmd === 'claude')
      return JSON.stringify([{ id: 'screen-spec-agent@screen-spec-agent' }, { id: 'superpowers@m' }, { id: 'canonspec-kit@canonspec-kit' }]);
    if (cmd === 'codex') return JSON.stringify({ installed: [{ name: 'canonspec-agent', pluginId: 'canonspec-agent@canonspec-agent' }] });
    throw new Error('unexpected');
  };
  assert.deepEqual(detectOldKit(all3, { run, opencodeConfigFile: ocFile }), [
    'claude:screen-spec-agent@screen-spec-agent',
    'codex:canonspec-agent@canonspec-agent',
    'opencode:canonspec-agent@git+https://github.com/x/canonspec-agent.git',
  ]);
  assert.deepEqual(detectOldKit(all3, { run: () => '[]', opencodeConfigFile: join(dir, 'none.json') }), []);
  rmSync(dir, { recursive: true, force: true });
});

test('mergeOpencodePlugin adds non-destructively, is idempotent, skips non-JSON', () => {
  const dir = tmp();
  const f = join(dir, 'opencode.json');
  const value = `${name}@git+${repoUrl}.git`;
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

// ---- Codex hook ----
const SCRIPT = '/h/.canonspec/kit/canonspec-kit/codex-session-start.mjs';
const foreign = { matcher: 'startup', hooks: [{ type: 'command', command: 'python3 ~/.codex/hooks/mine.py' }] };

test('codex hook command quotes the script path (home with a space)', () => {
  const posix = codexHookCommand('/Users/a b/.canonspec/kit/canonspec-kit/codex-session-start.mjs', 'darwin');
  assert.equal(posix, "node '/Users/a b/.canonspec/kit/canonspec-kit/codex-session-start.mjs'");
  assert.equal(codexHookCommand("/home/o'neil/x/canonspec-kit/codex-session-start.mjs", 'linux'), "node '/home/o'\\''neil/x/canonspec-kit/codex-session-start.mjs'");
  const win = codexHookCommand('C:\\Users\\A B\\.canonspec\\kit\\canonspec-kit\\codex-session-start.mjs', 'win32');
  assert.equal(win, 'node "C:/Users/A B/.canonspec/kit/canonspec-kit/codex-session-start.mjs"');
  for (const c of [posix, win]) assert.ok(c.includes(CODEX_HOOK_MARKER), c);
  assert.equal(CODEX_HOOK_MARKER, 'canonspec-kit/codex-session-start.mjs');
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
  assert.equal(mergeCodexHook(f, entry), 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { hooks: { SessionStart: [entry] } });
  assert.equal(mergeCodexHook(f, entry), 'exists');
  // foreign hooks (other events and other SessionStart groups) survive
  const pre = { hooks: { SessionStart: [foreign], Stop: [foreign] }, other: 1 };
  writeFileSync(f, JSON.stringify(pre));
  assert.equal(mergeCodexHook(f, entry), 'added');
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { hooks: { SessionStart: [foreign, entry], Stop: [foreign] }, other: 1 });
  assert.equal(mergeCodexHook(f, entry), 'exists');
  // a stale entry of ours is replaced, not duplicated
  const newer = codexHookEntry(SCRIPT, { partCount: 2, platform: 'linux' });
  assert.equal(mergeCodexHook(f, newer), 'added');
  const after = JSON.parse(readFileSync(f, 'utf8')).hooks.SessionStart;
  assert.deepEqual(after, [foreign, newer]);
  // not plain JSON / wrong shapes => untouched
  for (const bad of ['{ // c\n}', '[]', '{"hooks":[]}', '{"hooks":{"SessionStart":{}}}']) {
    writeFileSync(f, bad);
    assert.equal(mergeCodexHook(f, entry), 'skipped', bad);
    assert.equal(readFileSync(f, 'utf8'), bad);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('removeCodexHook removes only ours', () => {
  const dir = tmp();
  const f = join(dir, 'hooks.json');
  assert.equal(removeCodexHook(f), 'absent');
  const ours = codexHookEntry(SCRIPT, { partCount: 1, platform: 'linux' });
  const winOurs = codexHookEntry('C:\\Users\\a\\.canonspec\\kit\\canonspec-kit\\codex-session-start.mjs', { partCount: 1, platform: 'win32' });
  // a group that mixes a foreign handler with ours keeps the foreign one
  const mixed = { matcher: 'startup', hooks: [...foreign.hooks, ...ours.hooks] };
  writeFileSync(f, JSON.stringify({ hooks: { SessionStart: [foreign, ours, mixed, winOurs], Stop: [foreign] } }));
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
  const out = execFileSync(process.execPath, [installBin, '--dry-run', '--repo', repoUrl], {
    env: { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(home, '.config') },
    encoding: 'utf8',
  });
  assert.match(out, new RegExp(`claude plugin install ${name} --marketplace ${repoUrl}`));
  assert.match(out, new RegExp(`${name}@git\\+${repoUrl}\\.git`));
  // claude's listing failed (the fake exits 1): superpowers may be there, so nothing is planned for it
  assert.doesNotMatch(out, /superpowers@anthropic-plugin-directory/);
  assert.match(out, /could not check for superpowers in claude; install it yourself if missing/);
  // OpenCode has no config yet, so superpowers is known to be missing and the plan adds it
  assert.ok(out.includes(SP_OPENCODE));
  assert.doesNotMatch(out, /codex/);
  // one read-only list call per harness, shared by the superpowers and old-kit checks, and the
  // read-only `opencode --version` that picks OpenCode's plugin key
  const calls = readFileSync(join(bin, 'calls.log'), 'utf8').trim().split('\n');
  assert.deepEqual(calls, ['plugin list --json', '--version']);
  assert.equal((out.match(/^  (claude|opencode):$/gm) ?? []).length, 2);
  assert.doesNotMatch(out, /REPLACES|replaces upstream/i);
  assert.match(out, /never uninstalls, disables or changes superpowers/);
  assert.match(out, /Next: in a project repo, ask your agent to run the canonspec-setup skill\./);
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

test('parseArgs validates --only, --scope, --repo and sets defaults', () => {
  assert.deepEqual(parseArgs([], 'D'), { dryRun: false, repo: 'D', only: null, scope: 'user', yes: false, removeOldKit: false });
  const o = parseArgs(['--yes', '--only', 'claude,opencode', '--scope', 'project', '--dry-run', '--remove-old-kit'], 'D');
  assert.deepEqual(o.only, ['claude', 'opencode']);
  assert.equal(o.scope, 'project');
  assert.equal(o.yes, true);
  assert.equal(o.removeOldKit, true);
  assert.throws(() => parseArgs(['--only', 'claude,vim'], 'D'), /unknown harness.*vim/);
  assert.throws(() => parseArgs(['--only'], 'D'), /--only/);
  assert.throws(() => parseArgs(['--scope', 'local'], 'D'), /--scope/);
  assert.throws(() => parseArgs(['--scope'], 'D'), /--scope/);
  assert.throws(() => parseArgs(['--repo', '--yes'], 'D'), /--repo/);
  assert.throws(() => parseArgs(['--repo'], 'D'), /--repo/);
});

test('planInstall scope project: claude scoped, codex skipped, opencode in cwd', () => {
  const plan = planInstall(all3, { repoUrl, name, configHome: '/h/.config', scope: 'project', cwd: '/proj', superpowers: haveSp });
  assert.deepEqual(plan[0], {
    harness: 'claude',
    kind: 'kit',
    command: ['claude', 'plugin', 'install', name, '--marketplace', repoUrl, '--scope', 'project'],
    cwd: '/proj',
  });
  const codex = plan.filter((s) => s.harness === 'codex');
  assert.equal(codex.length, 1);
  assert.equal(codex[0].command, null);
  assert.match(codex[0].skipped, /Codex has no project scope; skipped \(use --scope user to install globally\)/);
  const oc = plan.find((s) => s.harness === 'opencode');
  assert.equal(oc.configEdit.file, '/proj/opencode.json');
});

test('planInstall --only limits harnesses', () => {
  const plan = planInstall(all3, { repoUrl, name, only: ['codex'] });
  assert.deepEqual([...new Set(plan.map((s) => s.harness))], ['codex']);
});

// A built-dist hooks/ dir: the Codex hook script and two addendum parts.
function fakeDistHooks() {
  const dir = tmp();
  writeFileSync(join(dir, 'codex-session-start.mjs'), '// hook\n');
  writeFileSync(join(dir, 'addendum-1.md'), 'part one\n');
  writeFileSync(join(dir, 'addendum-2.md'), 'part two\n');
  writeFileSync(join(dir, 'session-start'), '#!/bin/sh\n');
  return dir;
}

function fakeDeps(extra = {}, { list = {} } = {}) {
  const execs = [];
  const bin = tmp();
  for (const n of ['claude', 'codex', 'opencode']) {
    writeFileSync(join(bin, n), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, n), 0o755);
  }
  const home = join(tmp(), 'my home');
  mkdirSync(home);
  const cwd = tmp();
  const hooksDir = fakeDistHooks();
  return {
    execs,
    home,
    env: { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), CODEX_HOME: join(home, '.codex') },
    cwd,
    deps: {
      cwd,
      hooksDir,
      platform: 'linux',
      // Empty listings by default; null makes that harness's listing fail.
      listRun: (cmd) => {
        const out = { claude: '[]', codex: '{"installed":[]}', ...list }[cmd];
        if (out === null || out === undefined) throw new Error('list failed');
        return out;
      },
      exec: (cmd, args) => { execs.push([cmd, ...args]); return 0; },
      ...extra,
    },
    cleanup: () => [bin, home, cwd, hooksDir].forEach((d) => rmSync(d, { recursive: true, force: true })),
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
  assert.match(text, /installs beside superpowers/);
  assert.match(text, /claude plugin install/);
  assert.equal(existsSync(join(f.env.CODEX_HOME, 'hooks.json')), false);
  f.cleanup();
});

test('--yes with --only installs only those harnesses', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const code = await main(['--yes', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(f.execs, [['claude', 'plugin', 'install', name, '--marketplace', repoUrl]]);
  f.cleanup();
});

test('missing superpowers is installed before the kit', async () => {
  const f = fakeDeps({ isTTY: false });
  const code = await main(['--yes', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(f.execs, [
    ['claude', 'plugin', 'install', 'superpowers@anthropic-plugin-directory'],
    ['claude', 'plugin', 'install', name, '--marketplace', repoUrl],
  ]);
  f.cleanup();
});

test('a failed superpowers install tries the fallback commands', async () => {
  const execs = [];
  const exec = (cmd, args) => {
    execs.push([cmd, ...args].join(' '));
    return args.includes('superpowers@openai-curated') ? 1 : 0;
  };
  const f = fakeDeps({ isTTY: false, exec });
  const code = await main(['--yes', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(execs, [
    'codex plugin add superpowers@openai-curated',
    'codex plugin marketplace add obra/superpowers',
    'codex plugin add superpowers@superpowers-dev',
    `codex plugin marketplace add ${repoUrl}`,
    `codex plugin add ${name}@${name}`,
  ]);
  f.cleanup();
});

test('codex install copies the hook and addendum parts to the kit dir and writes hooks.json', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const kitDir = join(f.home, '.canonspec', 'kit', 'canonspec-kit');
  // a stale part from an older install must not survive
  mkdirSync(kitDir, { recursive: true });
  writeFileSync(join(kitDir, 'addendum-3.md'), 'stale');
  const code = await main(['--yes', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  assert.deepEqual(readdirSync(kitDir).sort(), ['addendum-1.md', 'addendum-2.md', 'codex-session-start.mjs']);
  assert.equal(readFileSync(join(kitDir, 'addendum-2.md'), 'utf8'), 'part two\n');
  const hooks = JSON.parse(readFileSync(join(f.env.CODEX_HOME, 'hooks.json'), 'utf8'));
  assert.deepEqual(hooks, {
    hooks: { SessionStart: [codexHookEntry(join(kitDir, 'codex-session-start.mjs'), { partCount: 2, platform: 'linux' })] },
  });
  assert.match(hooks.hooks.SessionStart[0].hooks[0].command, /'.*my home.*'/);
  f.cleanup();
});

test('codex hook from a source checkout (no rendered parts) fails without writing hooks.json', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const empty = tmp();
  const err = [];
  const code = await main(['--yes', '--only', 'codex', '--repo', repoUrl], f.env, { ...f.deps, hooksDir: empty, log() {}, error: (m) => err.push(m) });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /addendum/);
  assert.equal(existsSync(join(f.env.CODEX_HOME, 'hooks.json')), false);
  rmSync(empty, { recursive: true, force: true });
  f.cleanup();
});

test('a failed listing never installs a second superpowers', async () => {
  // claude list fails, codex list prints something else; OpenCode's config is JSONC that lists superpowers.
  const f = fakeDeps({ isTTY: false }, { list: { claude: null, codex: 'Error: not logged in' } });
  const ocFile = join(f.env.XDG_CONFIG_HOME, 'opencode', 'opencode.json');
  mkdirSync(dirname(ocFile), { recursive: true });
  const jsonc = `{\n  // mine\n  "plugin": ["${SP_OPENCODE}"]\n}\n`;
  writeFileSync(ocFile, jsonc);
  const out = [];
  const code = await main(['--yes', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.equal(code, 0);
  assert.ok(!f.execs.some((c) => c.join(' ').includes('superpowers')), JSON.stringify(f.execs));
  assert.deepEqual(f.execs, [
    ['claude', 'plugin', 'install', name, '--marketplace', repoUrl],
    ['codex', 'plugin', 'marketplace', 'add', repoUrl],
    ['codex', 'plugin', 'add', `${name}@${name}`],
  ]);
  const text = out.join('\n');
  for (const h of ['claude', 'codex', 'opencode']) {
    assert.match(text, new RegExp(`could not check for superpowers in ${h}; install it yourself if missing`));
  }
  assert.equal(readFileSync(ocFile, 'utf8'), jsonc, 'the JSONC config is left alone');
  f.cleanup();
});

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
      return /Remove/.test(q) ? 'n' : 'y';
    };
    const code = await main(['--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, prompt, log() {}, error() {} });
    assert.equal(code, 0);
    assert.match(asked[0], /Install into claude/);
    assert.match(asked[1], /Remove the old kit screen-spec-agent@screen-spec-agent from claude once canonspec-kit is installed\?.*\[y\/N\]/);
    assert.deepEqual(f.execs, [['claude', 'plugin', 'install', name, '--marketplace', repoUrl]]);
    f.cleanup();
  }
  // Interactive: y installs the kit, then removes the old one.
  {
    const f = fakeDeps({ isTTY: true }, { list: oldKitList });
    const code = await main(['--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, prompt: async () => 'y', log() {}, error() {} });
    assert.equal(code, 0);
    assert.deepEqual(f.execs, [
      ['claude', 'plugin', 'install', name, '--marketplace', repoUrl],
      ['claude', 'plugin', 'uninstall', 'screen-spec-agent@screen-spec-agent'],
    ]);
    f.cleanup();
  }
  // --yes alone keeps it and says how to remove it.
  {
    const f = fakeDeps({ isTTY: false }, { list: oldKitList });
    const out = [];
    const code = await main(['--yes', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
    assert.equal(code, 0);
    assert.deepEqual(f.execs, [['claude', 'plugin', 'install', name, '--marketplace', repoUrl]]);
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
    const ocFile = join(f.env.XDG_CONFIG_HOME, 'opencode', 'opencode.json');
    mkdirSync(join(f.env.XDG_CONFIG_HOME, 'opencode'), { recursive: true });
    const oldOc = 'screen-spec-agent@git+https://github.com/x/screen-spec-agent.git';
    writeFileSync(ocFile, JSON.stringify({ theme: 't', plugin: [SP_OPENCODE, oldOc] }));
    const code = await main(['--yes', '--remove-old-kit', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
    assert.equal(code, 0);
    const removals = f.execs.filter((c) => /uninstall|remove/.test(c.join(' ')));
    assert.deepEqual(removals, [
      ['claude', 'plugin', 'uninstall', 'screen-spec-agent@screen-spec-agent'],
      ['codex', 'plugin', 'remove', 'canonspec-agent@canonspec-agent'],
    ]);
    assert.deepEqual(JSON.parse(readFileSync(ocFile, 'utf8')), { theme: 't', plugin: [SP_OPENCODE, `${name}@git+${repoUrl}.git`] });
    f.cleanup();
  }
});

test('answering n skips a harness, y installs it; default is No', async () => {
  const f = fakeDeps({ isTTY: true }, { list: spInstalled });
  const asked = [];
  const answers = { claude: 'n', codex: 'y', opencode: '' };
  const prompt = async (q) => {
    asked.push(q);
    return answers[['claude', 'codex', 'opencode'].find((h) => q.includes(`into ${h} `))];
  };
  const code = await main(['--repo', repoUrl], f.env, { ...f.deps, prompt, log() {}, error() {} });
  assert.equal(code, 0);
  assert.equal(asked.length, 3);
  assert.match(asked[0], /Install into claude \(user\)\? \[y\/N\]/);
  assert.deepEqual(f.execs, [
    ['codex', 'plugin', 'marketplace', 'add', repoUrl],
    ['codex', 'plugin', 'add', `${name}@${name}`],
  ]);
  assert.throws(() => readFileSync(join(f.env.XDG_CONFIG_HOME, 'opencode/opencode.json')));
  f.cleanup();
});

test('scope project via --yes: claude scoped, codex skipped, opencode.json in cwd, warns without .git', async () => {
  const f = fakeDeps({ isTTY: false }, { list: spInstalled });
  const out = [];
  const code = await main(['--yes', '--scope', 'project', '--repo', repoUrl], f.env, { ...f.deps, log: (m) => out.push(m), error: (m) => out.push(m) });
  assert.equal(code, 0);
  assert.deepEqual(f.execs, [['claude', 'plugin', 'install', name, '--marketplace', repoUrl, '--scope', 'project']]);
  // superpowers was not found in the OpenCode config, so it goes in beside the kit
  assert.deepEqual(JSON.parse(readFileSync(join(f.cwd, 'opencode.json'), 'utf8')), {
    plugin: [SP_OPENCODE, `${name}@git+${repoUrl}.git`],
  });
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
    const prompt = async (q) => { asked.push(q); return /Install/.test(q) ? 'n' : 'y'; };
    const out = [];
    const code = await main(['--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, prompt, log: (m) => out.push(m), error: (m) => out.push(m) });
    assert.equal(code, 0);
    assert.equal(asked.length, 1, 'no old-kit question after the install was declined');
    assert.deepEqual(f.execs, []);
    assert.match(out.join('\n'), /kept the old kit screen-spec-agent@screen-spec-agent/);
    f.cleanup();
  }
  {
    const exec = (cmd, args) => (args.includes('install') && args.includes(name) ? 1 : 0);
    const f = fakeDeps({ isTTY: false, exec }, { list: oldKitList });
    const out = [];
    const code = await main(['--yes', '--remove-old-kit', '--only', 'claude', '--repo', repoUrl], f.env, { ...f.deps, exec: (cmd, args) => { f.execs.push([cmd, ...args]); return exec(cmd, args); }, log: (m) => out.push(m), error: (m) => out.push(m) });
    assert.equal(code, 1);
    assert.ok(!f.execs.some((c) => c.includes('uninstall')), JSON.stringify(f.execs));
    assert.match(out.join('\n'), /kept the old kit screen-spec-agent@screen-spec-agent: canonspec-kit did not install/);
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
    const code = await main(['--yes', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} });
    assert.equal(code, 0);
    const cfg = JSON.parse(readFileSync(join(f.env.XDG_CONFIG_HOME, 'opencode', 'opencode.json'), 'utf8'));
    assert.deepEqual(cfg, { [key]: [SP_OPENCODE, `${name}@git+${repoUrl}.git`] }, version);
    f.cleanup();
  }
  // superpowers listed under the other key still counts: not installed twice.
  const f = fakeDeps({ isTTY: false }, { list: { opencode: '2.0.4' } });
  const file = join(f.env.XDG_CONFIG_HOME, 'opencode', 'opencode.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ plugin: [SP_OPENCODE] }));
  assert.equal(await main(['--yes', '--only', 'opencode', '--repo', repoUrl], f.env, { ...f.deps, log() {}, error() {} }), 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { plugin: [SP_OPENCODE], plugins: [`${name}@git+${repoUrl}.git`] });
  f.cleanup();
  // Version unknown: the key the config already uses, else plugin.
  const g = fakeDeps({ isTTY: false });
  const gf = join(g.env.XDG_CONFIG_HOME, 'opencode', 'opencode.json');
  mkdirSync(dirname(gf), { recursive: true });
  writeFileSync(gf, JSON.stringify({ plugins: [SP_OPENCODE] }));
  assert.equal(await main(['--yes', '--only', 'opencode', '--repo', repoUrl], g.env, { ...g.deps, log() {}, error() {} }), 0);
  assert.deepEqual(JSON.parse(readFileSync(gf, 'utf8')), { plugins: [SP_OPENCODE, `${name}@git+${repoUrl}.git`] });
  g.cleanup();
});

// ---- Codex on Windows runs hooks with cmd.exe /C: % expands even inside double quotes ----------------

test('codexHookCommand on Windows: the user folder as %USERPROFILE%, so $, ` and % in it stay literal', () => {
  const env = { USERPROFILE: 'C:\\Users\\A$b `c %PATH% é' };
  const script = 'C:\\Users\\A$b `c %PATH% é\\.canonspec\\kit\\canonspec-kit\\codex-session-start.mjs';
  const cmd = codexHookCommand(script, 'win32', env);
  assert.equal(cmd, 'node "%USERPROFILE%/.canonspec/kit/canonspec-kit/codex-session-start.mjs"');
  assert.ok(cmd.includes(CODEX_HOOK_MARKER));
  // Case-insensitive drive and folder match; a trailing separator on USERPROFILE.
  assert.equal(codexHookCommand('c:\\users\\a$b `c %path% é\\x\\canonspec-kit\\codex-session-start.mjs', 'win32', { USERPROFILE: env.USERPROFILE + '\\' }), 'node "%USERPROFILE%/x/canonspec-kit/codex-session-start.mjs"');
  // Outside the user folder, no %: quoted as before; with a %, refused (cmd cannot escape it in quotes).
  assert.equal(codexHookCommand('D:\\Kits $x\\canonspec-kit\\codex-session-start.mjs', 'win32', env), 'node "D:/Kits $x/canonspec-kit/codex-session-start.mjs"');
  assert.throws(() => codexHookCommand('D:\\50%off\\canonspec-kit\\codex-session-start.mjs', 'win32', env), /%/);
  // POSIX is unchanged.
  assert.equal(codexHookCommand('/home/a$b/x/canonspec-kit/codex-session-start.mjs', 'linux', env), "node '/home/a$b/x/canonspec-kit/codex-session-start.mjs'");
});

test('codex install on Windows writes the %USERPROFILE% form into hooks.json', async () => {
  const f = fakeDeps({ isTTY: false, platform: 'win32' }, { list: spInstalled });
  const env = { ...f.env, USERPROFILE: f.home };
  const code = await main(['--yes', '--only', 'codex', '--repo', repoUrl], env, { ...f.deps, log() {}, error() {} });
  assert.equal(code, 0);
  const hooks = JSON.parse(readFileSync(join(f.env.CODEX_HOME, 'hooks.json'), 'utf8'));
  assert.equal(hooks.hooks.SessionStart[0].hooks[0].command, 'node "%USERPROFILE%/.canonspec/kit/canonspec-kit/codex-session-start.mjs"');
  f.cleanup();
});
