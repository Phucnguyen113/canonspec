import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, runUi, runUpgrade, UsageError } from '../lib/commands.mjs';
import { homePaths } from '../lib/paths.mjs';
import { serverStatus } from '../lib/server-control.mjs';
import { ensurePrivateDirs, writeState } from '../lib/state.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'screen-spec.mjs');
const built = existsSync(join(here, '..', 'dist', 'build.json'));
const skipBuilt = built ? false : 'apps/cli/dist/build.json is missing; run "pnpm --filter screen-spec build"';

const home = mkdtempSync(join(tmpdir(), 'ss-cmd-'));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, SCREEN_SPEC_HOME: home, SCREEN_SPEC_SKIP_BROWSER: '1' };
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 170_000 });
const json = (result) => {
  assert.equal(result.status, 0, `exit ${result.status}: ${result.stderr}`);
  return JSON.parse(result.stdout);
};

after(() => {
  run('stop');
  rmSync(home, { recursive: true, force: true });
});

test('unknown command prints usage and exits 1', () => {
  const r = run('frobnicate');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: screen-spec/);
});

// The guard in bin/ runs before anything else loads; a preload stands in for another Node.
const asNode = (version) =>
  spawnSync(
    process.execPath,
    ['--import', `data:text/javascript,Object.defineProperty(process.versions,'node',{value:'${version}'})`, bin, 'version'],
    { env, encoding: 'utf8' },
  );

test('refuses Node older than 22.12 with the supported-platforms message', () => {
  for (const version of ['22.11.0', '21.7.3', '20.18.0']) {
    const r = asNode(version);
    assert.equal(r.status, 1, version);
    assert.equal(r.stderr, 'screen-spec supports macOS and Linux with Node 22.12 or newer.\n', version);
  }
});

test('runs on Node 22.12 and newer', () => {
  for (const version of ['22.12.0', '23.0.0', '24.1.0']) {
    const r = asNode(version);
    assert.equal(r.status, 0, `${version}: ${r.stderr}`);
  }
});

