// THIRD_PARTY_NOTICES for the published package (used by build-app.mjs): every npm package whose
// code ships inside dist/, with its licence text. Packages the CLI depends on (pg, sharp, ...)
// are installed by npm with their own licence files and are not listed.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LICENCE_FILE = /^(licen[cs]e|copying)(\.[a-z]+)?$/i;
// node_modules/.pnpm/<pnpm dir>/node_modules/<name or @scope/name>/...
const PNPM_INPUT = /(?:^|\/)node_modules\/\.pnpm\/([^/]+)\/node_modules\/((?:@[^/]+\/)?[^/]+)\//;

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function licenceText(dir) {
  if (!existsSync(dir)) return null;
  const name = readdirSync(dir).find((n) => LICENCE_FILE.test(n));
  return name ? readFileSync(join(dir, name), 'utf8').trim() : null;
}

// The packages a pnpm tree holds itself: real directories under .pnpm/<dir>/node_modules (the
// symlinks next to them are its dependencies, listed under their own pnpm dir).
function* pnpmPackages(root) {
  const pnpm = join(root, 'node_modules', '.pnpm');
  if (!existsSync(pnpm)) return;
  for (const pnpmDir of readdirSync(pnpm)) {
    const modules = join(pnpm, pnpmDir, 'node_modules');
    if (pnpmDir === 'node_modules' || !existsSync(modules)) continue;
    for (const entry of readdirSync(modules)) {
      const names = entry.startsWith('@') ? readdirSync(join(modules, entry)).map((n) => `${entry}/${n}`) : [entry];
      for (const name of names) {
        if (lstatSync(join(modules, name)).isDirectory()) yield { pnpmDir, name };
      }
    }
  }
}

/**
 * The notices for the packages traced into appDir/node_modules and the ones esbuild bundled
 * (bundledInputs: metafile input paths, relative to sourceRoot), sorted by name. A licence text
 * missing from the traced copy is read from the same package in sourceRoot's node_modules.
 */
export function collectNotices({ appDir, sourceRoot, bundledInputs = [] }) {
  const found = new Map();
  const add = (pnpmDir, name, dir) => {
    const sourceDir = join(sourceRoot, 'node_modules', '.pnpm', pnpmDir, 'node_modules', name);
    const manifest = readJson(join(dir, 'package.json')) ?? readJson(join(sourceDir, 'package.json')) ?? {};
    const version = manifest.version ?? '';
    const key = `${name}@${version}`;
    if (found.has(key)) return;
    const license = typeof manifest.license === 'string' ? manifest.license : (manifest.license?.type ?? 'UNKNOWN');
    found.set(key, { name, version, license, text: licenceText(dir) ?? licenceText(sourceDir) });
  };
  for (const { pnpmDir, name } of pnpmPackages(appDir)) {
    add(pnpmDir, name, join(appDir, 'node_modules', '.pnpm', pnpmDir, 'node_modules', name));
  }
  for (const input of bundledInputs) {
    const match = PNPM_INPUT.exec(input);
    if (match) add(match[1], match[2], join(sourceRoot, 'node_modules', '.pnpm', match[1], 'node_modules', match[2]));
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function formatNotices(notices) {
  const rule = '-'.repeat(72);
  const head =
    'Third-party software in the screen-spec package\n\n' +
    'screen-spec itself is MIT licensed (see LICENSE). dist/ also contains the following\n' +
    'packages, under their own licences:\n';
  const body = notices.map(({ name, version, license, text }) =>
    `${rule}\n${name} ${version}\nLicense: ${license}\n\n${text ?? '(no licence text in the package)'}\n`);
  return `${head}\n${body.join('\n')}`;
}
