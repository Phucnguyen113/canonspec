import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { SERVICE, UNIT_PATH, checkExistingUnit, installService, nginxSnippet, unitFile } from '../lib/systemd.mjs';

// POSIX only: file modes, symlinks, or Linux-only tooling (Caddy, systemd). Windows has shortcuts-win.test.mjs.
const POSIX_ONLY = process.platform === 'win32' ? 'POSIX only' : false;
const test = (name, opts, fn) =>
  typeof opts === 'function' ? nodeTest(name, { skip: POSIX_ONLY }, opts) : nodeTest(name, { ...opts, skip: opts.skip || POSIX_ONLY }, fn);

const UNIT = `[Unit]
Description=Canonspec team server
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=alice
Environment=CANONSPEC_HOME=/home/alice/.canonspec
ExecStart=/usr/bin/node /home/alice/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs __serve
Restart=on-failure
RestartSec=5
KillMode=mixed
TimeoutStopSec=60
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
`;

const unitArgs = {
  user: 'alice',
  home: '/home/alice/.canonspec',
  nodePath: '/usr/bin/node',
  entry: '/home/alice/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs',
};

test('unitFile is the exact unit text', () => {
  assert.equal(unitFile(unitArgs), UNIT);
});

test('unitFile refuses a path systemd would mis-parse instead of escaping it', () => {
  for (const bad of ['/home/a b/.canonspec', '/home/50%/x', '/home/"q"/x', "/home/o'k/x", '/home/a\\b/x', '/home/a\nb/x', '/home/a\tb', '/home/$USER/x', 'relative/home']) {
    assert.throws(() => unitFile({ ...unitArgs, home: bad }), /CANONSPEC_HOME/, JSON.stringify(bad));
  }
  assert.throws(() => unitFile({ ...unitArgs, nodePath: '/opt/my node/bin/node' }), /Node/);
  assert.throws(() => unitFile({ ...unitArgs, entry: '/x y/canonspec.mjs' }), /CANONSPEC_HOME/);
});

const noUnit = () => null;

function recorder(failOn = null) {
  const calls = [];
  const run = (cmd, args) => {
    const call = { cmd, args: [...args] };
    if (cmd === 'sudo' && args[0] === 'install') {
      const tmp = args[3];
      call.tmpContent = readFileSync(tmp, 'utf8');
      call.tmpMode = statSync(tmp).mode & 0o777;
    }
    calls.push(call);
    const line = [cmd, ...args].join(' ');
    return { status: failOn && line.includes(failOn) ? 1 : 0 };
  };
  return { calls, run };
}

test('installService runs install, daemon-reload, enable and restart through sudo, in order', () => {
  const { calls, run } = recorder();
  installService({ unit: UNIT, run, readUnit: noUnit });
  assert.equal(calls.length, 4);
  for (const c of calls) assert.equal(c.cmd, 'sudo');
  const [install, reload, enable, restart] = calls;
  assert.deepEqual(install.args.slice(0, 3), ['install', '-m', '0644']);
  assert.equal(install.args[4], '/etc/systemd/system/canonspec-team.service');
  assert.equal(install.tmpContent, UNIT);
  assert.equal(install.tmpMode, 0o600);
  assert.equal(existsSync(install.args[3]), false, 'the temp unit file is removed');
  assert.deepEqual(reload.args, ['systemctl', 'daemon-reload']);
  assert.deepEqual(enable.args, ['systemctl', 'enable', 'canonspec-team']);
  assert.deepEqual(restart.args, ['systemctl', 'restart', 'canonspec-team']);
});

test('installService stops at a failing step and names that command, never the unit body', () => {
  const { calls, run } = recorder('enable');
  assert.throws(
    () => installService({ unit: UNIT, run, readUnit: noUnit }),
    (err) => {
      assert.match(err.message, /sudo systemctl enable canonspec-team/);
      assert.doesNotMatch(err.message, /ExecStart/);
      return true;
    },
  );
  assert.equal(calls.length, 3);

  const failInstall = recorder('install -m');
  assert.throws(() => installService({ unit: UNIT, run: failInstall.run, readUnit: noUnit }), /sudo install -m 0644 .* \/etc\/systemd\/system\/canonspec-team\.service/);
  assert.equal(failInstall.calls.length, 1);
  assert.equal(existsSync(failInstall.calls[0].args[3]), false);
});

