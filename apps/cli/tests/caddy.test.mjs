import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import { CADDY_SHA512, CADDY_VERSION, caddyAssetUrl, caddyfile, ensureCaddy, startCaddy } from '../lib/caddy.mjs';

// POSIX only: file modes, symlinks, or Linux-only tooling (Caddy, systemd). Windows has shortcuts-win.test.mjs.
const POSIX_ONLY = process.platform === 'win32' ? 'POSIX only' : false;
const test = (name, opts, fn) =>
  typeof opts === 'function' ? nodeTest(name, { skip: POSIX_ONLY }, opts) : nodeTest(name, { ...opts, skip: opts.skip || POSIX_ONLY }, fn);

const tmpPaths = () => homePaths(mkdtempSync(join(tmpdir(), 'ss-caddy-')));

const team = (extra = {}) => ({
  version: 1,
  domain: 'spec.example.com',
  proxy: 'caddy',
  port: 3911,
  adminLogins: ['alice'],
  githubClientId: 'Iv1.client',
  githubClientSecret: 'github-secret',
  ...extra,
});

// A tarball like Caddy's release asset: a `caddy` entry (here a shell script) beside other files.
function fakeTarball() {
  const dir = mkdtempSync(join(tmpdir(), 'ss-caddy-fixture-'));
  const src = join(dir, 'src');
  mkdirSync(src);
  writeFileSync(join(src, 'caddy'), '#!/bin/sh\necho fake caddy\n', { mode: 0o644 });
  writeFileSync(join(src, 'LICENSE'), 'license\n');
  writeFileSync(join(src, 'README.md'), 'readme\n');
  const tarball = join(dir, 'caddy-fake.tar.gz');
  execFileSync('tar', ['-czf', tarball, '-C', src, 'LICENSE', 'README.md', 'caddy']);
  const bytes = readFileSync(tarball);
  return { bytes, sha512: createHash('sha512').update(bytes).digest('hex') };
}

function fakeFetch(bytes) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return new Response(bytes, { status: 200 });
  };
  return { fetchImpl, calls };
}

test('CADDY_SHA512 pins a 128-hex-digit hash for linux x64 and arm64', () => {
  assert.match(CADDY_VERSION, /^2\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(CADDY_SHA512).sort(), ['linux-arm64', 'linux-x64']);
  for (const hash of Object.values(CADDY_SHA512)) assert.match(hash, /^[0-9a-f]{128}$/);
});

test('caddyAssetUrl names the release tarball for linux x64 and arm64', () => {
  const base = `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}`;
  assert.equal(caddyAssetUrl('linux', 'x64'), `${base}_linux_amd64.tar.gz`);
  assert.equal(caddyAssetUrl('linux', 'arm64'), `${base}_linux_arm64.tar.gz`);
});

test('caddyAssetUrl refuses anything but linux x64/arm64', () => {
  assert.throws(() => caddyAssetUrl('darwin', 'arm64'), /darwin-arm64/);
  assert.throws(() => caddyAssetUrl('linux', 'ia32'), /linux-ia32/);
});

test('caddyfile: domain to the loopback front port, Host without the port', () => {
  assert.equal(
    caddyfile(team()),
    '{\n' +
      '\tadmin off\n' +
      '\tpersist_config off\n' +
      '}\n' +
      '\n' +
      'spec.example.com {\n' +
      '\treverse_proxy 127.0.0.1:3911 {\n' +
      '\t\theader_up Host {host}\n' +
      '\t\theader_up X-Real-IP {remote_host}\n' +
      '\t}\n' +
      '}\n',
  );
});

test('caddyfile with test: unprivileged ports and the internal CA', () => {
  assert.equal(
    caddyfile(team({ port: 4100, test: { tls: 'internal', httpPort: 18080, httpsPort: 18443 } })),
    '{\n' +
      '\tadmin off\n' +
      '\tpersist_config off\n' +
      '\thttp_port 18080\n' +
      '\thttps_port 18443\n' +
      '\tlocal_certs\n' +
      '\tskip_install_trust\n' +
      '}\n' +
      '\n' +
      'spec.example.com {\n' +
      '\treverse_proxy 127.0.0.1:4100 {\n' +
      '\t\theader_up Host {host}\n' +
      '\t\theader_up X-Real-IP {remote_host}\n' +
      '\t}\n' +
      '}\n',
  );
});

