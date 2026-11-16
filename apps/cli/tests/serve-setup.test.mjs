import { test as nodeTest, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { homePaths } from '../lib/paths.mjs';
import { runtimeScript } from '../lib/self-install.mjs';
import { createPrompt } from '../lib/prompt.mjs';
import { CADDY_VERSION } from '../lib/caddy.mjs';
import { ensureSecrets } from '../lib/launcher.mjs';
import { checkServeFlags, isLoopbackHealthy, runServeSetup, waitForHealth } from '../lib/serve-setup.mjs';
import { writeTeamConfig } from '../lib/team-config.mjs';

// POSIX only: file modes, symlinks, or Linux-only tooling (Caddy, systemd). Windows has shortcuts-win.test.mjs.
const POSIX_ONLY = process.platform === 'win32' ? 'POSIX only' : false;
const test = (name, opts, fn) =>
  typeof opts === 'function' ? nodeTest(name, { skip: POSIX_ONLY }, opts) : nodeTest(name, { ...opts, skip: opts.skip || POSIX_ONLY }, fn);

const SECRET = 'gh-secret-0123456789abcdef';
const VERSION = '9.8.7';
const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

// A Caddy binary already in place, so ensureCaddy never downloads.
function withCaddy(paths) {
  const dir = join(paths.bin, `caddy-${CADDY_VERSION}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'caddy'), '#!/bin/sh\n', { mode: 0o755 });
}

/** A fake `run`: records every call; `ss` prints `ssOut`; anything in `fail` exits 1. */
function fakeRun({ ssOut = '', ssMissing = false, systemctlMissing = false, childCode = 0, active = false } = {}) {
  const calls = [];
  const run = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args: [...args], opts });
    if (cmd === 'systemctl' && args[0] === '--version') {
      return systemctlMissing
        ? { status: null, error: Object.assign(new Error('spawn systemctl ENOENT'), { code: 'ENOENT' }) }
        : { status: 0, stdout: 'systemd 255\n', stderr: '' };
    }
    if (cmd === 'systemctl' && args[0] === 'is-active') return { status: active ? 0 : 3, stdout: '', stderr: '' };
    if (cmd === 'ss') {
      if (ssMissing) return { status: null, error: Object.assign(new Error('spawn ss ENOENT'), { code: 'ENOENT' }) };
      return { status: 0, stdout: ssOut, stderr: '' };
    }
    if (cmd === 'npm') return { status: 0 };
    if (cmd === process.execPath) return { status: childCode };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { calls, run };
}

/** A prompt that answers from a script, else with the default. */
function fakePrompt({ isTTY = true, answers = {}, secret = '' } = {}) {
  const asked = [];
  return {
    asked,
    isTTY,
    async ask(question, { defaultValue } = {}) {
      asked.push(question);
      const key = Object.keys(answers).find((k) => question.includes(k));
      return key ? answers[key] : (defaultValue ?? '');
    },
    async askSecret(question) {
      asked.push(question);
      return secret;
    },
  };
}

function setup({ flags = {}, run, prompt, home, ...rest } = {}) {
  const paths = homePaths(home ?? tempDir('ss-serve-'));
  const out = [];
  const health = [];
  const runner = run ?? fakeRun();
  const options = {
    paths,
    flags,
    version: VERSION,
    argv: ['serve', ...Object.entries(flags).flatMap(([k, v]) => (v === true ? [`--${k}`] : [`--${k}`, v]))],
    prompt: prompt ?? fakePrompt(),
    run: runner.run,
    fetchImpl: async () => {
      throw new Error('no network in tests');
    },
    platform: 'linux',
    uid: 1000,
    userName: 'alice',
    nodePath: '/usr/bin/node',
    fromRuntime: true,
    lookup: async () => [{ address: '203.0.113.5', family: 4 }],
    waitHealthy: async (args) => {
      health.push(args);
      return true;
    },
    stopLocalServer: async () => false,
    loopbackHealthy: async () => false,
    readUnit: () => null,
    linkCommands: () => ({ dir: null, linked: [], skipped: [], hint: null }),
    print: (line = '') => out.push(...String(line).split('\n')),
    ...rest,
  };
  return { paths, out, health, calls: runner.calls, options };
}

const assertNothingWritten = (s) => {
  for (const f of [s.paths.teamFile, s.paths.stateFile, s.paths.runtime, s.paths.bin]) assert.equal(existsSync(f), false, f);
};
const sudoCalls = (calls) => calls.filter((c) => c.cmd === 'sudo');
const secretFile = () => {
  const f = join(tempDir('ss-secret-'), 'secret.txt');
  writeFileSync(f, `${SECRET}\n`, { mode: 0o600 });
  return f;
};
const fullFlags = (extra = {}) => ({
  domain: 'Spec.Example.com',
  admin: 'alice,bob',
  'github-client-id': 'Iv1.client',
  'github-client-secret-file': secretFile(),
  ...extra,
});

test('refuses, before writing anything, when canonspec-team.service is a unit serve did not install', async () => {
  const s = setup({
    flags: fullFlags(),
    readUnit: () => '[Service]\nExecStart=/usr/bin/pnpm --dir /srv/canonspec start\n',
  });
  await assert.rejects(runServeSetup(s.options), (err) => {
    assert.match(err.message, /^\/etc\/systemd\/system\/canonspec-team\.service already exists and does not run "canonspec __serve"/);
    return true;
  });
  assertNothingWritten(s);
  assert.equal(sudoCalls(s.calls).length, 0);
});

test('a rerun replaces the canonspec-team unit an earlier serve installed', async () => {
  const s = setup({
    flags: fullFlags(),
    readUnit: () => '[Service]\nExecStart=/usr/bin/node /x/runtime/node_modules/canonspec/bin/canonspec.mjs __serve\n',
  });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 0);
  assert.deepEqual(sudoCalls(s.calls).map((c) => c.args.at(-1)), [
    '/etc/systemd/system/canonspec-team.service', 'daemon-reload', 'canonspec-team', 'canonspec-team',
  ]);
});

test('refuses on darwin', async () => {
  const s = setup({ flags: fullFlags(), platform: 'darwin' });
  await assert.rejects(runServeSetup(s.options), { message: 'canonspec serve runs on a Linux server with systemd.' });
  assertNothingWritten(s);
  assert.equal(s.calls.length, 0);
});

test('refuses without systemd', async () => {
  const s = setup({ flags: fullFlags(), run: fakeRun({ systemctlMissing: true }) });
  await assert.rejects(runServeSetup(s.options), { message: 'canonspec serve runs on a Linux server with systemd.' });
  assertNothingWritten(s);
});

test('refuses as root', async () => {
  const s = setup({ flags: fullFlags(), uid: 0 });
  await assert.rejects(runServeSetup(s.options), {
    message: 'Run this as the normal user that will own the server, not root; it asks for sudo when it needs it.',
  });
  assertNothingWritten(s);
  assert.equal(sudoCalls(s.calls).length, 0);
});

test('refuses a data home systemd cannot hold, before asking anything', async () => {
  const home = join(tempDir('ss-serve-'), 'my home');
  const s = setup({ flags: fullFlags(), home });
  await assert.rejects(runServeSetup(s.options), /CANONSPEC_HOME/);
  assert.equal(existsSync(home), false);
  assert.equal(s.options.prompt.asked.length, 0);
});

test('self-installs when not under runtime', async () => {
  const runner = fakeRun({ childCode: 7 });
  const s = setup({ flags: fullFlags(), run: runner, fromRuntime: undefined });
  delete s.options.fromRuntime; // the default: this copy is not under the temp home's runtime/
  const code = await runServeSetup(s.options);
  assert.equal(code, 7);
  const npm = s.calls.find((c) => c.cmd === 'npm');
  assert.deepEqual(npm.args, ['install', '--prefix', s.paths.runtime, `canonspec@${VERSION}`]);
  assert.equal(npm.opts.stdio, 'inherit');
  const child = s.calls.at(-1);
  assert.equal(child.cmd, process.execPath);
  assert.deepEqual(child.args, [runtimeScript(s.paths), ...s.options.argv]);
  assert.equal(child.opts.stdio, 'inherit');
  assert.equal(child.opts.env.CANONSPEC_HOME, s.paths.home);
  assert.equal(existsSync(s.paths.teamFile), false);
  assert.equal(sudoCalls(s.calls).length, 0);
});

test('self-install stops when npm fails', async () => {
  const runner = fakeRun();
  const base = runner.run;
  runner.run = (cmd, args, opts) => (cmd === 'npm' ? (runner.calls.push({ cmd, args, opts }), { status: 1 }) : base(cmd, args, opts));
  const s = setup({ flags: fullFlags(), run: runner });
  delete s.options.fromRuntime;
  await assert.rejects(runServeSetup(s.options), /npm install --prefix .* failed/);
  assert.equal(runner.calls.some((c) => c.cmd === process.execPath), false);
});

test('ports in use', async () => {
  const s = setup({ flags: fullFlags(), run: fakeRun({ ssOut: 'LISTEN 0 511 0.0.0.0:80 0.0.0.0:*\n' }) });
  await assert.rejects(runServeSetup(s.options), {
    message:
      'Ports 80/443 are in use (another web server, e.g. nginx). Stop it, or run again with --behind-proxy to keep it in front of Canonspec.',
  });
  const ss = s.calls.find((c) => c.cmd === 'ss');
  assert.deepEqual(ss.args, ['-Hltn', '( sport = :80 or sport = :443 )']);
  assert.equal(existsSync(s.paths.teamFile), false);
  assert.equal(s.calls.some((c) => c.cmd === 'sudo' && c.args[0] === 'install'), false);
});

test('a CPU Caddy is not downloaded for is refused before anything is written', async () => {
  const s = setup({ flags: fullFlags(), arch: 'ia32' });
  await assert.rejects(runServeSetup(s.options), {
    message: 'Caddy is downloaded for x64 and arm64 only; on this ia32 machine run again with --behind-proxy and put your own nginx in front.',
  });
  assertNothingWritten(s);
  const ok = setup({ flags: fullFlags({ 'behind-proxy': true }), arch: 'ia32' });
  assert.equal(await runServeSetup(ok.options), 0);
});

test('ss missing: the port check is skipped with a note', async () => {
  const s = setup({ flags: fullFlags(), run: fakeRun({ ssMissing: true }) });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 0);
  assert.ok(s.out.some((l) => /ports 80\/443 were not checked/.test(l)), s.out.join('\n'));
});

test('a rerun on a running Caddy server does not take its own ports for another web server', async () => {
  const s = setup({ flags: fullFlags(), run: fakeRun({ ssOut: 'LISTEN 0 4096 *:443 *:*\n', active: true }) });
  withCaddy(s.paths);
  writeTeamConfig(s.paths, {
    version: 1, domain: 'spec.example.com', proxy: 'caddy', port: 3911, adminLogins: ['alice'],
    githubClientId: 'Iv1.client', githubClientSecret: 'old',
  });
  assert.equal(await runServeSetup(s.options), 0);
});

test('secret never in argv', async () => {
  const flags = fullFlags();
  const s = setup({ flags });
  withCaddy(s.paths);
  const code = await runServeSetup(s.options);
  assert.equal(code, 0);

  for (const c of s.calls) {
    for (const a of [c.cmd, ...c.args]) assert.ok(!String(a).includes(SECRET), `argv of ${c.cmd} holds the secret`);
  }
  for (const line of s.out) assert.ok(!line.includes(SECRET), `printed: ${line}`);

  const team = JSON.parse(readFileSync(s.paths.teamFile, 'utf8'));
  assert.equal(statSync(s.paths.teamFile).mode & 0o777, 0o600);
  assert.deepEqual(team, {
    version: 1,
    domain: 'spec.example.com',
    proxy: 'caddy',
    port: 3911,
    adminLogins: ['alice', 'bob'],
    githubClientId: 'Iv1.client',
    githubClientSecret: SECRET,
  });
  const state = JSON.parse(readFileSync(s.paths.stateFile, 'utf8'));
  assert.ok(state.nextauthSecret && state.figmaKey && state.key);

  // The unit, through sudo, in order.
  const sudo = sudoCalls(s.calls);
  assert.deepEqual(
    sudo.map((c) => c.args.slice(0, 2).join(' ')),
    ['install -m', 'systemctl daemon-reload', 'systemctl enable', 'systemctl restart'],
  );

  assert.equal(s.health.length, 1);
  assert.equal(s.health[0].team.domain, 'spec.example.com');
  assert.equal(s.health[0].version, VERSION);

  const text = s.out.join('\n');
  assert.ok(text.includes('spec.example.com resolves to 203.0.113.5'));
  assert.ok(text.includes('Create a GitHub OAuth App at https://github.com/settings/applications/new with:'));
  assert.ok(text.includes('  Homepage URL:                https://spec.example.com'));
  assert.ok(text.includes('  Authorization callback URL:  https://spec.example.com/api/auth/callback/github'));
  assert.ok(text.includes('https://spec.example.com'));
  assert.match(text, /sign in with GitHub as alice/);
  assert.match(text, /API key/);
  assert.match(text, /canonspec-setup/);
  assert.ok(text.includes('Back up regularly: canonspec backup --out ~/canonspec-backups'));
  assert.match(text, /^\s*0 3 \* \* \* .*backup --out/m);
  assert.ok(text.includes(flags['github-client-secret-file']), 'suggests deleting the secret file');
  assert.doesNotMatch(text, /server_name/);
});

test('the unit runs the runtime install as this user with this home', async () => {
  const s = setup({ flags: fullFlags() });
  withCaddy(s.paths);
  let unit;
  const base = s.options.run;
  s.options.run = (cmd, args, opts) => {
    if (cmd === 'sudo' && args[0] === 'install') unit = readFileSync(args[3], 'utf8');
    return base(cmd, args, opts);
  };
  await runServeSetup(s.options);
  assert.match(unit, /^User=alice$/m);
  assert.match(unit, new RegExp(`^Environment=CANONSPEC_HOME=${s.paths.home}$`, 'm'));
  assert.match(
    unit,
    new RegExp(`^ExecStart=/usr/bin/node ${join(s.paths.runtime, 'node_modules', 'canonspec', 'bin', 'canonspec.mjs')} __serve$`, 'm'),
  );
});

test('puts canonspec and cspec on PATH once the service is installed, and says so', async () => {
  const s = setup({ flags: fullFlags() });
  withCaddy(s.paths);
  const linkArgs = [];
  s.options.linkCommands = (args) => {
    linkArgs.push(args);
    s.calls.push({ cmd: 'linkCommands' });
    return { dir: '/home/alice/.local/bin', linked: ['canonspec', 'cspec'], skipped: [], hint: null };
  };
  assert.equal(await runServeSetup(s.options), 0);
  assert.equal(linkArgs.length, 1);
  assert.equal(linkArgs[0].paths, s.paths);
  const order = s.calls.map((c) => (c.cmd === 'sudo' ? `sudo ${c.args.slice(0, 2).join(' ')}` : c.cmd));
  const linkedAt = order.indexOf('linkCommands');
  const lastSudo = order.findLastIndex((c) => c.startsWith('sudo '));
  assert.ok(lastSudo !== -1 && linkedAt > lastSudo, `the service is installed first: ${order.join(', ')}`);
  assert.ok(s.out.some((l) => /"cspec" \(short for canonspec\)/.test(l)), s.out.join('\n'));
});

test('serve: a link that cannot be made never stops the setup', async () => {
  const s = setup({ flags: fullFlags() });
  withCaddy(s.paths);
  s.options.linkCommands = () => {
    throw new Error('EACCES');
  };
  assert.equal(await runServeSetup(s.options), 0);
});

test('prompts for what no flag gives, and asks the secret hidden', async () => {
  const prompt = fakePrompt({
    answers: { Domain: 'spec.example.com', 'client ID': 'Iv1.typed', 'admin': 'carol' },
    secret: SECRET,
  });
  const s = setup({ prompt });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 0);
  const team = JSON.parse(readFileSync(s.paths.teamFile, 'utf8'));
  assert.equal(team.domain, 'spec.example.com');
  assert.equal(team.githubClientId, 'Iv1.typed');
  assert.equal(team.githubClientSecret, SECRET);
  assert.deepEqual(team.adminLogins, ['carol']);
  for (const line of s.out) assert.ok(!line.includes(SECRET));
});

test('no TTY and no secret file', async () => {
  const flags = fullFlags();
  delete flags['github-client-secret-file'];
  const s = setup({ flags, prompt: fakePrompt({ isTTY: false }) });
  await assert.rejects(runServeSetup(s.options), {
    message: 'Pass --github-client-secret-file <path>: the client secret is never accepted on the command line.',
  });
  assert.equal(existsSync(s.paths.teamFile), false);
});

test('no TTY and no domain says which flag to pass', async () => {
  const s = setup({ flags: {}, prompt: fakePrompt({ isTTY: false }) });
  await assert.rejects(runServeSetup(s.options), { message: /^Pass --domain/ });
});

test('a bad domain or admin login stops with one sentence', async () => {
  for (const [flags, message] of [
    [{ domain: 'spec.example.com:8443' }, /has a port/],
    [{ admin: 'not a login' }, /"not a login" is not a GitHub login/],
    [{ port: '80' }, /^--port must be/],
    [{ 'database-url': 'mysql://x/y' }, /^--database-url must be a postgres/],
  ]) {
    const s = setup({ flags: fullFlags(flags) });
    await assert.rejects(runServeSetup(s.options), { message });
    assert.equal(existsSync(s.paths.teamFile), false);
  }
});

test('an empty secret file is refused', async () => {
  const f = join(tempDir('ss-secret-'), 'empty');
  writeFileSync(f, '\n');
  const s = setup({ flags: fullFlags({ 'github-client-secret-file': f }) });
  await assert.rejects(runServeSetup(s.options), /is empty/);
});

test('DNS that does not resolve yet is a note, not a stop', async () => {
  const s = setup({
    flags: fullFlags(),
    lookup: async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    },
  });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 0);
  assert.ok(
    s.out.includes('spec.example.com does not resolve yet; HTTPS starts working once its DNS points at this server.'),
    s.out.join('\n'),
  );
});

test('rerun keeps existing values', async () => {
  const s = setup({ flags: { domain: 'spec.example.com' } });
  withCaddy(s.paths);
  writeTeamConfig(s.paths, {
    version: 1,
    domain: 'spec.example.com',
    proxy: 'caddy',
    port: 4000,
    adminLogins: ['alice', 'bob'],
    githubClientId: 'Iv1.kept',
    githubClientSecret: 'kept-secret',
    rendererImage: 'example.org/renderer:1',
  });
  ensureSecrets(s.paths);
  const teamBefore = readFileSync(s.paths.teamFile);
  const stateBefore = readFileSync(s.paths.stateFile);

  assert.equal(await runServeSetup(s.options), 0);
  assert.deepEqual(readFileSync(s.paths.teamFile), teamBefore);
  assert.deepEqual(readFileSync(s.paths.stateFile), stateBefore);
  // The prompts showed the existing values as defaults; the secret was kept on an empty answer.
  assert.ok(s.options.prompt.asked.some((q) => /secret/i.test(q)));
});

test('rerun without a TTY keeps existing values too', async () => {
  const s = setup({ flags: {}, prompt: fakePrompt({ isTTY: false }) });
  withCaddy(s.paths);
  const team = writeTeamConfig(s.paths, {
    version: 1, domain: 'spec.example.com', proxy: 'caddy', port: 3911, adminLogins: ['alice'],
    githubClientId: 'Iv1.kept', githubClientSecret: 'kept-secret',
  });
  assert.equal(await runServeSetup(s.options), 0);
  assert.deepEqual(JSON.parse(readFileSync(s.paths.teamFile, 'utf8')), team);
});

test('behind-proxy prints the nginx snippet and skips the port check and Caddy', async () => {
  const fetched = [];
  const s = setup({
    flags: fullFlags({ 'behind-proxy': true }),
    run: fakeRun({ ssOut: 'LISTEN 0 511 0.0.0.0:80 0.0.0.0:*\n' }),
    fetchImpl: async (url) => {
      fetched.push(url);
      throw new Error('no network in tests');
    },
  });
  assert.equal(await runServeSetup(s.options), 0);
  assert.equal(s.calls.some((c) => c.cmd === 'ss'), false);
  assert.equal(fetched.length, 0);
  assert.equal(existsSync(s.paths.bin), false, 'Caddy is not installed');
  assert.equal(JSON.parse(readFileSync(s.paths.teamFile, 'utf8')).proxy, 'external');
  const text = s.out.join('\n');
  assert.match(text, /server_name spec\.example\.com;/);
  assert.ok(text.includes('proxy_pass http://127.0.0.1:3911;'));
});

test('--database-url is checked before anything is written; the error never shows the URL', async () => {
  const url = 'postgres://app:hunter2@db.internal:5432/spec';
  const s = setup({
    flags: fullFlags({ 'database-url': url }),
    checkDatabase: async (u) => {
      throw new Error(`connect ECONNREFUSED for ${u} (password hunter2)`);
    },
  });
  await assert.rejects(runServeSetup(s.options), (err) => {
    assert.match(err.message, /^Cannot connect to the --database-url database: /);
    assert.ok(!err.message.includes(url));
    assert.ok(!err.message.includes('hunter2'));
    return true;
  });
  assert.equal(existsSync(s.paths.teamFile), false);
});

test('--database-url that connects is saved', async () => {
  const url = 'postgres://app:pw@db.internal:5432/spec';
  const checked = [];
  const s = setup({ flags: fullFlags({ 'database-url': url }), checkDatabase: async (u) => checked.push(u) });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 0);
  assert.deepEqual(checked, [url]);
  assert.equal(JSON.parse(readFileSync(s.paths.teamFile, 'utf8')).databaseUrl, url);
  for (const line of s.out) assert.ok(!line.includes('pw@'), line);
});

test('health timeout', async () => {
  const s = setup({ flags: fullFlags(), waitHealthy: async () => false });
  withCaddy(s.paths);
  const code = await runServeSetup(s.options);
  assert.equal(code, 1);
  assert.ok(s.out.some((l) => l.includes('canonspec logs')), s.out.join('\n'));
  assert.ok(s.out.some((l) => l.includes('journalctl -u canonspec-team -n 50')));
  assert.ok(existsSync(s.paths.teamFile), 'the setup stays');
  assert.equal(s.out.some((l) => /DNS points at this server/.test(l)), false);
});

test('health timeout with DNS not resolving says HTTPS starts once DNS points here', async () => {
  const s = setup({ flags: fullFlags(), waitHealthy: async () => false, lookup: async () => [] });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 1);
  const hints = s.out.slice(s.out.findIndex((l) => /did not answer/.test(l)));
  assert.ok(hints.some((l) => /HTTPS starts .*once .*DNS points at this server/.test(l)), s.out.join('\n'));
});

test('a local server running in this home is stopped before the service starts', async () => {
  const order = [];
  const s = setup({ flags: fullFlags(), stopLocalServer: async () => order.push('stop') });
  withCaddy(s.paths);
  const base = s.options.run;
  s.options.run = (cmd, args, opts) => {
    if (cmd === 'sudo') order.push(args.slice(0, 2).join(' '));
    return base(cmd, args, opts);
  };
  await runServeSetup(s.options);
  assert.equal(order[0], 'stop');
});

test('checkServeFlags refuses the secret as a flag without echoing it, and unknown flags', () => {
  const sentence = 'Pass --github-client-secret-file <path>: the client secret is never accepted on the command line.';
  assert.throws(() => checkServeFlags({ 'github-client-secret=abc123': true }, []), (err) => {
    assert.equal(err.message, sentence);
    return true;
  });
  assert.throws(() => checkServeFlags({ 'github-client-secret': true }, ['abc123']), { message: sentence });
  assert.throws(() => checkServeFlags({ frob: true }, []), /--frob/);
  assert.throws(() => checkServeFlags({ 'frob=xyz': true }, []), (err) => !err.message.includes('xyz'));
  assert.throws(() => checkServeFlags({ domain: 'a.example.com' }, ['extra']));
  checkServeFlags(fullFlags({ 'behind-proxy': true, caddy: true, port: '3911', 'database-url': 'postgres://x/y', 'database-url-file': '/x' }), []);
});

test('waitForHealth (external) asks the front port with Host set to the domain', async () => {
  const hosts = [];
  const server = http.createServer((req, res) => {
    hosts.push(req.headers.host);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ version: hosts.length < 2 ? '0.0.1' : VERSION }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const team = { domain: 'spec.example.com', proxy: 'external', port: server.address().port };
    const ok = await waitForHealth({ team, version: VERSION, timeoutMs: 5000, intervalMs: 10 });
    assert.equal(ok, true);
    assert.equal(hosts.length, 2, 'an older version answering is not healthy yet');
    assert.ok(hosts.every((h) => h === 'spec.example.com'));
  } finally {
    server.close();
  }
});

test('waitForHealth (caddy) fetches https://<domain> with a timeout and gives up at the deadline', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    throw new Error('ECONNREFUSED');
  };
  const team = { domain: 'spec.example.com', proxy: 'caddy', port: 3911 };
  const ok = await waitForHealth({ team, version: VERSION, fetchImpl, timeoutMs: 60, intervalMs: 10 });
  assert.equal(ok, false);
  assert.ok(seen.length >= 1);
  assert.equal(seen[0].url, 'https://spec.example.com/__canonspec/health');
  assert.ok(seen[0].init.signal instanceof AbortSignal);
  assert.equal(Object.keys(seen[0].init).some((k) => /reject|tls|dispatcher|agent/i.test(k)), false);

  const good = await waitForHealth({
    team,
    version: VERSION,
    fetchImpl: async () => new Response(JSON.stringify({ version: VERSION }), { status: 200 }),
    timeoutMs: 1000,
    intervalMs: 10,
  });
  assert.equal(good, true);
});

test('createPrompt: ask returns the default on an empty answer; askSecret does not echo', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = true;
  output.isTTY = true;
  let written = '';
  output.on('data', (c) => (written += c));
  const prompt = createPrompt({ input, output });
  assert.equal(prompt.isTTY, true);

  const a = prompt.ask('Domain', { defaultValue: 'spec.example.com' });
  setImmediate(() => input.write('\n'));
  assert.equal(await a, 'spec.example.com');
  assert.match(written, /Domain \[spec\.example\.com\]/);

  const b = prompt.askSecret('Client secret');
  setImmediate(() => input.write(`${SECRET}\n`));
  assert.equal(await b, SECRET);
  assert.match(written, /Client secret/);
  assert.ok(!written.includes(SECRET), 'the secret is not echoed');

  assert.equal(createPrompt({ input: new PassThrough(), output: new PassThrough() }).isTTY, false);
});

// ---- fix round 1 ---------------------------------------------------------------------------------

const externalTeam = {
  version: 1, domain: 'spec.example.com', proxy: 'external', port: 3911, adminLogins: ['alice'],
  githubClientId: 'Iv1.kept', githubClientSecret: 'kept-secret',
};

test('a rerun of an external server with only --admin keeps it external: no port check, no Caddy', async () => {
  const fetched = [];
  const s = setup({
    flags: { admin: 'alice,bob' },
    run: fakeRun({ ssOut: 'LISTEN 0 511 0.0.0.0:80 0.0.0.0:*\n' }),
    fetchImpl: async (url) => {
      fetched.push(url);
      throw new Error('no network in tests');
    },
  });
  writeTeamConfig(s.paths, externalTeam);
  assert.equal(await runServeSetup(s.options), 0);
  const team = JSON.parse(readFileSync(s.paths.teamFile, 'utf8'));
  assert.equal(team.proxy, 'external');
  assert.deepEqual(team.adminLogins, ['alice', 'bob']);
  assert.equal(s.calls.some((c) => c.cmd === 'ss'), false);
  assert.equal(fetched.length, 0);
  assert.equal(existsSync(s.paths.bin), false);
});

test('--caddy switches an external server to Caddy', async () => {
  const s = setup({ flags: { caddy: true } });
  withCaddy(s.paths);
  writeTeamConfig(s.paths, externalTeam);
  assert.equal(await runServeSetup(s.options), 0);
  assert.equal(JSON.parse(readFileSync(s.paths.teamFile, 'utf8')).proxy, 'caddy');
  assert.ok(s.calls.some((c) => c.cmd === 'ss'));
});

test('--caddy and --behind-proxy together are refused', async () => {
  const s = setup({ flags: fullFlags({ caddy: true, 'behind-proxy': true }) });
  await assert.rejects(runServeSetup(s.options), { message: 'Pass either --caddy or --behind-proxy, not both.' });
  assertNothingWritten(s);
});

test('not under runtime: ports in use are refused before npm runs', async () => {
  const s = setup({ flags: fullFlags(), run: fakeRun({ ssOut: 'LISTEN 0 511 0.0.0.0:443 0.0.0.0:*\n' }) });
  delete s.options.fromRuntime;
  await assert.rejects(runServeSetup(s.options), { message: /^Ports 80\/443 are in use/ });
  assert.equal(s.calls.some((c) => c.cmd === 'npm'), false);
  assertNothingWritten(s);
});

test('not under runtime: a bad --port or --domain is refused before npm runs', async () => {
  for (const flags of [{ port: 'x' }, { domain: '10.0.0.1' }]) {
    const s = setup({ flags: fullFlags(flags) });
    delete s.options.fromRuntime;
    await assert.rejects(runServeSetup(s.options));
    assert.equal(s.calls.some((c) => c.cmd === 'npm'), false, JSON.stringify(flags));
  }
});

test('an unreadable --github-client-secret-file is refused without printing its path', async () => {
  const s = setup({ flags: fullFlags({ 'github-client-secret-file': SECRET }) });
  await assert.rejects(runServeSetup(s.options), (err) => {
    assert.equal(err.message, 'Cannot read the file given to --github-client-secret-file (ENOENT).');
    return true;
  });
  for (const line of s.out) assert.ok(!line.includes(SECRET), line);
});

test('Caddy HTTPS not answering from the server itself while loopback answers counts as running', async () => {
  const checked = [];
  const s = setup({
    flags: fullFlags(),
    waitHealthy: async () => false,
    loopbackHealthy: async (args) => {
      checked.push(args);
      return true;
    },
  });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 0);
  assert.equal(checked[0].team.domain, 'spec.example.com');
  assert.equal(checked[0].version, VERSION);
  assert.ok(
    s.out.includes(
      'Canonspec is running, but https://spec.example.com did not answer from this server itself ' +
        '(DNS, firewall, or a network that blocks this). Open it from your own computer to check.',
    ),
    s.out.join('\n'),
  );
  assert.equal(s.out.some((l) => l.includes('journalctl')), false);
});

test('Caddy HTTPS and loopback both silent: the timeout hints and exit 1', async () => {
  const s = setup({ flags: fullFlags(), waitHealthy: async () => false, loopbackHealthy: async () => false });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 1);
  assert.ok(s.out.some((l) => l.includes('journalctl -u canonspec-team -n 50')));
  assert.equal(s.out.some((l) => l.startsWith('Canonspec is running')), false);
});

test('isLoopbackHealthy asks the front port once with Host set to the domain', async () => {
  const hosts = [];
  const server = http.createServer((req, res) => {
    hosts.push(req.headers.host);
    res.end(JSON.stringify({ version: VERSION }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const team = { domain: 'spec.example.com', port: server.address().port };
    assert.equal(await isLoopbackHealthy({ team, version: VERSION }), true);
    assert.equal(await isLoopbackHealthy({ team, version: '0.0.1' }), false);
    assert.deepEqual(hosts, ['spec.example.com', 'spec.example.com']);
  } finally {
    server.close();
  }
  assert.equal(await isLoopbackHealthy({ team: { domain: 'x.example.com', port: 1 }, version: VERSION, timeoutMs: 500 }), false);
});

const WARNING =
  'The database password in --database-url is visible to other users of this machine while setup runs; --database-url-file avoids that.';

test('--database-url with a password prints the argv warning; without one it does not', async () => {
  for (const [url, warned] of [
    ['postgres://app:pw@db.internal:5432/spec', true],
    ['postgres://app@db.internal:5432/spec', false],
  ]) {
    const s = setup({ flags: fullFlags({ 'database-url': url }), checkDatabase: async () => {} });
    withCaddy(s.paths);
    assert.equal(await runServeSetup(s.options), 0);
    assert.equal(s.out.includes(WARNING), warned, url);
  }
});

test('--database-url-file is read, trimmed, checked and saved, with no warning', async () => {
  const url = 'postgresql://app:pw@db.internal:5432/spec';
  const file = join(tempDir('ss-db-'), 'url');
  writeFileSync(file, `${url}\n`, { mode: 0o600 });
  const checked = [];
  const s = setup({ flags: fullFlags({ 'database-url-file': file }), checkDatabase: async (u) => checked.push(u) });
  withCaddy(s.paths);
  assert.equal(await runServeSetup(s.options), 0);
  assert.deepEqual(checked, [url]);
  assert.equal(JSON.parse(readFileSync(s.paths.teamFile, 'utf8')).databaseUrl, url);
  assert.equal(s.out.includes(WARNING), false);
  for (const line of s.out) assert.ok(!line.includes('pw@'), line);
});

test('--database-url-file: a bad path, bad content or both flags stop with one sentence', async () => {
  const notUrl = join(tempDir('ss-db-'), 'url');
  writeFileSync(notUrl, 'mysql://x/y\n');
  const cases = [
    [{ 'database-url-file': '/nope/postgres://app:pw@h/db' }, 'Cannot read the file given to --database-url-file (ENOENT).'],
    [{ 'database-url-file': notUrl }, '--database-url-file must be a postgres:// or postgresql:// URL.'],
    [{ 'database-url-file': notUrl, 'database-url': 'postgres://h/db' }, 'Pass either --database-url or --database-url-file, not both.'],
  ];
  for (const [flags, message] of cases) {
    const s = setup({ flags: fullFlags(flags), checkDatabase: async () => {} });
    await assert.rejects(runServeSetup(s.options), { message });
    assert.equal(existsSync(s.paths.teamFile), false);
  }
});
