#!/usr/bin/env node
// Builds the canonspec-kit distribution: the `canonspec` plugin (standalone, for BrSE and QA) and the
// `canonspec-dev` add-on plugin (which installs beside superpowers), in one marketplace.
// Layout: plugins/<name>/ per plugin, the root Claude and Codex marketplace files, the OpenCode
// package and plugin, and the installer. Each plugin gets its own rendered parts in
// hooks/addendum-<n>.md (Claude Code's hooks and the installer's Codex hooks read these) and
// hooks/hooks.json with one SessionStart entry per part: canonspec the core routing (one part) and
// the project brief (hooks/session-brief.mjs), canonspec-dev the dev addendum (plus its Stop hook). The OpenCode plugin gets both inlined in
// .opencode/plugins/addendum.generated.js.
import { cp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAddendum, loadCoreRouting, renderAddendumParts, renderCoreParts } from '../lib/addendum.mjs';
import { PLUGINS, MARKETPLACE, pluginDir, pluginOf } from '../lib/layout.mjs';

// Copied as they are into the dist root, relative to the kit root.
const COPY = [
  '.opencode',
  'LICENSE',
  'LICENSE.superpowers',
  'package.json',
  'canonspec/bin/install.mjs',
  'canonspec/kit.config.json',
  // The README links it: install, uninstall and the commands behind them.
  'canonspec/docs/harness-install.md',
];
// Copied as they are into plugins/<name>/.
const PLUGIN_COPY = { canonspec: ['skills', '.claude-plugin', '.codex-plugin'], 'canonspec-dev': ['skills', 'addendum', '.claude-plugin', '.codex-plugin'] };
// The shared SessionStart scripts live in hooks/ of the kit; the build copies them into each plugin that injects.
const SHARED_HOOKS = ['run-hook.cmd', 'session-start', 'codex-session-start.mjs'];
// The canonspec plugin's own: `canonspec brief --quiet` at session start (Claude Code and Codex).
const CORE_HOOKS = ['session-brief.mjs'];
const SKIP_NAMES = new Set(['.DS_Store', 'node_modules']);
const AUTHOR = { name: 'Canonspec' };
// Same invocation as superpowers' hooks/hooks.json: the polyglot run-hook.cmd runs the extensionless
// bash script on Unix and finds Git Bash on Windows.
const SESSION_MATCHER = 'startup|clear|compact';

function hookCommand(args) {
  const runner = '"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd"';
  return { type: 'command', command: `${runner} ${args}`, powershell: `& ${runner} ${args}`, shell: 'bash', async: false };
}

const sessionStart = (partCount) =>
  Array.from({ length: partCount }, (_, i) => ({ matcher: SESSION_MATCHER, hooks: [hookCommand(`session-start ${i + 1}`)] }));

