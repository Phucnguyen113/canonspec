// Builds everything the canonspec package runs into apps/cli/dist/, so users never build:
//   app/               Next standalone server of apps/web (+ .next/static, public/), externals.json
//   realtime.mjs       apps/web/realtime/server.ts bundled
//   backup.mjs         apps/web instance backup library bundled (canonspec backup / restore)
//   migrations/        apps/web/prisma/migrations
//   renderer/          apps/renderer server.mjs + flags.mjs
//   figma-plugin/      plugin dist built for the placeholder origin the local server rewrites
//   viewer/            packages/viewer's IIFE build, which the HTML export inlines
//   skills/            apps/skills/plugin/skills, what `canonspec skills install` copies
//   build.json         { version, builtAt }
//   THIRD_PARTY_NOTICES licences of the npm packages whose code is in app/, realtime.mjs,
//                      backup.mjs and viewer/, and of the fonts
// Run with `pnpm --filter canonspec build`. Nothing platform-specific may stay in dist/: the
// release builds once on Linux and the tarball installs on macOS and Linux.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { captureLinks, MANIFEST } from '../lib/externals.mjs';
import { bundleBackup } from './bundle-backup.mjs';
import { assertNoActionKey, assertNoSecrets, assertThirdPartyNotices, gitIgnoredPaths, stripActionKey } from './dist-guard.mjs';
import { browserInputs, collectNotices, fontNotices, formatNotices } from './third-party-notices.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = join(CLI, '../..');
const WEB = join(REPO, 'apps/web');
const PLUGIN = join(REPO, 'apps/figma-plugin');
const VIEWER = join(REPO, 'packages/viewer');
const VIEWER_IIFE = join(VIEWER, 'dist/viewer.iife.js');
const SKILLS = join(REPO, 'apps/skills/plugin/skills');
const DIST = join(CLI, 'dist');
const APP = join(DIST, 'app');
const APP_WEB = join(APP, 'apps/web');

const PLUGIN_BUILD_ORIGIN = 'http://canonspec-origin.invalid';
// Native packages the launcher links to the copies npm installed beside the CLI.
const EXTERNAL_PACKAGES = ['sharp', 'playwright-core'];
// Traced packages removed from app/node_modules/.pnpm: the externals above, their platform
// binaries, and fsevents (macOS-only, never loaded in production).
const NATIVE_PNPM_DIRS = /^(sharp@|playwright-core@|@img\+|fsevents@)/;
// Turbopack traces the whole of apps/web into the standalone (its "unexpected file in NFT list"
// warning), so everything git ignores there is removed from the copy (.env, uploads/, *.pem, ...)
// except the server's own build output and dependency links. tests/ is tracked but dead weight.
const WEB_IGNORED_KEPT = ['.next/', 'node_modules/'];
const WEB_DEV_ONLY = ['tests'];

function run(command, args, { cwd, env = {} }) {
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
}

function buildWeb() {
  run('pnpm', ['--filter', '@canonspec/viewer', 'build'], { cwd: REPO });
  // Each variable is set explicitly: Next never overrides a variable already in the environment,
  // so apps/web/.env cannot leak a base path or realtime URL into the package.
  run('pnpm', ['exec', 'next', 'build'], {
    cwd: WEB,
    env: { CANONSPEC_STANDALONE: '1', NEXT_PUBLIC_REALTIME_URL: 'same-origin', NEXT_PUBLIC_BASE_PATH: '' },
  });
}

function copyApp() {
  cpSync(join(WEB, '.next/standalone'), APP, { recursive: true, verbatimSymlinks: true });
  // The source maps are for the licence notices only (writeThirdPartyNotices).
  cpSync(join(WEB, '.next/static'), join(APP_WEB, '.next/static'), { recursive: true, filter: (path) => !path.endsWith('.map') });
  if (existsSync(join(WEB, 'public'))) cpSync(join(WEB, 'public'), join(APP_WEB, 'public'), { recursive: true });
}

function pruneApp() {
  const ignored = gitIgnoredPaths(REPO, 'apps/web').filter((path) => !WEB_IGNORED_KEPT.includes(path));
  for (const path of [...ignored, ...WEB_DEV_ONLY]) rmSync(join(APP_WEB, path), { recursive: true, force: true });
  const pnpm = join(APP, 'node_modules/.pnpm');
  for (const name of readdirSync(pnpm)) {
    if (NATIVE_PNPM_DIRS.test(name)) rmSync(join(pnpm, name), { recursive: true });
  }
}

function writeExternals() {
  const { links, externals, dropped } = captureLinks(APP, EXTERNAL_PACKAGES);
  if (!EXTERNAL_PACKAGES.every((name) => externals.some((e) => e.package === name))) {
    throw new Error(`expected Turbopack externals for ${EXTERNAL_PACKAGES.join(', ')}, found ${JSON.stringify(externals)}`);
  }
  writeFileSync(join(APP, MANIFEST), `${JSON.stringify({ links, externals }, null, 2)}\n`);
  console.log(`app: ${links.length} links, ${externals.length} externals, ${dropped.length} dropped (${dropped.join(', ')})`);
}

