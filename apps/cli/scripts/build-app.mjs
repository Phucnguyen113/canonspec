// Builds everything the screen-spec package runs into apps/cli/dist/, so users never build:
//   app/               Next standalone server of apps/web (+ .next/static, public/), externals.json
//   realtime.mjs       apps/web/realtime/server.ts bundled
//   migrations/        apps/web/prisma/migrations
//   renderer/          apps/renderer server.mjs + flags.mjs
//   figma-plugin/      plugin dist built for the placeholder origin the local server rewrites
//   build.json         { version, builtAt }
// Run with `pnpm --filter screen-spec build`. Nothing platform-specific may stay in dist/: the
// release builds once on Linux and the tarball installs on macOS and Linux.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { captureLinks, MANIFEST } from '../lib/externals.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = join(CLI, '../..');
const WEB = join(REPO, 'apps/web');
const PLUGIN = join(REPO, 'apps/figma-plugin');
const DIST = join(CLI, 'dist');
const APP = join(DIST, 'app');
const APP_WEB = join(APP, 'apps/web');

const PLUGIN_BUILD_ORIGIN = 'http://screen-spec-origin.invalid';
// Native packages the launcher links to the copies npm installed beside the CLI.
const EXTERNAL_PACKAGES = ['sharp', 'playwright-core'];
// Traced packages removed from app/node_modules/.pnpm: the externals above, their platform
// binaries, and fsevents (macOS-only, never loaded in production).
const NATIVE_PNPM_DIRS = /^(sharp@|playwright-core@|@img\+|fsevents@)/;
// Copied into the standalone because Turbopack traces apps/web broadly; never shipped. .env holds
// the developer's secrets, uploads/ their data.
const WEB_DEV_ONLY = ['.env', 'uploads', 'tests', 'tsconfig.tsbuildinfo'];

function run(command, args, { cwd, env = {} }) {
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
}

function buildWeb() {
  run('pnpm', ['--filter', '@screen-spec/viewer', 'build'], { cwd: REPO });
  // Each variable is set explicitly: Next never overrides a variable already in the environment,
  // so apps/web/.env cannot leak a base path or realtime URL into the package.
  run('pnpm', ['exec', 'next', 'build'], {
    cwd: WEB,
    env: { SCREEN_SPEC_STANDALONE: '1', NEXT_PUBLIC_REALTIME_URL: 'same-origin', NEXT_PUBLIC_BASE_PATH: '' },
  });
}

function copyApp() {
  cpSync(join(WEB, '.next/standalone'), APP, { recursive: true, verbatimSymlinks: true });
  cpSync(join(WEB, '.next/static'), join(APP_WEB, '.next/static'), { recursive: true });
  if (existsSync(join(WEB, 'public'))) cpSync(join(WEB, 'public'), join(APP_WEB, 'public'), { recursive: true });
}

function pruneApp() {
  for (const name of readdirSync(APP_WEB)) {
    if (WEB_DEV_ONLY.includes(name) || name.startsWith('.env.')) rmSync(join(APP_WEB, name), { recursive: true });
  }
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

async function buildRealtime() {
  await build({
    entryPoints: [join(WEB, 'realtime/server.ts')],
    outfile: join(DIST, 'realtime.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // Bundled CommonJS dependencies (pg, ws) call require() for Node built-ins.
    banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
    logLevel: 'warning',
  });
}

function copyMigrations() {
  cpSync(join(WEB, 'prisma/migrations'), join(DIST, 'migrations'), { recursive: true });
}

function copyRenderer() {
  for (const file of ['server.mjs', 'flags.mjs']) {
    cpSync(join(REPO, 'apps/renderer', file), join(DIST, 'renderer', file));
  }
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
writeExternals();
await buildRealtime();
copyMigrations();
copyRenderer();
buildFigmaPlugin();
writeBuildInfo();
console.log(`built ${DIST}`);
