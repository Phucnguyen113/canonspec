import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import { normalizeDomain, readTeamConfig, validateTeamConfig, writeTeamConfig } from '../lib/team-config.mjs';
import { assertMode } from './helpers/mode.mjs';

const tmpPaths = () => homePaths(mkdtempSync(join(tmpdir(), 'ss-team-')));

const sample = () => ({
  version: 1,
  domain: 'spec.example.com',
  proxy: 'caddy',
  port: 3911,
  adminLogins: ['alice', 'Bob-2'],
  githubClientId: 'Iv1.client',
  githubClientSecret: 'github-secret',
});

test('homePaths names team.json, caddy and bin', () => {
  const paths = homePaths('/h');
  assert.equal(paths.teamFile, join('/h', 'team.json'));
  assert.equal(paths.caddy, join('/h', 'caddy'));
  assert.equal(paths.bin, join('/h', 'bin'));
});

for (const [input, expected] of [
  ['https://Spec.Example.com/', 'spec.example.com'],
  ['spec.example.com.', 'spec.example.com'],
  ['  http://spec.example.com  ', 'spec.example.com'],
  ['example.com', 'example.com'],
  ['a-b.c0.example.io', 'a-b.c0.example.io'],
]) {
  test(`normalizeDomain(${JSON.stringify(input)}) is ${expected}`, () => {
    assert.equal(normalizeDomain(input), expected);
  });
}

for (const input of [
  'spec.example.com:8443',
  'spec.example.com/app',
  '10.0.0.1',
  '[::1]',
  'localhost',
  'example',
  '*.example.com',
  '-a.example.com',
  `${'a'.repeat(64)}.example.com`,
  `${['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(60)).join('.')}.com`, // 307 characters
  'app.localhost',
  'a_b.example.com',
  'a-.example.com',
  '',
]) {
  test(`normalizeDomain refuses ${JSON.stringify(input)} with one sentence naming it`, () => {
    assert.throws(() => normalizeDomain(input), (err) => {
      assert.ok(err instanceof Error);
      if (input) assert.ok(err.message.includes(`"${input}"`), err.message);
      assert.match(err.message, /like spec\.example\.com\.$/, err.message);
      assert.equal(err.message.split('\n').length, 1);
      return true;
    });
  });
}

test('a port refusal says what to type instead', () => {
  assert.throws(() => normalizeDomain('spec.example.com:8443'), /"spec\.example\.com:8443" has a port/);
});

test('writeTeamConfig writes 0600 and round-trips', () => {
  const paths = tmpPaths();
  const config = { ...sample(), databaseUrl: 'postgresql://u:p@db:5432/x', rendererImage: 'ghcr.io/x/y:1' };
  assert.deepEqual(writeTeamConfig(paths, config), config);
  assertMode(paths.teamFile, 0o600);
  assert.deepEqual(readTeamConfig(paths), config);
  assert.deepEqual(readdirSync(paths.home).filter((n) => n.endsWith('.tmp')), []);
});

test('writeTeamConfig refuses an invalid config and writes nothing', () => {
  const paths = tmpPaths();
  assert.throws(() => writeTeamConfig(paths, { ...sample(), port: 80 }), /port/);
  assert.equal(existsSync(paths.teamFile), false);
});

test('readTeamConfig is null when there is no team.json', () => {
  assert.equal(readTeamConfig(tmpPaths()), null);
});

test('readTeamConfig on a corrupt file throws, never null', () => {
  const paths = tmpPaths();
  writeFileSync(paths.teamFile, '{ not json');
  assert.throws(() => readTeamConfig(paths), (err) => {
    assert.ok(err.message.startsWith(`${paths.teamFile} is not a valid team config: `), err.message);
    return true;
  });
});

test('readTeamConfig on a file that parses but is invalid throws naming the field', () => {
  const paths = tmpPaths();
  writeFileSync(paths.teamFile, JSON.stringify({ ...sample(), proxy: 'nginx' }));
  assert.throws(() => readTeamConfig(paths), (err) => {
    assert.ok(err.message.startsWith(`${paths.teamFile} is not a valid team config: proxy`), err.message);
    return true;
  });
});

