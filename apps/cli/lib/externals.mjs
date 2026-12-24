// The symlinks of the bundled web app (dist/app), recorded in dist/app/externals.json.
//
// `npm pack` drops every symlink, and the Next standalone build is a pnpm tree held together by
// them, so the build records each link and removes it (captureLinks), and the launcher puts them
// back on every start (relinkExternals). Two kinds:
//   links      links inside the app (pnpm's node_modules wiring, Turbopack's hashed externals for
//              pure-JS packages such as pg), restored with their original relative target.
//   externals  Turbopack's hashed externals (`apps/web/.next/node_modules/<name>-<hash>`) and any
//              other link to a native package (sharp, playwright-core). The build deletes the
//              traced copies of those packages, which miss files (libvips) and are built for the
//              build machine; the launcher points each link at the package npm installed beside
//              the CLI for this platform.
import { readdirSync, readlinkSync, existsSync, unlinkSync, realpathSync, statSync, copyFileSync, rmSync, mkdirSync, symlinkSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';

const require = createRequire(import.meta.url);

export const MANIFEST = 'externals.json';

function* walkLinks(root, dir = root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) yield full;
    else if (entry.isDirectory()) yield* walkLinks(root, full);
  }
}

// '../../.pnpm/sharp@0.35.3/node_modules/sharp' -> 'sharp'; '.../node_modules/@img/colour' -> '@img/colour'.
function packageNameOf(target) {
  const parts = target.split('node_modules/').pop().split('/');
  return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
}

const toPosix = (path) => path.split(sep).join('/');
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// Build side: records and removes every symlink under appDir. A link whose target no longer
// exists points into a package the build removed: it becomes an external when that package is in
// externalPackages, and is dropped otherwise (platform-only packages such as @img/sharp-*).
export function captureLinks(appDir, externalPackages) {
  const manifest = { links: [], externals: [], dropped: [] };
  for (const full of walkLinks(appDir)) {
    const path = toPosix(relative(appDir, full));
    const target = toPosix(readlinkSync(full)); // Windows reads a link back with backslashes
    const inside = relative(appDir, resolve(dirname(full), target));
    if (isAbsolute(target) || inside.startsWith('..')) {
      throw new Error(`link ${path} -> ${target} escapes the app directory`);
    }
    if (existsSync(full)) manifest.links.push({ path, target });
    else if (externalPackages.includes(packageNameOf(target))) manifest.externals.push({ path, package: packageNameOf(target) });
    else manifest.dropped.push(path);
    unlinkSync(full);
  }
  manifest.links.sort(byPath);
  manifest.externals.sort(byPath);
  manifest.dropped.sort();
  return manifest;
}

// The directory of a package installed beside the CLI. Walks up from the package's entry point
// because not every package exports ./package.json (sharp does not).
export function installedPackageDir(name) {
  for (let dir = dirname(require.resolve(name)); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === name) return dir;
    if (dirname(dir) === dir) throw new Error(`cannot find the installed ${name} package`);
  }
}

// Windows symlinks need admin or Developer Mode; directory junctions need neither, but a junction
// target must be absolute. A file target (no junction for files) is copied instead.
function ensureLink(linkPath, target, platform) {
  const win = platform === 'win32';
  const abs = win ? resolve(dirname(linkPath), target) : target;
  try {
    if (win ? realpathSync(linkPath) === realpathSync(abs) : readlinkSync(linkPath) === target) return;
  } catch (err) {
    if (!['ENOENT', 'EINVAL', 'ELOOP'].includes(err.code)) throw err;
  }
  rmSync(linkPath, { recursive: true, force: true });
  mkdirSync(dirname(linkPath), { recursive: true });
  if (win && statSync(abs, { throwIfNoEntry: false })?.isFile()) copyFileSync(abs, linkPath);
  else symlinkSync(abs, linkPath, win ? 'junction' : undefined);
}

// Launcher side, on every start: puts the recorded links back and points the externals at the
// packages installed for this machine. Leaves links that are already right untouched.
export function relinkExternals(appDir, resolvePackageDir = installedPackageDir, { platform = process.platform } = {}) {
  const { links, externals } = JSON.parse(readFileSync(join(appDir, MANIFEST), 'utf8'));
  for (const { path, target } of links) ensureLink(join(appDir, path), target, platform);
  for (const { path, package: name } of externals) ensureLink(join(appDir, path), resolvePackageDir(name), platform);
}
