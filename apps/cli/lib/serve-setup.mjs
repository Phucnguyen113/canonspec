// `screen-spec serve`: turns this Linux machine into the team's Screen-spec server. It asks for the
// few values a team server needs (flags first, then the terminal, then an existing team.json),
// writes team.json, installs the systemd unit that runs `screen-spec __serve`, and waits until the
// server answers. Every refusal is one sentence that says what to do; nothing is installed before
// the unit, and nothing is written before every value has been checked.
//
// The GitHub OAuth client secret never reaches argv, stdout or stderr: it comes from a hidden
// prompt or a file and goes only into team.json (0600).
import { spawnSync } from 'node:child_process';
import { promises as dns } from 'node:dns';
import { mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { caddyAssetUrl, ensureCaddy } from './caddy.mjs';
import { ensureSecrets } from './launcher.mjs';
import { stopServer } from './server-control.mjs';
import { COMMAND_NAMES, linkCommands as linkCommandsOnPath, linkMessages } from './shortcuts.mjs';
import { ensurePrivateDirs, installedUnder, readState } from './state.mjs';
import { SERVICE, checkExistingUnit, checkUnitPaths, installService, nginxSnippet, readInstalledUnit, unitFile } from './systemd.mjs';
import { isGithubLogin, normalizeDomain, readTeamConfig, writeTeamConfig } from './team-config.mjs';

const LOOPBACK = '127.0.0.1';
const HEALTH_PATH = '/__screen-spec/health';
const DEFAULT_PORT = 3911;
const HEALTH_TIMEOUT_MS = 180_000;
const QUIET = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

const LINUX_ONLY = 'screen-spec serve runs on a Linux server with systemd.';
const NOT_ROOT = 'Run this as the normal user that will own the server, not root; it asks for sudo when it needs it.';
const PORTS_IN_USE =
  'Ports 80/443 are in use (another web server, e.g. nginx). Stop it, or run again with --behind-proxy to keep it in front of Screen-spec.';
const SECRET_FILE_ONLY = 'Pass --github-client-secret-file <path>: the client secret is never accepted on the command line.';

const BOTH_PROXIES = 'Pass either --caddy or --behind-proxy, not both.';
const BOTH_DATABASE_URLS = 'Pass either --database-url or --database-url-file, not both.';
const DATABASE_URL_IN_ARGV =
  'The database password in --database-url is visible to other users of this machine while setup runs; --database-url-file avoids that.';

const SERVE_FLAGS = new Set([
  'domain', 'behind-proxy', 'caddy', 'admin', 'github-client-id', 'github-client-secret-file', 'database-url',
  'database-url-file', 'port',
]);

/** Refuses what `serve` does not take. A flag is named without anything after its `=`, and a
 * stray argument is never quoted: either could be the client secret typed on the command line. */
export function checkServeFlags(flags, args) {
  for (const key of Object.keys(flags)) {
    const name = key.split('=')[0];
    if (name.startsWith('github-client-secret') && name !== 'github-client-secret-file') throw new Error(SECRET_FILE_ONLY);
    if (!SERVE_FLAGS.has(name)) throw new Error(`screen-spec serve does not take --${name}; run "screen-spec" to see its options.`);
    if (key !== name) throw new Error(`--${name} takes no value; give it as --${name} alone.`);
  }
  if (args.length) throw new Error('screen-spec serve takes no arguments; give the domain as --domain <name>.');
}

const ok = (r) => !r.error && r.status === 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// GET the front proxy's health on loopback with the team's Host (fetch cannot set Host).
function loopbackHealth(port, host, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: LOOPBACK, port, path: HEALTH_PATH, headers: { host }, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(res.statusCode === 200 ? JSON.parse(body) : null);
        } catch (err) {
          reject(err);
        }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

/**
 * Polls the new server's health until it reports `version`, or `timeoutMs` passes (false). With
 * Caddy that is https://<domain> (DNS, certificate and all, TLS verified as usual); behind the
 * operator's proxy it is the front port on loopback with `Host: <domain>`.
 */
export async function waitForHealth({
  team,
  version,
  fetchImpl = fetch,
  timeoutMs = HEALTH_TIMEOUT_MS,
  intervalMs = 2000,
  requestTimeoutMs = 5000,
}) {
  const deadline = Date.now() + timeoutMs;
  const probe = async (ms) => {
    if (team.proxy !== 'caddy') return loopbackHealth(team.port, team.domain, ms);
    const res = await fetchImpl(`https://${team.domain}${HEALTH_PATH}`, { signal: AbortSignal.timeout(ms) });
    return res.ok ? res.json() : null;
  };
  for (;;) {
    const left = deadline - Date.now();
    try {
      const body = await probe(Math.max(1, Math.min(requestTimeoutMs, left)));
      if (body?.version === version) return true;
    } catch {}
    if (Date.now() + intervalMs >= deadline) return false;
    await sleep(intervalMs);
  }
}

/** Polls the front port on loopback (with `Host: <domain>`) until it reports a version, which is
 * returned, or `timeoutMs` passes (null). After a restart the old process is gone, so the first
 * version reported is the new server's. */
export async function waitForAnyVersion({ team, timeoutMs = HEALTH_TIMEOUT_MS, intervalMs = 2000 }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const body = await loopbackHealth(team.port, team.domain, Math.max(1, Math.min(5000, deadline - Date.now())));
      if (typeof body?.version === 'string') return body.version;
    } catch {}
    if (Date.now() + intervalMs >= deadline) return null;
    await sleep(intervalMs);
  }
}