test('validateTeamConfig accepts the sample', () => {
  assert.deepEqual(validateTeamConfig(sample()), sample());
});

for (const [label, patch, field] of [
  ['port 80', { port: 80 }, 'port'],
  ['port 65536', { port: 65536 }, 'port'],
  ['a fractional port', { port: 3911.5 }, 'port'],
  ['a bad login', { adminLogins: ['alice', 'bad login'] }, 'adminLogins'],
  ['a login starting with a hyphen', { adminLogins: ['-alice'] }, 'adminLogins'],
  ['a 40-char login', { adminLogins: ['a'.repeat(40)] }, 'adminLogins'],
  ['no admins', { adminLogins: [] }, 'adminLogins'],
  ['a mysql: URL', { databaseUrl: 'mysql://u:p@db/x' }, 'databaseUrl'],
  ['an unparseable databaseUrl', { databaseUrl: 'not a url' }, 'databaseUrl'],
  ['version 2', { version: 2 }, 'version'],
  ['a bad domain', { domain: 'localhost' }, 'domain'],
  ['a domain that is not normalized', { domain: 'https://spec.example.com/' }, 'domain'],
  ['an unknown proxy', { proxy: 'nginx' }, 'proxy'],
  ['an empty client id', { githubClientId: '' }, 'githubClientId'],
  ['a missing client secret', { githubClientSecret: undefined }, 'githubClientSecret'],
  ['an empty renderer image', { rendererImage: '' }, 'rendererImage'],
  ['test.tls other than internal', { test: { tls: 'acme', httpPort: 8080, httpsPort: 8443 } }, 'test.tls'],
  ['test.httpPort below 1024', { test: { tls: 'internal', httpPort: 80, httpsPort: 8443 } }, 'test.httpPort'],
  ['test.httpsPort above 65535', { test: { tls: 'internal', httpPort: 8080, httpsPort: 70000 } }, 'test.httpsPort'],
  ['an unknown field', { adminLogin: ['alice'] }, 'adminLogin'],
]) {
  test(`validateTeamConfig rejects ${label}, naming ${field}`, () => {
    const raw = { ...sample(), ...patch };
    for (const [k, v] of Object.entries(raw)) if (v === undefined) delete raw[k];
    assert.throws(() => validateTeamConfig(raw), (err) => {
      assert.ok(err.message.startsWith(`${field}`), err.message);
      return true;
    });
  });
}

test('validateTeamConfig rejects what is not an object', () => {
  for (const raw of [null, [], 'x', 1]) assert.throws(() => validateTeamConfig(raw), /object/);
});

test('validateTeamConfig accepts the smoke-only test block and a postgres: URL', () => {
  const config = { ...sample(), databaseUrl: 'postgres://u@db/x', test: { tls: 'internal', httpPort: 8080, httpsPort: 8443 } };
  assert.deepEqual(validateTeamConfig(config), config);
});

test('the client secret never appears in a validation error', () => {
  assert.throws(() => validateTeamConfig({ ...sample(), port: 1 }), (err) => !err.message.includes('github-secret'));
});

test('the written file holds exactly the config', () => {
  const paths = tmpPaths();
  writeTeamConfig(paths, sample());
  assert.deepEqual(JSON.parse(readFileSync(paths.teamFile, 'utf8')), sample());
});

// V8's JSON.parse errors quote part of the text; team.json holds the GitHub client secret.
test('readTeamConfig never quotes a corrupt file in its error', () => {
  const paths = tmpPaths();
  writeFileSync(paths.teamFile, '{"githubClientSecret": s3cr3t-value}'); // V8: Unexpected token 's', ..."s3cr3t-val"...
  assert.throws(() => readTeamConfig(paths), (err) => {
    assert.ok(!err.message.includes('s3cr3t'), err.message);
    assert.ok(err.message.startsWith(`${paths.teamFile} is not a valid team config: `), err.message);
    return true;
  });
});
