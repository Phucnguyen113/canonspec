// THIRD_PARTY_NOTICES for the published package (used by build-app.mjs): every npm package whose
// code ships inside dist/, with its licence text. Packages the CLI depends on (pg, sharp, ...)
// are installed by npm with their own licence files and are not listed.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LICENCE_FILE = /^(licen[cs]e|copying)(\.[a-z]+)?$/i;
// What a package says about the code it includes itself.
const NOTICE_FILE = /^(notice|third[-_]party[-_]notices)(\.[a-z]+)?$/i;
// node_modules/.pnpm/<pnpm dir>/node_modules/... The package is read from the pnpm dir's name
// (@scope+name@version_peers): a source map can lose the folders after it.
const PNPM_INPUT = /(?:^|\/)node_modules\/\.pnpm\/((?:(@[^/+]+)\+)?([^/@]+)@[^/]+)\/node_modules\//;
const FONT_INPUT = /\/font\/google\/([a-z0-9_]+)_[0-9a-f]{8}\.module\.css$/;
const FONT_LICENCES = join(dirname(fileURLToPath(import.meta.url)), 'font-licences');

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function licenceText(dir) {
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir);
  const name = names.find((n) => LICENCE_FILE.test(n));
  if (!name) return null;
  return [name, ...names.filter((n) => NOTICE_FILE.test(n))].map((n) => readFileSync(join(dir, n), 'utf8').trim()).join('\n\n');
}

/** The source paths of a Next browser build (.next/static), from its source maps. */
export function browserInputs(staticDir) {
  const inputs = new Set();
  for (const file of readdirSync(staticDir, { recursive: true })) {
    if (!file.endsWith('.map')) continue;
    const map = JSON.parse(readFileSync(join(staticDir, file), 'utf8'));
    for (const part of [map, ...(map.sections ?? []).map((section) => section.map)]) {
      for (const source of part.sources ?? []) if (source) inputs.add(decodeURIComponent(source));
    }
  }
  if (inputs.size === 0) throw new Error(`no source maps in ${staticDir}: the licences of the browser bundles are unknown`);
  return [...inputs];
}

/** The Google fonts among those paths. next/font copies the files into the build, not the licence,
 * so each has its own in font-licences/. */
export function fontNotices(inputs, licenceDir = FONT_LICENCES) {
  const names = new Set(inputs.map((input) => FONT_INPUT.exec(input)?.[1]).filter(Boolean));
  return [...names].sort().map((name) => {
    const file = join(licenceDir, `${name}.txt`);
    if (!existsSync(file)) throw new Error(`${file} is missing: add the licence of this font (github.com/google/fonts)`);
    return { name: `${name} (font)`, version: '', license: 'OFL-1.1', text: readFileSync(file, 'utf8').trim() };
  });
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
 * or Next bundled (bundledInputs: metafile or source map paths), sorted by name. A licence text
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
    if (!match) continue;
    const name = match[2] ? `${match[2]}/${match[3]}` : match[3];
    add(match[1], name, join(sourceRoot, 'node_modules', '.pnpm', match[1], 'node_modules', name));
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function formatNotices(notices) {
  const rule = '-'.repeat(72);
  const head =
    'Third-party software in the canonspec package\n\n' +
    'canonspec itself is MIT licensed (see LICENSE). dist/ also contains the following\n' +
    'packages, under their own licences:\n';
  // Some licences (EPL, MPL) ask where the source can be had.
  const body = notices.map(({ name, version, license, text }) =>
    `${rule}\n${name}${version && ` ${version}\nSource: https://www.npmjs.com/package/${name}/v/${version}`}\nLicense: ${license}\n\n${text ?? '(no licence text in the package)'}\n`);
  return `${head}\n${body.join('\n')}`;
}