const APP_SERVER = join(APP_WEB, '.next/server');

// Next's per-build Server Actions key must not be shared by every npm install: the launcher
// supplies NEXT_SERVER_ACTIONS_ENCRYPTION_KEY instead. Returns the removed key for checkDist.
function removeActionKey() {
  return stripActionKey(APP_SERVER);
}

// Fails the build when anything secret is left in dist/.
function checkDist(actionKey) {
  assertNoActionKey(APP_SERVER, DIST, actionKey);
  assertNoSecrets(DIST);
  assertThirdPartyNotices(DIST);
}

// Returns the bundle's input paths (esbuild metafile), for the notices.
async function buildRealtime() {
  const { metafile } = await build({
    entryPoints: [join(WEB, 'realtime/server.ts')],
    outfile: join(DIST, 'realtime.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // Bundled CommonJS dependencies (pg, ws) call require() for Node built-ins.
    banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
    logLevel: 'warning',
    metafile: true,
  });
  return Object.keys(metafile.inputs);
}

// After pruneApp: the packages it removes are the CLI's own npm dependencies.
function writeThirdPartyNotices(bundledInputs) {
  const browser = browserInputs(join(WEB, '.next/static'));
  const notices = [...collectNotices({ appDir: APP, sourceRoot: REPO, bundledInputs: [...bundledInputs, ...browser] }), ...fontNotices(browser)];
  writeFileSync(join(DIST, 'THIRD_PARTY_NOTICES'), formatNotices(notices));
  const missing = notices.filter((n) => !n.text).map((n) => `${n.name}@${n.version}`);
  console.log(`notices: ${notices.length} packages${missing.length ? `, no licence text in ${missing.join(', ')}` : ''}`);
}

// The HTML export inlines the viewer's IIFE build. The standalone app has no node_modules copy of
// it (and npm pack would drop a symlink to one), so it ships as a plain file the launcher names in
// CANONSPEC_VIEWER_IIFE (lib/app-env.mjs). buildWeb built it. Returns the npm inputs bundled
// into it, for the notices: Vite writes no metafile, so esbuild resolves the same entry once more
// without writing anything, only to list them.
async function copyViewer() {
  if (!existsSync(VIEWER_IIFE)) {
    throw new Error(`${VIEWER_IIFE} is missing: \`pnpm --filter @canonspec/viewer build\` should have written it`);
  }
  cpSync(VIEWER_IIFE, join(DIST, 'viewer', 'viewer.iife.js'));
  const { metafile } = await build({
    entryPoints: [join(VIEWER, 'src/index.ts')],
    outdir: join(DIST, '.viewer-inputs-unwritten'),
    write: false,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    absWorkingDir: REPO,
    logLevel: 'warning',
    metafile: true,
  });
  return Object.keys(metafile.inputs);
}

function copyMigrations() {
  cpSync(join(WEB, 'prisma/migrations'), join(DIST, 'migrations'), { recursive: true });
}

function copyRenderer() {
  for (const file of ['server.mjs', 'flags.mjs']) {
    cpSync(join(REPO, 'apps/renderer', file), join(DIST, 'renderer', file));
  }
}

function copySkills() {
  cpSync(SKILLS, join(DIST, 'skills'), { recursive: true });
}

// The plugin build writes apps/figma-plugin/dist, which a source checkout serves; put back what
// was there so building the package never leaves a placeholder-origin plugin behind.
function buildFigmaPlugin() {
  const pluginDist = join(PLUGIN, 'dist');
  const saved = join(DIST, '.figma-plugin-dist-saved');
  if (existsSync(pluginDist)) cpSync(pluginDist, saved, { recursive: true });
  try {
    run('node', ['scripts/build.mjs'], { cwd: PLUGIN, env: { FIGMA_PLUGIN_SERVER_URL: PLUGIN_BUILD_ORIGIN } });
    cpSync(pluginDist, join(DIST, 'figma-plugin'), { recursive: true });
  } finally {
    rmSync(pluginDist, { recursive: true, force: true });
    if (existsSync(saved)) {
      cpSync(saved, pluginDist, { recursive: true });
      rmSync(saved, { recursive: true });
    }
  }
}

function writeBuildInfo() {
  const { version } = JSON.parse(readFileSync(join(CLI, 'package.json'), 'utf8'));
  writeFileSync(join(DIST, 'build.json'), `${JSON.stringify({ version, builtAt: new Date().toISOString() }, null, 2)}\n`);
}

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
buildWeb();
copyApp();
pruneApp();
const actionKey = removeActionKey();
writeExternals();
const realtimeInputs = await buildRealtime();
const backupInputs = await bundleBackup(join(DIST, 'backup.mjs'));
const viewerInputs = await copyViewer();
writeThirdPartyNotices([...realtimeInputs, ...backupInputs, ...viewerInputs]);
copyMigrations();
copyRenderer();
copySkills();
buildFigmaPlugin();
writeBuildInfo();
checkDist(actionKey);
console.log(`built ${DIST}`);
