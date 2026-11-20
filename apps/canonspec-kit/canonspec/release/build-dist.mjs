#!/usr/bin/env node
// Builds the canonspec-kit distribution: the add-on plugin that installs beside superpowers.
// It copies the plugin parts, renders the Canonspec addendum into hooks/addendum-<n>.md
// (Claude Code's hooks and the installer's Codex hook read these) and into
// .opencode/plugins/addendum.generated.js (the OpenCode plugin), writes hooks/hooks.json
// with one SessionStart entry per part, and writes the Codex marketplace file.
import { cp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAddendum, renderAddendumParts } from '../lib/addendum.mjs';

// Copied as they are, relative to the kit root.
const COPY = [
  'skills',
  'addendum',
  '.claude-plugin',
  '.codex-plugin',
  '.opencode',
  'LICENSE',
  'LICENSE.superpowers',
  'package.json',
  'canonspec/bin/install.mjs',
  'canonspec/kit.config.json',
  // The README links it: install, uninstall and the commands behind them.
  'canonspec/docs/harness-install.md',
];
const SKIP_NAMES = new Set(['.DS_Store', 'node_modules']);
const AUTHOR = { name: 'Canonspec' };
// Same invocation as superpowers' hooks/hooks.json: the polyglot run-hook.cmd runs the extensionless
// bash script on Unix and finds Git Bash on Windows.
const SESSION_MATCHER = 'startup|clear|compact';

function hookCommand(args) {
  const runner = '"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd"';
  return { type: 'command', command: `${runner} ${args}`, powershell: `& ${runner} ${args}`, shell: 'bash', async: false };
}

export function hooksJson(partCount, { reminder }) {
  const hooks = {
    SessionStart: Array.from({ length: partCount }, (_, i) => ({
      matcher: SESSION_MATCHER,
      hooks: [hookCommand(`session-start ${i + 1}`)],
    })),
    Stop: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/spec-update-check.mjs"', timeout: 15 }] }],
  };
  if (reminder) hooks.PostToolUse = [{ matcher: 'Skill', hooks: [hookCommand('skill-reminder')] }];
  return { hooks };
}

// The marketplace Codex reads from the dist root; the plugin is the dist root itself.
export function codexMarketplace(config) {
  return {
    name: config.name,
    interface: { displayName: config.displayName },
    plugins: [
      {
        name: config.name,
        source: { source: 'local', path: './' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Developer Tools',
      },
    ],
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
  const manifest = await readFile(join(out, '.claude-plugin', 'plugin.json'), 'utf8').then(JSON.parse, () => null);
  if (manifest?.name !== config.name) {
    throw new Error(`outDir ${out} is not empty and is not a previous ${config.name} dist; refusing to clear it`);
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
// omitSkills: skills left out of the build, with the addendum routing lines that name them (a
// benchmark control arm; never a release).
export async function buildDist(srcDir, outDir, config, { allowPlaceholder = false, reminder = config.addendum?.reminder ?? false, omitSkills = [] } = {}) {
  const src = resolve(srcDir);
  const out = resolve(outDir);
  if (!allowPlaceholder && config.distRepo.includes('<')) {
    throw new Error(`distRepo in kit.config.json is still a placeholder (${config.distRepo}); set the real distribution repo before releasing`);
  }
  const slug = repoSlug(config.distRepo);
  // Render first: an addendum over the size budget fails the build before outDir is touched.
  const addendum = loadAddendum(join(src, 'addendum'));
  if (omitSkills.length) {
    addendum.routing = addendum.routing.split('\n').filter((l) => !omitSkills.some((s) => l.includes(`canonspec-kit:${s}`))).join('\n');
  }
  const parts = renderAddendumParts(addendum);
  await prepareOutDir(src, out, config);
  await mkdir(out, { recursive: true });

  for (const rel of COPY) {
    const from = join(src, rel);
    await copy(from, join(out, rel));
  }
  for (const s of omitSkills) await rm(join(out, 'skills', s), { recursive: true, force: true });

  // hooks/: the scripts, the rendered addendum parts and the generated hooks.json.
  // codex-session-start.mjs is not in hooks.json: the installer copies it out for Codex.
  const scripts = ['run-hook.cmd', 'session-start', 'codex-session-start.mjs', 'spec-update-check.mjs', ...(reminder ? ['skill-reminder'] : [])];
  await mkdir(join(out, 'hooks'), { recursive: true });
  for (const s of scripts) await cp(join(src, 'hooks', s), join(out, 'hooks', s));
  for (const [i, part] of parts.entries()) await writeFile(join(out, 'hooks', `addendum-${i + 1}.md`), `${part}\n`);
  await writeFile(join(out, 'hooks', 'hooks.json'), JSON.stringify(hooksJson(parts.length, { reminder }), null, 2) + '\n');

  // OpenCode: the plugin has no dependencies, so the rendered addendum is inlined next to it.
  await writeFile(
    join(out, '.opencode', 'plugins', 'addendum.generated.js'),
    `// Generated by canonspec/release/build-dist.mjs from addendum/. Do not edit.\nexport const ADDENDUM = ${JSON.stringify(parts.join('\n\n'))};\n`,
  );

  // Codex: `codex plugin marketplace add <repo>` reads .agents/plugins/marketplace.json.
  await mkdir(join(out, '.agents', 'plugins'), { recursive: true });
  await writeFile(join(out, '.agents', 'plugins', 'marketplace.json'), JSON.stringify(codexMarketplace(config), null, 2) + '\n');

  // README from canonspec/README.md; the distribution repo comes from the config.
  const readme = await readFile(join(src, 'canonspec', 'README.md'), 'utf8');
  await writeFile(
    join(out, 'README.md'),
    readme.replaceAll('{{distRepoSlug}}', slug).replaceAll('{{distRepo}}', config.distRepo),
  );

  const brand = (o) => {
    o.name = config.name;
    o.author = { ...AUTHOR };
    o.homepage = config.distRepo;
    o.repository = config.distRepo;
  };
  const pkg = JSON.parse(await readFile(join(src, 'package.json'), 'utf8'));
  // No version in the Claude manifests: without one Claude Code versions the plugin by git commit,
  // so every release counts as new.
  await patchJson(join(out, '.claude-plugin/plugin.json'), (j) => {
    brand(j);
    j.displayName = config.displayName;
    delete j.version;
  });
  await patchJson(join(out, '.claude-plugin/marketplace.json'), (j) => {
    j.name = config.name;
    j.owner = { ...AUTHOR };
    for (const p of j.plugins) {
      brand(p);
      delete p.version;
    }
  });
  await patchJson(join(out, '.codex-plugin/plugin.json'), (j) => {
    brand(j);
    j.version = pkg.version;
    const i = (j.interface ??= {});
    i.displayName = config.displayName;
    i.developerName = AUTHOR.name;
    i.websiteURL = config.distRepo;
  });
  await patchJson(join(out, 'package.json'), (j) => {
    brand(j);
    delete j.private;
    delete j.scripts;
    // OpenCode installs the dist as a git package and loads its main.
    j.main = '.opencode/plugins/canonspec-kit.js';
    j.bin = { [config.name]: 'canonspec/bin/install.mjs' };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kitRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const config = JSON.parse(await readFile(join(kitRoot, 'canonspec/kit.config.json'), 'utf8'));
  await buildDist(kitRoot, resolve(process.argv[2] ?? join(kitRoot, 'dist')), config);
}