/** One check of the front port on loopback (with `Host: <domain>`): whether it reports `version`. */
export async function isLoopbackHealthy({ team, version, timeoutMs = 5000 }) {
  try {
    return (await loopbackHealth(team.port, team.domain, timeoutMs))?.version === version;
  } catch {
    return false;
  }
}

// Opens the --database-url database and runs SELECT 1, giving up after 5 s.
async function connectDatabase(url) {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
  } finally {
    await client.end().catch(() => {});
  }
}

// An error message with the database URL, and its password, taken out.
function withoutUrl(message, url) {
  let text = String(message).split(url).join('<database url>');
  let password = '';
  try {
    password = new URL(url).password;
  } catch {}
  for (const p of new Set([password, safeDecode(password)])) if (p) text = text.split(p).join('***');
  return text;
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// A value from its flag, else the terminal (showing the default), else the default without a
// terminal; with none of those, `missing` says which flag to pass.
async function value(prompt, { flag, question, defaultValue, missing }) {
  if (flag !== undefined) return String(flag).trim();
  if (prompt.isTTY) return (await prompt.ask(question, { defaultValue })).trim();
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(missing);
}

function parsePort(flag, fallback) {
  if (flag === undefined) return fallback;
  const port = /^\d+$/.test(String(flag)) ? Number(flag) : NaN;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('--port must be a whole number from 1024 to 65535 (it is the local port Caddy or nginx forwards to).');
  }
  return port;
}

/**
 * Sets this machine up as the team server and returns the exit code: 0 once it answers, 1 when it
 * did not within 3 minutes (the service stays installed), or the code of the copy under
 * <home>/runtime when this one installed and ran it. Refusals throw one sentence.
 * `run` is spawnSync's shape; `arch`, `fromRuntime`, `lookup`, `checkDatabase`, `stopLocalServer`,
 * `loopbackHealthy`, `readUnit`, `linkCommands` and `print` are for tests.
 */
