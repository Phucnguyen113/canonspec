// Caddy for a team server (`proxy: "caddy"`): it terminates HTTPS for the team's domain and passes
// requests to the CLI's front proxy on loopback. One pinned release is downloaded on first use and
// checked against SHA-512 values kept here in source, never fetched from where the tarball comes
// from. Stored at <home>/bin/caddy-<version>/caddy.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnLogged } from './child.mjs';

// https://github.com/caddyserver/caddy/releases/tag/v2.11.7
export const CADDY_VERSION = '2.11.7';
// From https://github.com/caddyserver/caddy/releases/download/v2.11.7/caddy_2.11.7_checksums.txt
export const CADDY_SHA512 = {
  // caddy_2.11.7_linux_amd64.tar.gz
  'linux-x64':
    'a7a433a1b133efc3c8d10eb0b99d52a24b5ef5c322dc77f5282182b1c0402139ab83f3a99f0c52409df77d20123fb0b523edad8a66d8f5e49136197bf61ef0e7',
  // caddy_2.11.7_linux_arm64.tar.gz
  'linux-arm64':
    '3db36ba90c7a6e8dda40ee3dd71fa08844c76b5fb08f61b31e5e78d2ed38e71c51dc7baed875e50d1ca1279196e84302967237386ae87c91ae9f2aaceada682e',
};

const GOARCH = { x64: 'amd64', arm64: 'arm64' };
const CHECKSUM_MISMATCH = 'The downloaded Caddy did not match its expected checksum; nothing was installed.';

/** The release tarball for this platform. Throws for anything but Linux on x64 or arm64. */
export function caddyAssetUrl(platform, arch) {
  if (platform !== 'linux' || !GOARCH[arch]) {
    throw new Error(`Caddy is downloaded for Linux on x64 or arm64 only; this machine is ${platform}-${arch}.`);
  }
  return (
    `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/` +
    `caddy_${CADDY_VERSION}_linux_${GOARCH[arch]}.tar.gz`
  );
}

/** Absolute path of the pinned Caddy binary, downloading and installing it first when missing.
 * The tarball's SHA-512 is checked before anything is extracted from it. */
export async function ensureCaddy(
  paths,
  { fetchImpl = fetch, platform = process.platform, arch = process.arch, hashes = CADDY_SHA512, run = spawnSync } = {},
) {
  const installDir = join(paths.bin, `caddy-${CADDY_VERSION}`);
  const binary = join(installDir, 'caddy');
  if (existsSync(binary)) return binary;

  const url = caddyAssetUrl(platform, arch);
  const expected = hashes[`${platform}-${arch}`];
  if (!expected) throw new Error(`No Caddy checksum is pinned for ${platform}-${arch}.`);

  mkdirSync(paths.bin, { recursive: true, mode: 0o700 });
  const tag = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const tarball = join(paths.bin, `.caddy-${CADDY_VERSION}-${tag}.tar.gz`);
  let staging = null;
  try {
    const res = await fetchImpl(url);
    if (!res.ok || !res.body) throw new Error(`Downloading Caddy from ${url} failed: HTTP ${res.status}`);
    const hash = createHash('sha512');
    await pipeline(
      Readable.fromWeb(res.body),
      new Transform({
        transform(chunk, _encoding, done) {
          hash.update(chunk);
          done(null, chunk);
        },
      }),
      createWriteStream(tarball, { mode: 0o600 }),
    );
    if (hash.digest('hex') !== expected.toLowerCase()) throw new Error(CHECKSUM_MISMATCH);

    staging = mkdtempSync(join(paths.bin, `.caddy-${CADDY_VERSION}-`));
    const tar = run('tar', ['-xzf', tarball, '-C', staging, 'caddy'], { encoding: 'utf8' });
    if (tar.error || tar.status !== 0) {
      const detail = (tar.error?.message ?? String(tar.stderr ?? '')).trim();
      throw new Error(`Could not extract Caddy from ${url}${detail ? `: ${detail}` : ''}`);
    }
    chmodSync(join(staging, 'caddy'), 0o755);
    chmodSync(staging, 0o700);
    try {
      renameSync(staging, installDir);
      staging = null;
    } catch (err) {
      // Another process installed the same version meanwhile: use that one.
      if (!existsSync(binary)) throw err;
    }
    return binary;
  } finally {
    rmSync(tarball, { force: true });
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}

/** The Caddyfile for a team config: the domain, proxied to the front proxy on loopback. Host goes
 * up without a port, since the front proxy accepts the bare domain only; X-Real-IP is the client's
 * address (set, never passed through), which the app's rate limiter keys on. */
export function caddyfile(team) {
  const global = ['\tadmin off', '\tpersist_config off'];
  if (team.test) {
    // skip_install_trust: the smoke run's internal CA stays out of the machine's trust store.
    global.push(`\thttp_port ${team.test.httpPort}`, `\thttps_port ${team.test.httpsPort}`, '\tlocal_certs', '\tskip_install_trust');
  }
  return [
    '{',
    ...global,
    '}',
    '',
    `${team.domain} {`,
    `\treverse_proxy 127.0.0.1:${team.port} {`,
    '\t\theader_up Host {host}',
    '\t\theader_up X-Real-IP {remote_host}',
    '\t}',
    '}',
    '',
  ].join('\n');
}

/** Writes <home>/caddy/Caddyfile and runs Caddy on it, its state kept under <home>/caddy. */
export function startCaddy(paths, { binary, team }) {
  const data = join(paths.caddy, 'data');
  const config = join(paths.caddy, 'config');
  for (const dir of [paths.caddy, data, config]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(paths.caddy, 'Caddyfile');
  writeFileSync(file, caddyfile(team), { mode: 0o600 });
  chmodSync(file, 0o600);
  return spawnLogged(paths, 'caddy', binary, ['run', '--config', file, '--adapter', 'caddyfile'], {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    XDG_DATA_HOME: data,
    XDG_CONFIG_HOME: config,
  });
}
