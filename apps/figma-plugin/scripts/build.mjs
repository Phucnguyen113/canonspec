// Builds the plugin into dist/: code.js (main thread), ui.html (iframe -- Figma loads the UI from
// one HTML string, so the JS and CSS are inlined), manifest.json (network allowlist from the env),
// version.json (version + build id, read by the web app to offer the download and flag old builds).
//   FIGMA_PLUGIN_SERVER_URL  server the plugin talks to by default, including any base path,
//                            e.g. https://example.com/screen-spec (default http://localhost:3000)
import { context } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { BUILD_ID_PLACEHOLDER, computeBuildId, stampBuildId } from './build-info.mjs';

const watch = process.argv.includes('--watch');
const serverUrl = (process.env.FIGMA_PLUGIN_SERVER_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const origin = new URL(serverUrl).origin;
const { version } = JSON.parse(await readFile('package.json', 'utf8'));

await mkdir('dist', { recursive: true });

async function uiHtml(js) {
  const [template, css] = await Promise.all([readFile('src/ui.html', 'utf8'), readFile('src/ui.css', 'utf8')]);
  const safeJs = js.replace(/<\/script/gi, '<\\/script');
  return template.replace('/*__CSS__*/', () => css).replace('/*__JS__*/', () => safeJs);
}

async function manifestJson() {
  const manifest = JSON.parse(await readFile('manifest.template.json', 'utf8'));
  manifest.networkAccess.allowedDomains = [origin];
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

// Latest bundle per entry. dist/ is written only once both exist, so the build id always covers a
// code.js and ui.html that belong together.
const bundles = { code: null, ui: null };

async function writeDist() {
  if (bundles.code === null || bundles.ui === null) return;
  const [ui, manifest] = await Promise.all([uiHtml(bundles.ui), manifestJson()]);
  const buildId = computeBuildId([bundles.code, ui, manifest]);
  const info = { version, buildId, builtAt: new Date().toISOString() };
  await Promise.all([
    writeFile('dist/code.js', stampBuildId(bundles.code, buildId)),
    writeFile('dist/ui.html', stampBuildId(ui, buildId)),
    writeFile('dist/manifest.json', manifest),
    writeFile('dist/version.json', `${JSON.stringify(info, null, 2)}\n`),
  ]);
  console.log(`Screen-spec ${version} (${buildId}) -> ${serverUrl}`);
}

function collect(name) {
  return {
    name: `collect-${name}`,
    setup(build) {
      build.onEnd(async (result) => {
        if (result.errors.length > 0) return;
        bundles[name] = result.outputFiles[0].text;
        await writeDist();
      });
    },
  };
}

const common = {
  bundle: true,
  target: 'es2017',
  format: 'iife',
  logLevel: 'info',
  write: false,
  define: {
    __DEFAULT_SERVER__: JSON.stringify(serverUrl),
    __PLUGIN_VERSION__: JSON.stringify(version),
    __PLUGIN_BUILD_ID__: JSON.stringify(BUILD_ID_PLACEHOLDER),
  },
};

const code = await context({ ...common, entryPoints: ['src/code.ts'], outfile: 'dist/code.js', plugins: [collect('code')] });
const ui = await context({ ...common, entryPoints: ['src/ui.ts'], outfile: 'dist/ui.js', plugins: [collect('ui')] });

if (watch) {
  await Promise.all([code.watch(), ui.watch()]);
} else {
  await Promise.all([code.rebuild(), ui.rebuild()]);
  await Promise.all([code.dispose(), ui.dispose()]);
}