test('ensureCaddy downloads, checks and installs the binary 0755; a second call does not fetch', async () => {
  const paths = tmpPaths();
  const { bytes, sha512 } = fakeTarball();
  const { fetchImpl, calls } = fakeFetch(bytes);
  const opts = { fetchImpl, platform: 'linux', arch: 'x64', hashes: { 'linux-x64': sha512 } };

  const binary = await ensureCaddy(paths, opts);
  assert.equal(binary, join(paths.bin, `caddy-${CADDY_VERSION}`, 'caddy'));
  assert.deepEqual(calls, [caddyAssetUrl('linux', 'x64')]);
  assert.equal(readFileSync(binary, 'utf8'), '#!/bin/sh\necho fake caddy\n');
  assert.equal(statSync(binary).mode & 0o777, 0o755);
  // Only the caddy entry is extracted, and the download is gone.
  assert.deepEqual(readdirSync(join(paths.bin, `caddy-${CADDY_VERSION}`)), ['caddy']);
  assert.deepEqual(readdirSync(paths.bin), [`caddy-${CADDY_VERSION}`]);

  assert.equal(await ensureCaddy(paths, opts), binary);
  assert.equal(calls.length, 1);
});

test('ensureCaddy with a wrong hash throws and installs nothing, without running tar', async () => {
  const paths = tmpPaths();
  const { bytes } = fakeTarball();
  const { fetchImpl } = fakeFetch(bytes);
  const ran = [];
  await assert.rejects(
    ensureCaddy(paths, {
      fetchImpl,
      platform: 'linux',
      arch: 'arm64',
      hashes: { 'linux-arm64': 'ab'.repeat(64) },
      run: (...args) => { ran.push(args); return { status: 0 }; },
    }),
    { message: 'The downloaded Caddy did not match its expected checksum; nothing was installed.' },
  );
  assert.deepEqual(ran, []);
  assert.deepEqual(existsSync(paths.bin) ? readdirSync(paths.bin) : [], []);
});

test('ensureCaddy reports a failed download and leaves nothing behind', async () => {
  const paths = tmpPaths();
  const fetchImpl = async () => new Response('nope', { status: 404 });
  await assert.rejects(
    ensureCaddy(paths, { fetchImpl, platform: 'linux', arch: 'x64', hashes: { 'linux-x64': 'ab'.repeat(64) } }),
    /404/,
  );
  assert.deepEqual(existsSync(paths.bin) ? readdirSync(paths.bin) : [], []);
});

test('ensureCaddy refuses an unsupported platform before fetching', async () => {
  const paths = tmpPaths();
  const { fetchImpl, calls } = fakeFetch(Buffer.alloc(0));
  await assert.rejects(ensureCaddy(paths, { fetchImpl, platform: 'darwin', arch: 'arm64' }), /darwin-arm64/);
  assert.deepEqual(calls, []);
});

test('startCaddy writes the Caddyfile 0600 and runs caddy with its own XDG dirs', async () => {
  const paths = tmpPaths();
  mkdirSync(paths.logs, { recursive: true });
  const out = join(paths.home, 'fake-caddy-out');
  const binary = join(paths.home, 'fake-caddy');
  writeFileSync(
    binary,
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${out}.argv'\nenv > '${out}.env'\n`,
  );
  chmodSync(binary, 0o755);
  const config = team({ test: { tls: 'internal', httpPort: 18080, httpsPort: 18443 } });

  process.env.CANONSPEC_CADDY_LEAK = 'must-not-reach-caddy';
  let proc;
  try {
    proc = startCaddy(paths, { binary, team: config });
  } finally {
    delete process.env.CANONSPEC_CADDY_LEAK;
  }
  assert.equal(proc.name, 'caddy');
  assert.equal(await proc.exited, 0);

  const file = join(paths.caddy, 'Caddyfile');
  assert.equal(readFileSync(file, 'utf8'), caddyfile(config));
  assert.equal(statSync(file).mode & 0o777, 0o600);

  assert.deepEqual(readFileSync(`${out}.argv`, 'utf8').split('\n').filter(Boolean), [
    'run', '--config', file, '--adapter', 'caddyfile',
  ]);
  const env = Object.fromEntries(
    readFileSync(`${out}.env`, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  assert.equal(env.XDG_DATA_HOME, join(paths.caddy, 'data'));
  assert.equal(env.XDG_CONFIG_HOME, join(paths.caddy, 'config'));
  assert.equal(env.HOME, process.env.HOME);
  assert.equal(env.PATH, process.env.PATH);
  assert.equal(env.CANONSPEC_CADDY_LEAK, undefined);
});
