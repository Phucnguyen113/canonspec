// team.json: what turns a data home into a team server (`screen-spec serve`). Its presence means
// team mode, so an unreadable or invalid file is an error, never "no team config". It holds the
// GitHub OAuth client secret, so it is written 0600 like server.json, and no error here ever
// quotes a field's value except the domain and logins.
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';

const EXAMPLE = 'like spec.example.com.';
const LABEL = /^[a-z0-9-]{1,63}$/;
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const FIELDS = new Set([
  'version', 'domain', 'proxy', 'port', 'adminLogins', 'githubClientId', 'githubClientSecret',
  'databaseUrl', 'rendererImage', 'test',
]);
const TEST_FIELDS = new Set(['tls', 'httpPort', 'httpsPort']);

/** Whether `login` has the shape of a GitHub login (an admin in adminLogins). */
export const isGithubLogin = (login) => typeof login === 'string' && GITHUB_LOGIN.test(login);

/**
 * The domain the team opens Screen-spec at, as the proxy and NEXTAUTH_URL need it: lowercase, no
 * scheme, no trailing slash or dot. Throws one sentence, naming the input and saying what to type,
 * for anything that is not a plain domain or subdomain name (port, path, wildcard, IP address,
 * localhost, a single label, a bad label, too long).
 */
