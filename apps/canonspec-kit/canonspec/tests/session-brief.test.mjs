// The canonspec plugin's SessionStart brief (hooks/session-brief.mjs): `canonspec brief --quiet` from
// the local runtime, silent on every failure; and its use by the Codex hook and installer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRIEF_HEADING, BRIEF_MAX_CHARS, briefContext, cliScript, findCanonspecRoot } from '../../hooks/session-brief.mjs';
import { installCodexHook } from '../bin/install.mjs';

const hooksDir = fileURLToPath(new URL('../../hooks/', import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), `cs-brief-${p}-`));

// A repository with .canonspec.json (and .git), and a CANONSPEC_HOME whose runtime CLI is `body`.
function setup(body = "process.stdout.write('2 questions waiting for the client\\nNG: CART-01 AC-1\\n');") {
  const repo = tmp('repo');
  mkdirSync(join(repo, '.git'));
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, '.canonspec.json'), '{"version":1,"mode":"local","projects":["p"]}\n');
  const home = tmp('home');
  const bin = join(home, 'runtime', 'node_modules', 'canonspec', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'canonspec.mjs'), `if (process.argv[2] !== 'brief' || process.argv[3] !== '--quiet') process.exit(1);\n${body}\n`);
  return { repo, home, env: { ...process.env, CANONSPEC_HOME: home } };
}

test('findCanonspecRoot walks up to the first .git and no further', () => {
  const { repo } = setup();
  assert.equal(findCanonspecRoot(join(repo, 'src')), repo);
  const other = tmp('other');
  mkdirSync(join(other, '.git'));
  assert.equal(findCanonspecRoot(other), null);
});

test('cliScript is the runtime script under CANONSPEC_HOME, or null', () => {
  const { home, env } = setup();
  assert.equal(cliScript(env), join(home, 'runtime', 'node_modules', 'canonspec', 'bin', 'canonspec.mjs'));
  assert.equal(cliScript({ CANONSPEC_HOME: tmp('empty') }), null);
});

test('briefContext runs `canonspec brief --quiet` in the repository root and prefixes the heading', () => {
  const { repo, env } = setup("process.stdout.write(process.cwd() + '\\n');");
  const text = briefContext(join(repo, 'src'), { env });
  assert.ok(text.startsWith(`${BRIEF_HEADING}\n`), text);
  assert.equal(realpathSync(text.split('\n')[1]), realpathSync(repo));
});

test('briefContext is empty: no repository, no CLI, a failing CLI, empty output, a timeout, a throw', () => {
  const { repo, env } = setup();
  const other = tmp('other');
  mkdirSync(join(other, '.git'));
  assert.equal(briefContext(other, { env }), '');
  assert.equal(briefContext(repo, { env: { ...env, CANONSPEC_HOME: tmp('empty') } }), '');
  assert.equal(briefContext(repo, { env: setup('process.exit(2);').env }), '');
  assert.equal(briefContext(repo, { env: setup('').env }), '');
  assert.equal(briefContext(repo, { env, run: () => ({ error: new Error('ETIMEDOUT'), status: null, stdout: '' }) }), '');
  assert.equal(briefContext(repo, { env, run: () => { throw new Error('boom'); } }), '');
  assert.equal(briefContext(undefined, { env }), '');
});

test('briefContext caps a runaway output', () => {
  const { repo, env } = setup(`process.stdout.write('x'.repeat(${BRIEF_MAX_CHARS * 3}));`);
  const text = briefContext(repo, { env });
  assert.ok(text.length < BRIEF_MAX_CHARS + 200, String(text.length));
  assert.match(text, /run `canonspec brief` for the rest/);
});

test('as a hook: prints SessionStart JSON with the brief, or nothing at all', () => {
  const { repo, env } = setup();
  const script = join(hooksDir, 'session-brief.mjs');
  const run = (input, extraEnv = {}) => spawnSync(process.execPath, [script], { input, encoding: 'utf8', env: { ...env, CLAUDE_PROJECT_DIR: '', ...extraEnv } });
  const r = run(JSON.stringify({ cwd: repo }));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /NG: CART-01 AC-1/);
  for (const input of ['', 'not json', JSON.stringify({ cwd: tmp('nothing') })]) {
    const silent = run(input);
    assert.equal(silent.status, 0, input);
    assert.equal(silent.stdout, '', input);
  }
  assert.match(run('', { CLAUDE_PROJECT_DIR: repo }).stdout, /2 questions waiting/);
});

test('the Codex hook appends the brief when session-brief.mjs sits next to it', () => {
  const { repo, env } = setup();
  const dir = tmp('codex');
  copyFileSync(join(hooksDir, 'codex-session-start.mjs'), join(dir, 'codex-session-start.mjs'));
  writeFileSync(join(dir, 'addendum-1.md'), 'ROUTING\n');
  const run = () => JSON.parse(spawnSync(process.execPath, [join(dir, 'codex-session-start.mjs')], { input: JSON.stringify({ cwd: repo }), encoding: 'utf8', env }).stdout).hookSpecificOutput.additionalContext;
  assert.equal(run(), 'ROUTING');
  copyFileSync(join(hooksDir, 'session-brief.mjs'), join(dir, 'session-brief.mjs'));
  assert.equal(run(), `ROUTING\n\n${BRIEF_HEADING}\n2 questions waiting for the client\nNG: CART-01 AC-1`);
});

test('installCodexHook copies session-brief.mjs when the plugin ships it, and counts it in the limit', () => {
  const root = tmp('install');
  const hooks = join(root, 'dist-hooks');
  mkdirSync(hooks);
  for (const f of ['codex-session-start.mjs', 'session-brief.mjs']) copyFileSync(join(hooksDir, f), join(hooks, f));
  writeFileSync(join(hooks, 'addendum-1.md'), 'ROUTING\n');
  const file = join(root, 'hooks.json');
  const dir = join(root, 'kit', 'canonspec');
  installCodexHook({ file, dir, plugin: 'canonspec' }, hooks, 'linux', { HOME: root });
  assert.ok(existsSync(join(dir, 'session-brief.mjs')));
  const entry = JSON.parse(readFileSync(file, 'utf8')).hooks.SessionStart[0].hooks[0];
  assert.equal(entry.additionalContextLimit, 10000);
  // A plugin without it (canonspec-dev) gets none, and a stale copy goes.
  const devHooks = join(root, 'dev-hooks');
  mkdirSync(devHooks);
  copyFileSync(join(hooksDir, 'codex-session-start.mjs'), join(devHooks, 'codex-session-start.mjs'));
  writeFileSync(join(devHooks, 'addendum-1.md'), 'DEV\n');
  const devDir = join(root, 'kit', 'canonspec-dev');
  mkdirSync(devDir, { recursive: true });
  writeFileSync(join(devDir, 'session-brief.mjs'), '// stale');
  installCodexHook({ file, dir: devDir, plugin: 'canonspec-dev' }, devHooks, 'linux', { HOME: root });
  assert.ok(!existsSync(join(devDir, 'session-brief.mjs')));
});
