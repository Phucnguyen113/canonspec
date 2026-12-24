import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertNoSecrets, assertThirdPartyNotices, gitIgnoredPaths, stripActionKey, assertNoActionKey } from '../scripts/dist-guard.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));

function file(path, content = 'x') {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

test('assertNoSecrets passes a clean tree', () => {
  const dist = tmp('ss-dist-');
  file(join(dist, 'app/apps/web/server.js'));
  file(join(dist, 'app/apps/web/.next/BUILD_ID'));
  assertNoSecrets(dist);
});

for (const path of ['app/apps/web/src/lib/.env', 'app/apps/web/.env.local', 'app/node_modules/x/certs/server.pem', 'app/apps/web/keys/id.key', 'app/apps/web/uploads/a.png']) {
  test(`assertNoSecrets throws on ${path}`, () => {
    const dist = tmp('ss-dist-');
    file(join(dist, 'app/apps/web/server.js'));
    file(join(dist, path));
    assert.throws(() => assertNoSecrets(dist), (err) => err.message.replaceAll('\\', '/').includes(path.split('/').slice(1).join('/').replace(/\/a\.png$/, '')));
  });
}

test('gitIgnoredPaths covers every ignored file at any depth and nothing else, relative to the subdir', () => {
  const repo = tmp('ss-repo-');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const kept = ['.gitignore', 'src/page.ts', 'src/lib/util.ts', 'certs/README.md', 'scratch.txt'];
  const ignored = ['src/lib/.env', 'certs/dev.pem', 'uploads/a.png', '.next/BUILD_ID', 'deep/only/.env.local'];
  file(join(repo, 'apps/web/.gitignore'), '.env*\n*.pem\n/uploads\n/.next/\n');
  for (const path of [...kept, ...ignored]) if (path !== '.gitignore') file(join(repo, 'apps/web', path));
  file(join(repo, 'apps/other/.env'));
  execFileSync('git', ['add', 'apps/web/.gitignore', 'apps/web/src/page.ts', 'apps/web/src/lib/util.ts', 'apps/web/certs/README.md'], { cwd: repo });

  const listed = gitIgnoredPaths(repo, 'apps/web');
  const covered = (path) => listed.some((p) => p === path || (p.endsWith('/') && path.startsWith(p)));
  for (const path of ignored) assert.ok(covered(path), `${path} not listed in ${listed}`);
  for (const path of kept) assert.ok(!covered(path), `${path} wrongly listed in ${listed}`);
});

const KEY = 'ZmFrZS1rZXktZm9yLXRlc3RzLW9ubHktMzItYnl0ZXM=';

function fakeServerDir() {
  const dist = tmp('ss-dist-');
  const server = join(dist, 'app/apps/web/.next/server');
  const manifest = { node: { abc: { workers: {} } }, edge: {}, encryptionKey: KEY };
  file(join(server, 'server-reference-manifest.json'), JSON.stringify(manifest, null, 2));
  file(join(server, 'server-reference-manifest.js'), `self.__RSC_SERVER_MANIFEST=${JSON.stringify(JSON.stringify(manifest, null, 2))}`);
  return { dist, server };
}

test('stripActionKey removes the Server Actions key from both manifests', () => {
  const { dist, server } = fakeServerDir();
  assert.equal(stripActionKey(server), KEY);
  const json = JSON.parse(readFileSync(join(server, 'server-reference-manifest.json'), 'utf8'));
  assert.deepEqual(json, { node: { abc: { workers: {} } }, edge: {} });
  const js = readFileSync(join(server, 'server-reference-manifest.js'), 'utf8');
  assert.ok(js.startsWith('self.__RSC_SERVER_MANIFEST="'));
  assert.deepEqual(JSON.parse(JSON.parse(js.slice('self.__RSC_SERVER_MANIFEST='.length))), json);
  assertNoActionKey(server, dist, KEY);
});

test('assertNoActionKey throws while a manifest keeps the key or any file contains it', () => {
  const { dist, server } = fakeServerDir();
  assert.throws(() => assertNoActionKey(server, dist, KEY), /still has encryptionKey/);
  stripActionKey(server);
  file(join(dist, 'app/apps/web/.next/server/chunks/a.js'), `const k = "${KEY}";`);
  assert.throws(() => assertNoActionKey(server, dist, KEY), /chunks[\\/]a\.js contains the Server Actions key/);
});

test('assertNoActionKey throws when a manifest is missing', () => {
  const dist = tmp('ss-dist-');
  assert.throws(() => assertNoActionKey(join(dist, 'server'), dist, KEY), { code: 'ENOENT' });
});

test('assertThirdPartyNotices throws unless dist has a non-empty THIRD_PARTY_NOTICES', () => {
  const dist = tmp('ss-dist-');
  assert.throws(() => assertThirdPartyNotices(dist), /THIRD_PARTY_NOTICES/);
  file(join(dist, 'THIRD_PARTY_NOTICES'), '');
  assert.throws(() => assertThirdPartyNotices(dist), /THIRD_PARTY_NOTICES/);
  file(join(dist, 'THIRD_PARTY_NOTICES'), 'Third-party software in the canonspec package\n\nreact 19.2.4\n');
  assertThirdPartyNotices(dist);
});