test('the team unit is canonspec-team, never the from-source canonspec.service', () => {
  assert.equal(UNIT_PATH, '/etc/systemd/system/canonspec-team.service');
  assert.equal(SERVICE, 'canonspec-team');
});

test('installService refuses a canonspec-team unit that is not one serve installed, and installs nothing', () => {
  const foreign = UNIT.replace(/^ExecStart=.*$/m, 'ExecStart=/usr/bin/pnpm --dir /srv/app start');
  const { calls, run } = recorder();
  const readPaths = [];
  assert.throws(
    () => installService({ unit: UNIT, run, readUnit: () => { readPaths.push('read'); return foreign; } }),
    (err) => {
      assert.match(err.message, /\/etc\/systemd\/system\/canonspec-team\.service/);
      assert.match(err.message, /__serve/);
      return true;
    },
  );
  assert.equal(calls.length, 0, 'no sudo step ran');
  assert.equal(readPaths.length, 1);

  // A unit with no ExecStart at all is not ours either.
  assert.throws(() => installService({ unit: UNIT, run, readUnit: () => '[Unit]\nDescription=x\n' }), /__serve/);
  assert.equal(calls.length, 0);
});

test('installService replaces a unit that serve installed before', () => {
  const { calls, run } = recorder();
  const older = UNIT.replace('/usr/bin/node', '/opt/node-22/bin/node');
  installService({ unit: UNIT, run, readUnit: () => older });
  assert.equal(calls.length, 4);
  assert.equal(calls[0].tmpContent, UNIT);
});

test('checkExistingUnit: a missing unit passes; the default reader treats ENOENT as missing', () => {
  assert.doesNotThrow(() => checkExistingUnit(() => null));
  assert.doesNotThrow(() => checkExistingUnit(() => UNIT));
  assert.throws(() => checkExistingUnit(() => UNIT.replace(' __serve', ' __launcher')), /__serve/);
  assert.throws(() => checkExistingUnit(() => UNIT.replace(' __serve', ' __serve-not')), /__serve/);
});

test('installService reports a sudo that cannot start', () => {
  const run = () => ({ status: null, error: Object.assign(new Error('spawn sudo ENOENT'), { code: 'ENOENT' }) });
  assert.throws(() => installService({ unit: UNIT, run, readUnit: noUnit }), /sudo install/);
});

test('nginxSnippet proxies the domain to the front port with WebSocket, SSE and upload settings', () => {
  const s = nginxSnippet('spec.example.com', 3911);
  assert.match(s, /^server \{/m);
  assert.match(s, /server_name spec\.example\.com;/);
  assert.match(s, /location \/ \{/);
  assert.match(s, /proxy_pass http:\/\/127\.0\.0\.1:3911;/);
  assert.match(s, /proxy_set_header Host \$host;/);
  // The app's rate limiter keys failed API-key attempts on X-Real-IP (apps/web/src/lib/rate-limit.ts).
  assert.ok(s.includes('proxy_set_header X-Real-IP $remote_addr;'));
  assert.ok(s.includes('proxy_set_header X-Forwarded-Proto $scheme;'));
  assert.doesNotMatch(s, /proxy_add_x_forwarded_for|X-Forwarded-Proto \$http_x_forwarded_proto/);
  assert.match(s, /proxy_http_version 1\.1;/);
  assert.ok(s.includes('proxy_set_header Upgrade $http_upgrade;'));
  assert.ok(s.includes('proxy_set_header Connection "upgrade";'));
  assert.match(s, /proxy_buffering off;/);
  assert.match(s, /proxy_read_timeout 3600s;/);
  assert.match(s, /client_max_body_size 30m;/);
  assert.match(s, /^\s*#.*certbot/m);
});