test('version prints the package version', () => {
  const r = run('version');
  assert.equal(r.status, 0);
  assert.match(r.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test('status --json reports not running before any start', () => {
  assert.equal(json(run('status', '--json')).running, false);
});

test('init --json prints url and version and is idempotent', { skip: skipBuilt }, () => {
  const first = json(run('init', '--json'));
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.match(first.version, /^\d+\.\d+\.\d+/);
  const second = json(run('init', '--json'));
  assert.deepEqual(second, first);
});

test('project create then project list returns it', { skip: skipBuilt }, () => {
  const created = json(run('project', 'create', 'Cmd Test', '--json'));
  assert.equal(created.name, 'Cmd Test');
  assert.ok(created.id);
  const listed = json(run('project', 'list', '--json'));
  assert.ok(listed.projects.some((p) => p.id === created.id && p.name === 'Cmd Test'));
});

test('ui prints the address that signs this browser in', { skip: skipBuilt }, async () => {
  const r = run('ui');
  assert.equal(r.status, 0, r.stderr);
  const { port, uiToken } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
  assert.ok(uiToken);
  assert.equal(r.stdout.trim(), `http://127.0.0.1:${port}/api/local-session?token=${uiToken}`);
  const res = await fetch(r.stdout.trim(), { redirect: 'manual' });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('set-cookie') ?? '', /^next-auth\.session-token=/);
});

test('status --json reports running after init and not running after stop', { skip: skipBuilt }, () => {
  const up = json(run('status', '--json'));
  assert.equal(up.running, true);
  assert.ok(up.port);
  run('stop');
  assert.equal(json(run('status', '--json')).running, false);
});

// ---- upgrade (in-process, npm stubbed) -----------------------------------------------------------

// A fake server (the bridge tests' fake launcher) on its own data home.
async function fakeServer(version) {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-upg-')));
  const child = spawn(process.execPath, [join(here, 'fixtures', 'fake-launcher.mjs')], {
    env: { PATH: process.env.PATH, SCREEN_SPEC_HOME: paths.home, FAKE_VERSION: version, FAKE_BOOT_MS: '0' },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));
  for (let i = 0; i < 200 && !(await serverStatus(paths)).running; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await serverStatus(paths)).version, version);
  return { paths, child, exited };
}

// This checkout stands in for the machine-wide install: lib/ lies under apps/.
const asInstalled = (paths) => ({ ...paths, runtime: realpathSync(join(here, '..', '..')) });

test('upgrade installs the latest version into the runtime and stops the running server', async () => {
  const server = await fakeServer('0.9.0');
  const paths = asInstalled(server.paths);
  const calls = [];
  const printed = [];
  try {
    await runUpgrade({
      paths,
      version: '0.9.0',
      install: (args) => (calls.push(args), { status: 0 }),
      print: (line) => printed.push(line),
    });
    assert.deepEqual(calls, [['install', '--prefix', paths.runtime, 'screen-spec@latest']]);
    assert.equal(await server.exited, 0);
    assert.equal((await serverStatus(paths)).running, false);
    assert.match(printed.join('\n'), /Upgraded from 0\.9\.0/);
  } finally {
    server.child.kill('SIGTERM');
  }
});

test('a failed upgrade leaves the server running', async () => {
  const server = await fakeServer('0.9.0');
  const paths = asInstalled(server.paths);
  try {
    await assert.rejects(
      runUpgrade({ paths, version: '0.9.0', install: () => ({ status: 1 }), print: () => {} }),
      /npm install failed \(1\); the server was left running/,
    );
    assert.equal((await serverStatus(paths)).running, true);
  } finally {
    server.child.kill('SIGTERM');
    await server.exited;
  }
});

test('upgrade outside the machine-wide install only prints the command', async () => {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-upg-')));
  const printed = [];
  await runUpgrade({
    paths,
    version: '0.9.0',
    install: () => assert.fail('must not run npm'),
    print: (line) => printed.push(line),
  });
  assert.match(printed.join('\n'), new RegExp(`npm install --prefix ${paths.runtime} screen-spec@latest`));
});

// ---- ui (in-process, server and browser stubbed) -------------------------------------------------

const UI_TOKEN = 'ui-token-commands-test-0123456789abcdefABCDEF';

function uiHome() {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-ui-')));
  ensurePrivateDirs(paths);
  writeState(paths, { uiToken: UI_TOKEN });
  return paths;
}

async function ui(paths, open) {
  const printed = [];
  const spawned = [];
  await runUi({
    paths,
    version: '0.9.0',
    open,
    ensure: async () => ({ port: 4567 }),
    spawner: (command, args) => {
      spawned.push([command, ...args]);
      return { on() { return this; }, unref() {} };
    },
    print: (line) => printed.push(line),
  });
  return { printed: printed.join('\n'), spawned };
}

const tokenUrl = `http://127.0.0.1:4567/api/local-session?token=${UI_TOKEN}`;

test('ui prints the token link and opens nothing', async () => {
  const { printed, spawned } = await ui(uiHome(), false);
  assert.equal(printed, tokenUrl);
  assert.deepEqual(spawned, []);
});

// Another OS user can read any process's argv (ps, /proc/<pid>/cmdline) for as long as the browser
// runs, and the agent's transcript gets stdout: the token goes through a private file instead.
test('ui --open opens a private redirect file; no argv and no stdout carry the token', async () => {
  const paths = uiHome();
  const file = join(paths.home, 'open-ui.html');
  const { printed, spawned } = await ui(paths, true);
  assert.deepEqual(spawned, [[process.platform === 'darwin' ? 'open' : 'xdg-open', file]]);
  assert.ok(!spawned.flat().join(' ').includes(UI_TOKEN));
  assert.ok(!printed.includes(UI_TOKEN), printed);
  assert.match(printed, /http:\/\/127\.0\.0\.1:4567\//);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const html = readFileSync(file, 'utf8');
  assert.ok(html.includes(`<meta http-equiv="refresh" content="0;url=${tokenUrl}">`), html);
  assert.ok(html.includes(`location.replace(${JSON.stringify(tokenUrl)})`), html);
  assert.ok(html.includes(`<a href="${tokenUrl}">`), html);
});

test('ui --open replaces a world-readable redirect file instead of rewriting it in place', async () => {
  const paths = uiHome();
  const file = join(paths.home, 'open-ui.html');
  writeFileSync(file, 'old');
  chmodSync(file, 0o644);
  const before = statSync(file).ino;
  await ui(paths, true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.notEqual(statSync(file).ino, before);
  assert.ok(readFileSync(file, 'utf8').includes(tokenUrl));
});

// ---- argument parsing ----------------------------------------------------------------------------

test('parseArgs takes a value flag as "--name value" or "--name=value"', () => {
  assert.deepEqual(parseArgs(['--out', 'dir']), { flags: { out: 'dir' }, args: [] });
  assert.deepEqual(parseArgs(['--out=dir']), { flags: { out: 'dir' }, args: [] });
  assert.deepEqual(parseArgs(['--out=a=b']), { flags: { out: 'a=b' }, args: [] });
  assert.deepEqual(parseArgs(['restore', '--database-url', 'postgres://x', 'f']), {
    flags: { 'database-url': 'postgres://x' },
    args: ['restore', 'f'],
  });
});

test('parseArgs keeps boolean flags and positional arguments', () => {
  assert.deepEqual(parseArgs(['file.tar.gz', '--force', '--json']), { flags: { force: true, json: true }, args: ['file.tar.gz'] });
});

test('parseArgs refuses a value flag without a value', () => {
  for (const argv of [['--out'], ['--out', '--force'], ['--out=']]) {
    assert.throws(() => parseArgs(argv), (err) => err instanceof UsageError && /--out needs a value/.test(err.message), argv.join(' '));
  }
});

test('backup and restore are in the usage text; restore without a file is a usage error', () => {
  const r = run('restore');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /backup \[--out <dir>\]/);
  assert.match(r.stderr, /restore <file> \[--force\]/);
  const missing = run('backup', '--out');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^screen-spec: --out needs a value\n/);
});
