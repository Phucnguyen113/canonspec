import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  detectHarnesses,
  planInstall,
  detectUpstreamSuperpowers,
  mergeOpencodePlugin,
  upstreamUninstallHint,
} from '../bin/install.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'agent-kit-install-'));
const config = JSON.parse(
  readFileSync(new URL('../kit.config.json', import.meta.url), 'utf8'),
);
const installBin = fileURLToPath(new URL('../bin/install.mjs', import.meta.url));
const repoUrl = 'https://example.com/x';
const name = 'screen-spec-agent';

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
  const plan = planInstall(
    { claude: true, codex: true, opencode: true },
    { repoUrl, name, configHome: '/h/.config' },
  );
  assert.deepEqual(plan, [
    {
      harness: 'claude',
      command: ['claude', 'plugin', 'install', name, '--marketplace', repoUrl],
    },
    { harness: 'codex', command: ['codex', 'plugin', 'marketplace', 'add', repoUrl] },
    { harness: 'codex', command: ['codex', 'plugin', 'add', `${name}@${name}`] },
    {
      harness: 'opencode',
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
    { repoUrl: `${repoUrl}.git`, name, configHome: '/c' },
  );
  assert.equal(oc.configEdit.value, `${name}@git+${repoUrl}.git`);
});

test('detectUpstreamSuperpowers uses injected runner/config path, never real CLIs', () => {
  const dir = tmp();
  const ocFile = join(dir, 'opencode.json');
  writeFileSync(
    ocFile,
    JSON.stringify({ plugin: ['superpowers@git+https://github.com/obra/superpowers.git'] }),
  );
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'claude')
      return JSON.stringify([{ id: 'other@m' }, { id: 'superpowers@superpowers-dev' }]);
    if (cmd === 'codex')
      return JSON.stringify({ installed: [{ name: 'superpowers', pluginId: 'superpowers@x' }] });
    throw new Error('unexpected');
  };
  const all = { claude: true, codex: true, opencode: true };
  assert.deepEqual(detectUpstreamSuperpowers(all, { run, opencodeConfigFile: ocFile }), [
    'claude',
    'codex',
    'opencode',
  ]);
  assert.deepEqual(calls, [
    ['claude', 'plugin', 'list', '--json'],
    ['codex', 'plugin', 'list', '--json'],
  ]);
  // not installed / runner failure / harness absent => not reported
  const none = detectUpstreamSuperpowers(all, {
    run: (cmd) => {
      if (cmd === 'claude') return '[]';
      throw new Error('boom');
    },
    opencodeConfigFile: join(dir, 'missing.json'),
  });
  assert.deepEqual(none, []);
  assert.deepEqual(
    detectUpstreamSuperpowers({ claude: false, codex: false, opencode: false }, { run, opencodeConfigFile: ocFile }),
    [],
  );
  rmSync(dir, { recursive: true, force: true });
});

test('upstreamUninstallHint gives a command per harness', () => {
  assert.match(upstreamUninstallHint('claude'), /claude plugin uninstall superpowers/);
  assert.match(upstreamUninstallHint('codex'), /codex plugin remove superpowers/);
  assert.match(upstreamUninstallHint('opencode'), /remove/);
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
  assert.doesNotMatch(out, /codex/);
  const calls = readFileSync(join(bin, 'calls.log'), 'utf8').trim().split('\n');
  assert.deepEqual(calls, ['plugin list --json']);
  assert.equal((out.match(/^== /gm) ?? []).length, 2);
  assert.match(out, /Next: in a project repo, ask your agent to run the screen-spec-setup skill\./);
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