export function normalizeDomain(input) {
  const given = String(input ?? '').trim();
  const quoted = `"${given}"`;
  let d = given.toLowerCase();
  if (d.startsWith('https://')) d = d.slice('https://'.length);
  else if (d.startsWith('http://')) d = d.slice('http://'.length);
  if (d.endsWith('/')) d = d.slice(0, -1);
  if (d.endsWith('.')) d = d.slice(0, -1);

  if (!d) throw new Error(`No domain was given; give the domain name your team will open, ${EXAMPLE}`);
  const bare = d.replace(/^\[|\]$/g, '');
  if (isIP(bare) || /^[\d.]+$/.test(d)) {
    throw new Error(`${quoted} is an IP address; give a domain name that points at this server, ${EXAMPLE}`);
  }
  const slash = d.indexOf('/');
  const colon = d.indexOf(':');
  if (colon !== -1 && (slash === -1 || colon < slash)) {
    throw new Error(`${quoted} has a port; give the domain name only, ${EXAMPLE}`);
  }
  if (slash !== -1) {
    throw new Error(`${quoted} has a path; Screen-spec runs at the root of a domain or subdomain, so give the name only, ${EXAMPLE}`);
  }
  if (d.includes('*')) throw new Error(`${quoted} is a wildcard; give the one domain name your team will open, ${EXAMPLE}`);
  if (d === 'localhost' || d.endsWith('.localhost')) {
    throw new Error(`${quoted} only reaches this machine; give the public domain name your team will open, ${EXAMPLE}`);
  }
  if (!d.includes('.')) throw new Error(`${quoted} has no dot; give a full domain name, ${EXAMPLE}`);
  if (d.length > 253) throw new Error(`${quoted} is longer than 253 characters; give a shorter domain name, ${EXAMPLE}`);
  const bad = d.split('.').find((l) => !LABEL.test(l) || l.startsWith('-') || l.endsWith('-'));
  if (bad !== undefined) {
    throw new Error(
      `${quoted} has the part "${bad}", but each part between dots must be 1 to 63 letters, digits or hyphens, ` +
        `not starting or ending with a hyphen; give a name ${EXAMPLE}`,
    );
  }
  return d;
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPort = (v) => Number.isInteger(v) && v >= 1024 && v <= 65535;
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/** Checks a parsed team.json and returns it with only known fields. Throws an Error whose message
 * starts with the first bad field's name. */
export function validateTeamConfig(raw) {
  if (!isObject(raw)) throw new Error('team config must be a JSON object');
  for (const key of Object.keys(raw)) if (!FIELDS.has(key)) throw new Error(`${key} is not a team config field`);
  if (raw.version !== 1) throw new Error('version must be 1');

  if (typeof raw.domain !== 'string') throw new Error('domain must be a string');
  let domain;
  try {
    domain = normalizeDomain(raw.domain);
  } catch (err) {
    throw new Error(`domain: ${err.message}`);
  }
  if (domain !== raw.domain) throw new Error(`domain must be written as ${domain}`);

  if (raw.proxy !== 'caddy' && raw.proxy !== 'external') throw new Error('proxy must be "caddy" or "external"');
  if (!isPort(raw.port)) throw new Error('port must be a whole number from 1024 to 65535');

  if (!Array.isArray(raw.adminLogins) || raw.adminLogins.length === 0) {
    throw new Error('adminLogins must list at least one GitHub login');
  }
  const badLogin = raw.adminLogins.find((l) => !isGithubLogin(l));
  if (badLogin !== undefined) throw new Error(`adminLogins has ${JSON.stringify(badLogin)}, which is not a GitHub login`);

  if (!nonEmpty(raw.githubClientId)) throw new Error('githubClientId must be a non-empty string');
  if (!nonEmpty(raw.githubClientSecret)) throw new Error('githubClientSecret must be a non-empty string');

  const config = {
    version: 1,
    domain,
    proxy: raw.proxy,
    port: raw.port,
    adminLogins: [...raw.adminLogins],
    githubClientId: raw.githubClientId,
    githubClientSecret: raw.githubClientSecret,
  };

  if (raw.databaseUrl !== undefined) {
    // The URL itself may hold a password: it is never quoted.
    let protocol = null;
    try {
      protocol = new URL(raw.databaseUrl).protocol;
    } catch {}
    if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
      throw new Error('databaseUrl must be a postgres:// or postgresql:// URL');
    }
    config.databaseUrl = raw.databaseUrl;
  }
  if (raw.rendererImage !== undefined) {
    if (!nonEmpty(raw.rendererImage)) throw new Error('rendererImage must be a non-empty string');
    config.rendererImage = raw.rendererImage;
  }
  if (raw.test !== undefined) {
    // For scripts/smoke.mjs only: Caddy's internal CA on unprivileged ports.
    if (!isObject(raw.test)) throw new Error('test must be an object');
    for (const key of Object.keys(raw.test)) if (!TEST_FIELDS.has(key)) throw new Error(`test.${key} is not a team config field`);
    if (raw.test.tls !== 'internal') throw new Error('test.tls must be "internal"');
    if (!isPort(raw.test.httpPort)) throw new Error('test.httpPort must be a whole number from 1024 to 65535');
    if (!isPort(raw.test.httpsPort)) throw new Error('test.httpsPort must be a whole number from 1024 to 65535');
    config.test = { tls: 'internal', httpPort: raw.test.httpPort, httpsPort: raw.test.httpsPort };
  }
  return config;
}

/** The home's team config, or null when there is no team.json. A team.json that cannot be read or
 * is not valid throws: it is never taken for local mode. */
export function readTeamConfig(paths) {
  let text;
  try {
    text = readFileSync(paths.teamFile, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`${paths.teamFile} is not a valid team config: ${err.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    // V8's message quotes the text around the error, which may be the client secret: only the
    // position is kept.
    const at = /position \d+(?: \(line \d+ column \d+\))?/.exec(err.message)?.[0];
    throw new Error(`${paths.teamFile} is not a valid team config: it is not valid JSON${at ? ` (${at})` : ''}`);
  }
  try {
    return validateTeamConfig(raw);
  } catch (err) {
    throw new Error(`${paths.teamFile} is not a valid team config: ${err.message}`);
  }
}

/** Validates and writes team.json 0600 through a temp file and a rename, so a reader never sees
 * half a file. Returns what was written. */
export function writeTeamConfig(paths, config) {
  const valid = validateTeamConfig(config);
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  const tmp = `${paths.teamFile}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(valid, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, paths.teamFile);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw err;
  }
  return valid;
}
