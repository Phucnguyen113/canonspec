// Build-time checks that keep secrets out of the published package (used by build-app.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// Paths under repoDir/subdir that git ignores (untracked and matched by an ignore rule), relative
// to subdir; ignored directories end in '/'. These are build output,
// dependencies and local files (.env, uploads/, *.pem), never source.
export function gitIgnoredPaths(repoDir, subdir) {
  const out = execFileSync('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--', subdir], {
    cwd: repoDir,
    encoding: 'utf8',
  });
  const prefix = `${subdir.replace(/\/+$/, '')}/`;
  return out.split('\0').filter(Boolean).map((path) => path.slice(prefix.length));
}

// Names that must never ship: env files, private keys and certificates, the upload store.
const FORBIDDEN = [/^\.env/, /\.pem$/, /\.key$/, /^uploads$/];

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    yield { full, entry };
    if (entry.isDirectory()) yield* walk(full);
  }
}

// Throws on any forbidden file or directory anywhere under dir.
export function assertNoSecrets(dir) {
  const found = [];
  for (const { full, entry } of walk(dir)) {
    if (FORBIDDEN.some((re) => re.test(entry.name))) found.push(relative(dir, full));
  }
  if (found.length > 0) throw new Error(`refusing to package secret-looking files: ${found.join(', ')}`);
}

// Next writes a per-build AES key for Server Action bound arguments into both server reference
// manifests. A key published on npm would be shared by every install, so it is removed; Next then
// takes NEXT_SERVER_ACTIONS_ENCRYPTION_KEY from the environment, and without it throws
// "Missing encryption key for Server Actions" instead of falling back to anything.
const JS_PREFIX = 'self.__RSC_SERVER_MANIFEST=';
const manifestFiles = (serverDir) => ({
  json: join(serverDir, 'server-reference-manifest.json'),
  js: join(serverDir, 'server-reference-manifest.js'),
});

function readJsManifest(file) {
  const source = readFileSync(file, 'utf8').trim().replace(/;$/, '');
  if (!source.startsWith(JS_PREFIX)) throw new Error(`unexpected format: ${file}`);
  return JSON.parse(JSON.parse(source.slice(JS_PREFIX.length)));
}

// Returns the key it removed, so the caller can check no other file carries it.
export function stripActionKey(serverDir) {
  const { json, js } = manifestFiles(serverDir);
  const fromJson = JSON.parse(readFileSync(json, 'utf8'));
  const fromJs = readJsManifest(js);
  const key = fromJson.encryptionKey;
  if (!key || fromJs.encryptionKey !== key) throw new Error('server reference manifests do not carry the expected encryption key');
  delete fromJson.encryptionKey;
  delete fromJs.encryptionKey;
  writeFileSync(json, JSON.stringify(fromJson, null, 2));
  writeFileSync(js, `${JS_PREFIX}${JSON.stringify(JSON.stringify(fromJs, null, 2))}`);
  return key;
}

// Throws if a shipped manifest still has a key, or if any file under distDir contains `key`.
export function assertNoActionKey(serverDir, distDir, key) {
  const { json, js } = manifestFiles(serverDir);
  if ('encryptionKey' in JSON.parse(readFileSync(json, 'utf8'))) throw new Error(`${json} still has encryptionKey`);
  if ('encryptionKey' in readJsManifest(js)) throw new Error(`${js} still has encryptionKey`);
  for (const { full, entry } of walk(distDir)) {
    if (entry.isFile() && readFileSync(full).includes(key)) throw new Error(`${relative(distDir, full)} contains the Server Actions key`);
  }
}

// The package redistributes third-party code in dist/; its licences travel with it.
export function assertThirdPartyNotices(distDir) {
  const file = join(distDir, 'THIRD_PARTY_NOTICES');
  if (!existsSync(file) || !readFileSync(file, 'utf8').trim()) throw new Error(`${file} is missing or empty`);
}