export async function runServeSetup({
  paths,
  flags = {},
  version,
  argv = [],
  prompt,
  run = spawnSync,
  fetchImpl = fetch,
  platform = process.platform,
  arch = process.arch,
  uid = process.getuid?.(),
  userName = userInfo().username,
  nodePath = process.execPath,
  waitHealthy = waitForHealth,
  lookup = dns.lookup,
  checkDatabase = connectDatabase,
  fromRuntime = installedUnder(paths.runtime),
  stopLocalServer = stopServer,
  loopbackHealthy = isLoopbackHealthy,
  readUnit = readInstalledUnit,
  linkCommands = linkCommandsOnPath,
  print = console.log,
}) {
  // Preflight: everything that can refuse without side effects, before even the self-install,
  // so `npx screen-spec serve` on a machine that cannot take it never runs npm. The copy under
  // runtime/ repeats it.
  // 1. Linux with systemd, as a normal user, at paths a unit can hold.
  if (platform !== 'linux' || !ok(run('systemctl', ['--version'], QUIET))) throw new Error(LINUX_ONLY);
  if (uid === 0) throw new Error(NOT_ROOT);
  const entry = join(paths.runtime, 'node_modules', 'screen-spec', 'bin', 'screen-spec.mjs');
  checkUnitPaths({ user: userName, home: paths.home, nodePath, entry });
  // A screen-spec-team unit that serve did not install is never replaced.
  checkExistingUnit(readUnit);

  // 3. A team.json from an earlier run gives the defaults.
  const existing = readTeamConfig(paths);
  const domainFlag = flags.domain !== undefined ? normalizeDomain(flags.domain) : undefined;
  const port = parsePort(flags.port, existing?.port ?? DEFAULT_PORT);

  // 5. Who terminates HTTPS: Caddy (needs 80/443) or the operator's own proxy; a rerun keeps the
  // earlier choice unless a flag changes it.
  if (flags.caddy && flags['behind-proxy']) throw new Error(BOTH_PROXIES);
  if (flags['database-url'] !== undefined && flags['database-url-file'] !== undefined) throw new Error(BOTH_DATABASE_URLS);
  const proxy = flags['behind-proxy'] ? 'external' : flags.caddy ? 'caddy' : (existing?.proxy ?? 'caddy');
  if (proxy === 'caddy') {
    try {
      caddyAssetUrl(platform, arch);
    } catch {
      throw new Error(
        `Caddy is downloaded for x64 and arm64 only; on this ${arch} machine run again with --behind-proxy and put your own nginx in front.`,
      );
    }
    const ss = run('ss', ['-Hltn', '( sport = :80 or sport = :443 )'], QUIET);
    if (!ok(ss)) {
      print('Could not run ss (from iproute2), so ports 80/443 were not checked.');
    } else if (String(ss.stdout ?? '').trim()) {
      // A rerun on a running Caddy server finds its own Caddy there.
      const ours = existing?.proxy === 'caddy' && ok(run('systemctl', ['is-active', '--quiet', SERVICE], QUIET));
      if (!ours) throw new Error(PORTS_IN_USE);
    }
  }

  // 2. The unit must not point into an npx cache: install into <home>/runtime and run from there.
  if (!fromRuntime) {
    const npmArgs = ['install', '--prefix', paths.runtime, `screen-spec@${version}`];
    print(`Installing screen-spec ${version} into ${paths.runtime} for the service to run...`);
    mkdirSync(paths.home, { recursive: true, mode: 0o700 });
    const npm = run('npm', npmArgs, { stdio: 'inherit' });
    if (!ok(npm)) {
      throw new Error(`"npm ${npmArgs.join(' ')}" failed (${npm.error?.message ?? `exit ${npm.status}`}); fix what npm printed and run again.`);
    }
    const child = run(join(paths.runtime, 'node_modules', '.bin', 'screen-spec'), argv, {
      stdio: 'inherit',
      env: { ...process.env, SCREEN_SPEC_HOME: paths.home },
    });
    if (child.error) throw new Error(`Could not run the screen-spec installed in ${paths.runtime}: ${child.error.message}`);
    return child.status ?? 1;
  }

  // 4. Domain.
  const domain =
    domainFlag ??
    normalizeDomain(
      await value(prompt, {
        question: 'Domain your team will open (like spec.example.com)',
        defaultValue: existing?.domain,
        missing: 'Pass --domain <name>, like --domain spec.example.com.',
      }),
    );
  let addresses = [];
  try {
    addresses = [...new Set((await lookup(domain, { all: true })).map((a) => a.address))];
  } catch {}
  if (addresses.length) {
    print(`${domain} resolves to ${addresses.join(', ')}; that should be this server's public address.`);
  } else {
    print(`${domain} does not resolve yet; HTTPS starts working once its DNS points at this server.`);
  }

  // 6. GitHub sign-in.
  print('Create a GitHub OAuth App at https://github.com/settings/applications/new with:');
  print(`  Homepage URL:                https://${domain}`);
  print(`  Authorization callback URL:  https://${domain}/api/auth/callback/github`);
  const githubClientId = await value(prompt, {
    flag: flags['github-client-id'],
    question: 'GitHub OAuth App client ID',
    defaultValue: existing?.githubClientId,
    missing: 'Pass --github-client-id <id>, from the GitHub OAuth App.',
  });
  if (!githubClientId) throw new Error('The GitHub OAuth App client ID is required; pass --github-client-id <id> or type it when asked.');

  const secretFile = flags['github-client-secret-file'];
  let githubClientSecret;
  if (secretFile !== undefined) {
    let text;
    try {
      text = readFileSync(secretFile, 'utf8');
    } catch (err) {
      // Never the path itself: it may be the secret, typed where the path belongs.
      throw new Error(`Cannot read the file given to --github-client-secret-file (${err.code ?? 'unreadable'}).`);
    }
    githubClientSecret = text.trim();
    if (!githubClientSecret) {
      throw new Error('The file given to --github-client-secret-file is empty; put the GitHub OAuth App client secret in it and run again.');
    }
  } else if (prompt.isTTY) {
    const question = existing
      ? 'GitHub OAuth App client secret (hidden; Enter keeps the current one)'
      : 'GitHub OAuth App client secret (hidden)';
    githubClientSecret = (await prompt.askSecret(question)) || existing?.githubClientSecret;
    if (!githubClientSecret) {
      throw new Error('The client secret is required; run again and paste it when asked, or pass --github-client-secret-file <path>.');
    }
  } else if (existing) {
    githubClientSecret = existing.githubClientSecret;
  } else {
    throw new Error(SECRET_FILE_ONLY);
  }

  const adminText = await value(prompt, {
    flag: flags.admin,
    question: 'GitHub login of the admin (several: comma-separated)',
    defaultValue: existing?.adminLogins.join(','),
    missing: 'Pass --admin <github-login> (several: --admin alice,bob).',
  });
  const adminLogins = [...new Set(adminText.split(',').map((l) => l.trim().replace(/^@/, '')).filter(Boolean))];
  if (!adminLogins.length) throw new Error('At least one admin is required; pass --admin <github-login>.');
  const badLogin = adminLogins.find((l) => !isGithubLogin(l));
  if (badLogin !== undefined) {
    throw new Error(`${JSON.stringify(badLogin)} is not a GitHub login; give the admin's GitHub username, like --admin octocat.`);
  }

  // 7. An outside database must answer before anything is written.
  let databaseUrl = flags['database-url'] ?? existing?.databaseUrl;
  let source = '--database-url';
  if (flags['database-url-file'] !== undefined) {
    source = '--database-url-file';
    try {
      databaseUrl = readFileSync(flags['database-url-file'], 'utf8').trim();
    } catch (err) {
      throw new Error(`Cannot read the file given to --database-url-file (${err.code ?? 'unreadable'}).`);
    }
    if (!databaseUrl) throw new Error('The file given to --database-url-file is empty; put the database URL in it and run again.');
  }
  if (databaseUrl !== undefined) {
    let parsed = null;
    try {
      parsed = new URL(databaseUrl);
    } catch {}
    if (parsed?.protocol !== 'postgres:' && parsed?.protocol !== 'postgresql:') {
      throw new Error(`${source} must be a postgres:// or postgresql:// URL.`);
    }
    if (flags['database-url'] !== undefined && parsed.password) print(DATABASE_URL_IN_ARGV);
    try {
      await checkDatabase(databaseUrl);
    } catch (err) {
      throw new Error(`Cannot connect to the --database-url database: ${withoutUrl(err?.message ?? err, databaseUrl)}`);
    }
  }

  // 8. Write the config and the secrets, and get Caddy.
  const team = writeTeamConfig(paths, {
    ...(existing ?? {}),
    version: 1,
    domain,
    proxy,
    port,
    adminLogins,
    githubClientId,
    githubClientSecret,
    ...(databaseUrl !== undefined ? { databaseUrl } : {}),
  });
  ensurePrivateDirs(paths);
  ensureSecrets(paths);
  print(`Saved ${paths.teamFile} (readable by you only).`);
  if (proxy === 'caddy') await ensureCaddy(paths, { fetchImpl, platform, arch });

  // 9. The service. A local server in this home would hold the launcher lock the service needs.
  if ((readState(paths)?.mode ?? 'local') === 'local') await stopLocalServer(paths);
  print(`Installing the systemd service "${SERVICE}" (sudo may ask for your password)...`);
  installService({ unit: unitFile({ user: userName, home: paths.home, nodePath, entry }), run, readUnit });
  // Operators type commands on the server too: screen-spec and sspec on PATH, never fatal.
  let links;
  try {
    links = linkCommands({ paths });
  } catch (err) {
    links = { skipped: COMMAND_NAMES.map((name) => ({ name, reason: `could not link it (${err?.message ?? err})` })) };
  }
  for (const line of linkMessages(links)) print(line);

  // 10. Wait for it.
  const url = `https://${domain}`;
  const where = proxy === 'caddy' ? url : `${LOOPBACK}:${port}`;
  print(
    proxy === 'caddy'
      ? `Waiting for ${url} to answer (up to 3 minutes; Caddy gets its HTTPS certificate on the first start)...`
      : `Waiting for the server on ${where} to answer (up to 3 minutes)...`,
  );
  if (!(await waitHealthy({ team, version, fetchImpl }))) {
    // Caddy's HTTPS may be unreachable from this server itself (no hairpin NAT, say) while the
    // team reaches it fine: the server answering on loopback counts as running.
    if (proxy === 'caddy' && (await loopbackHealthy({ team, version }))) {
      print(
        `Screen-spec is running, but ${url} did not answer from this server itself (DNS, firewall, or a network that blocks this). ` +
          'Open it from your own computer to check.',
      );
    } else {
      print(`The server did not answer at ${where} within 3 minutes. The service stays installed and keeps trying. To see why:`);
      print('  screen-spec logs');
      print(`  journalctl -u ${SERVICE} -n 50`);
      if (proxy === 'caddy' && !addresses.length) {
        print(`${domain} does not resolve yet: HTTPS starts once its DNS points at this server, and the service keeps retrying.`);
      }
      return 1;
    }
  }

  // 11. What to do next.
  print('');
  if (proxy === 'caddy') {
    print(`Screen-spec ${version} is running at ${url}`);
  } else {
    print(`Screen-spec ${version} is running on ${where}. Put this server block in your nginx config, then reload nginx:`);
    print('');
    print(nginxSnippet(domain, port).trimEnd());
    print('');
  }
  print(`Next: open ${url} and sign in with GitHub as ${adminLogins[0]}, then add your team in Admin > Users.`);
  print("Each member signs in, creates an API key in the web UI, and asks their agent to run the kit's screen-spec-setup skill, choosing the team server.");
  print('');
  print('Back up regularly: screen-spec backup --out ~/screen-spec-backups');
  print('  For a nightly backup at 03:00, add this line with crontab -e:');
  print(
    `  0 3 * * * mkdir -p $HOME/screen-spec-backups && SCREEN_SPEC_HOME=${paths.home} ${nodePath} ${entry} backup --out $HOME/screen-spec-backups`,
  );
  if (secretFile !== undefined) {
    print('');
    print(`The client secret is now kept in ${paths.teamFile} (readable by you only); you can delete ${secretFile}.`);
  }
  return 0;
}
