import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { installService, nginxSnippet, unitFile } from '../lib/systemd.mjs';

const UNIT = `[Unit]
Description=Screen-spec team server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=alice
Environment=SCREEN_SPEC_HOME=/home/alice/.screen-spec
ExecStart=/usr/bin/node /home/alice/.screen-spec/runtime/node_modules/screen-spec/bin/screen-spec.mjs __serve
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
  home: '/home/alice/.screen-spec',
  nodePath: '/usr/bin/node',
  entry: '/home/alice/.screen-spec/runtime/node_modules/screen-spec/bin/screen-spec.mjs',
};

test('unitFile is the exact unit text', () => {
  assert.equal(unitFile(unitArgs), UNIT);
});

test('unitFile refuses a path systemd would mis-parse instead of escaping it', () => {
  for (const bad of ['/home/a b/.screen-spec', '/home/50%/x', '/home/"q"/x', "/home/o'k/x", '/home/a\\b/x', '/home/a\nb/x', '/home/a\tb', '/home/$USER/x', 'relative/home']) {
    assert.throws(() => unitFile({ ...unitArgs, home: bad }), /SCREEN_SPEC_HOME/, JSON.stringify(bad));
  }
  assert.throws(() => unitFile({ ...unitArgs, nodePath: '/opt/my node/bin/node' }), /Node/);
  assert.throws(() => unitFile({ ...unitArgs, entry: '/x y/screen-spec.mjs' }), /SCREEN_SPEC_HOME/);
});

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
  installService({ unit: UNIT, run });
  assert.equal(calls.length, 4);
  for (const c of calls) assert.equal(c.cmd, 'sudo');
  const [install, reload, enable, restart] = calls;
  assert.deepEqual(install.args.slice(0, 3), ['install', '-m', '0644']);
  assert.equal(install.args[4], '/etc/systemd/system/screen-spec.service');
  assert.equal(install.tmpContent, UNIT);
  assert.equal(install.tmpMode, 0o600);
  assert.equal(existsSync(install.args[3]), false, 'the temp unit file is removed');
  assert.deepEqual(reload.args, ['systemctl', 'daemon-reload']);
  assert.deepEqual(enable.args, ['systemctl', 'enable', 'screen-spec']);
  assert.deepEqual(restart.args, ['systemctl', 'restart', 'screen-spec']);
});

test('installService stops at a failing step and names that command, never the unit body', () => {
  const { calls, run } = recorder('enable');
  assert.throws(
    () => installService({ unit: UNIT, run }),
    (err) => {
      assert.match(err.message, /sudo systemctl enable screen-spec/);
      assert.doesNotMatch(err.message, /ExecStart/);
      return true;
    },
  );
  assert.equal(calls.length, 3);

  const failInstall = recorder('install -m');
  assert.throws(() => installService({ unit: UNIT, run: failInstall.run }), /sudo install -m 0644 .* \/etc\/systemd\/system\/screen-spec\.service/);
  assert.equal(failInstall.calls.length, 1);
  assert.equal(existsSync(failInstall.calls[0].args[3]), false);
});

test('installService reports a sudo that cannot start', () => {
  const run = () => ({ status: null, error: Object.assign(new Error('spawn sudo ENOENT'), { code: 'ENOENT' }) });
  assert.throws(() => installService({ unit: UNIT, run }), /sudo install/);
});

test('nginxSnippet proxies the domain to the front port with WebSocket, SSE and upload settings', () => {
  const s = nginxSnippet('spec.example.com', 3911);
  assert.match(s, /^server \{/m);
  assert.match(s, /server_name spec\.example\.com;/);
  assert.match(s, /location \/ \{/);
  assert.match(s, /proxy_pass http:\/\/127\.0\.0\.1:3911;/);
  assert.match(s, /proxy_set_header Host \$host;/);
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