// canonspec: the core routing at session start, then the project brief. A Node script, unlike the
// routing parts: it runs the CLI, and must fail silently (session-brief.mjs) within its timeout.
const BRIEF = { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/session-brief.mjs"', timeout: 15 };

export function coreHooksJson(partCount) {
  return { hooks: { SessionStart: [...sessionStart(partCount), { matcher: SESSION_MATCHER, hooks: [BRIEF] }] } };
}

// canonspec-dev: the addendum parts, the Stop spec-update check, and optionally the Skill reminder.
// The same script runs on a resume (it records the resume time) and at Stop.
const SPEC_CHECK = { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/spec-update-check.mjs"', timeout: 15 };

export function hooksJson(partCount, { reminder }) {
  const hooks = {
    SessionStart: [...sessionStart(partCount), { matcher: 'resume', hooks: [SPEC_CHECK] }],
    Stop: [{ hooks: [SPEC_CHECK] }],
  };
  if (reminder) hooks.PostToolUse = [{ matcher: 'Skill', hooks: [hookCommand('skill-reminder')] }];
  return { hooks };
}

// The marketplace Codex reads from the dist root; each plugin sits under plugins/.
export function codexMarketplace(config, plugins = Object.keys(PLUGINS)) {
  return {
    name: config.name,
    interface: { displayName: config.displayName },
    plugins: plugins.map((name) => ({
      name,
      source: { source: 'local', path: `./plugins/${name}` },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Developer Tools',
    })),
  };
}

// Owner/name of a GitHub distRepo URL, for `npx github:<owner>/<name>`.
function repoSlug(url) {
  const m = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(url);
  if (!m) throw new Error(`distRepo must be https://github.com/<owner>/<name>, got ${url}`);
  return m[1];
}

// Refuses an outDir that would wipe or swallow the source, or that holds something other than
// a previous dist; clears a previous dist so stale files do not ship.
async function prepareOutDir(src, out, config) {
  if (out === src || src.startsWith(out + sep)) {
    throw new Error(`outDir ${out} must not be the source directory or one of its ancestors`);
  }
  const entries = await readdir(out).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  if (entries.length === 0) return;
  const marketplace = await readFile(join(out, '.claude-plugin', 'marketplace.json'), 'utf8').then(JSON.parse, () => null);
  if (marketplace?.name !== MARKETPLACE) {
    throw new Error(`outDir ${out} is not empty and is not a previous ${MARKETPLACE} dist; refusing to clear it`);
  }
  await rm(out, { recursive: true, force: true });
}

async function patchJson(file, patch) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  patch(data);
  await writeFile(file, JSON.stringify(data, null, 2) + '\n');
}

const copy = (from, to) => cp(from, to, { recursive: true, filter: (p) => !SKIP_NAMES.has(basename(p)) });

// allowPlaceholder: local builds (evals) may use a provisional `<org>` distRepo; releases may not.
// reminder: also ship the PostToolUse Skill reminder hook (benchmark arm AB).
// omitSkills: skills left out of the build, with the core and dev routing lines that name them (a
// benchmark control arm; never a release).
// plugins: which plugins to build (a benchmark arm may want the core alone).
export async function buildDist(
  srcDir,
  outDir,
  config,
  { allowPlaceholder = false, reminder = config.addendum?.reminder ?? false, omitSkills = [], plugins = Object.keys(PLUGINS) } = {},
) {
  const src = resolve(srcDir);
  const out = resolve(outDir);
  if (!allowPlaceholder && config.distRepo.includes('<')) {
    throw new Error(`distRepo in kit.config.json is still a placeholder (${config.distRepo}); set the real distribution repo before releasing`);
  }
  for (const name of plugins) pluginDir(src, name); // throws on an unknown plugin
  const slug = repoSlug(config.distRepo);
  // Render first: an addendum over the size budget fails the build before outDir is touched.
  const omitRoutes = (routing) => routing.split('\n').filter((l) => !omitSkills.some((s) => l.includes(`${pluginOf(s)}:${s}`))).join('\n');
  const addendum = loadAddendum(join(pluginDir(src, 'canonspec-dev'), 'addendum'));
  addendum.routing = omitRoutes(addendum.routing);
  const parts = { canonspec: renderCoreParts(omitRoutes(loadCoreRouting(join(pluginDir(src, 'canonspec'), 'addendum')))), 'canonspec-dev': renderAddendumParts(addendum) };
  await prepareOutDir(src, out, config);
  await mkdir(out, { recursive: true });

  for (const rel of COPY) await copy(join(src, rel), join(out, rel));

  const pkg = JSON.parse(await readFile(join(src, 'package.json'), 'utf8'));
  const brand = (o) => {
    o.author = { ...AUTHOR };
    o.homepage = config.distRepo;
    o.repository = config.distRepo;
  };

  for (const name of plugins) {
    const from = pluginDir(src, name);
    const to = join(out, 'plugins', name);
    for (const rel of PLUGIN_COPY[name]) await copy(join(from, rel), join(to, rel));
    for (const s of omitSkills) await rm(join(to, 'skills', s), { recursive: true, force: true });

    // No version in the Claude manifests: without one Claude Code versions the plugin by git commit,
    // so every release counts as new.
    await patchJson(join(to, '.claude-plugin/plugin.json'), (j) => {
      brand(j);
      delete j.version;
    });
    await patchJson(join(to, '.codex-plugin/plugin.json'), (j) => {
      brand(j);
      j.version = pkg.version;
      const i = (j.interface ??= {});
      i.developerName = AUTHOR.name;
      i.websiteURL = config.distRepo;
    });

    // hooks/: the shared scripts, this plugin's rendered parts and the generated hooks.json.
    // codex-session-start.mjs is not in hooks.json: the installer copies it out for Codex.
    await mkdir(join(to, 'hooks'), { recursive: true });
    for (const s of SHARED_HOOKS) await cp(join(src, 'hooks', s), join(to, 'hooks', s));
    for (const [i, part] of parts[name].entries()) await writeFile(join(to, 'hooks', `addendum-${i + 1}.md`), `${part}\n`);
    if (name === 'canonspec') {
      // The skills read cliVersion from here (`../../kit.config.json`): the plugin is cached alone, without the kit root.
      await cp(join(src, 'canonspec', 'kit.config.json'), join(to, 'kit.config.json'));
      for (const h of CORE_HOOKS) await cp(join(src, 'hooks', h), join(to, 'hooks', h));
      await writeFile(join(to, 'hooks', 'hooks.json'), JSON.stringify(coreHooksJson(parts[name].length), null, 2) + '\n');
      continue;
    }
    for (const s of ['spec-update-check.mjs', ...(reminder ? ['skill-reminder'] : [])]) await cp(join(from, 'hooks', s), join(to, 'hooks', s));
    await writeFile(join(to, 'hooks', 'hooks.json'), JSON.stringify(hooksJson(parts[name].length, { reminder }), null, 2) + '\n');
  }

  // OpenCode: the plugin has no dependencies, so the rendered parts are inlined next to it; a plugin
  // left out of the build has none.
  const inlined = (name) => JSON.stringify(plugins.includes(name) ? parts[name].join('\n\n') : null);
  await writeFile(
    join(out, '.opencode', 'plugins', 'addendum.generated.js'),
    `// Generated by canonspec/release/build-dist.mjs from plugins/canonspec/addendum/ and plugins/canonspec-dev/addendum/. Do not edit.\nexport const CORE_ADDENDUM = ${inlined('canonspec')};\nexport const DEV_ADDENDUM = ${inlined('canonspec-dev')};\n`,
  );

  // Codex: `codex plugin marketplace add <repo>` reads .agents/plugins/marketplace.json.
  await mkdir(join(out, '.agents', 'plugins'), { recursive: true });
  await writeFile(join(out, '.agents', 'plugins', 'marketplace.json'), JSON.stringify(codexMarketplace(config, plugins), null, 2) + '\n');

  // README from canonspec/README.md; the distribution repo comes from the config.
  const readme = await readFile(join(src, 'canonspec', 'README.md'), 'utf8');
  await writeFile(
    join(out, 'README.md'),
    readme.replaceAll('{{distRepoSlug}}', slug).replaceAll('{{distRepo}}', config.distRepo),
  );

  await copy(join(src, '.claude-plugin/marketplace.json'), join(out, '.claude-plugin/marketplace.json'));
  await patchJson(join(out, '.claude-plugin/marketplace.json'), (j) => {
    j.name = MARKETPLACE;
    j.owner = { ...AUTHOR };
    j.plugins = j.plugins.filter((p) => plugins.includes(p.name));
    for (const p of j.plugins) {
      brand(p);
      delete p.version;
    }
  });
  await patchJson(join(out, 'package.json'), (j) => {
    brand(j);
    j.name = 'canonspec';
    delete j.private;
    delete j.scripts;
    // OpenCode installs the dist as a git package and loads its main.
    j.main = '.opencode/plugins/canonspec.js';
    j.bin = { [config.name]: 'canonspec/bin/install.mjs' };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kitRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const config = JSON.parse(await readFile(join(kitRoot, 'canonspec/kit.config.json'), 'utf8'));
  await buildDist(kitRoot, resolve(process.argv[2] ?? join(kitRoot, 'dist')), config);
}
