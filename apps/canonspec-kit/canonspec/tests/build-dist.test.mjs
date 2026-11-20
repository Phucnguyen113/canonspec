import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDist } from '../release/build-dist.mjs';
import { loadAddendum, renderAddendumParts } from '../lib/addendum.mjs';

const srcDir = fileURLToPath(new URL('../../', import.meta.url));
const realConfig = JSON.parse(readFileSync(join(srcDir, 'canonspec/kit.config.json'), 'utf8'));
// Tests build against a stand-in distRepo so they never depend on the real one.
const config = { ...realConfig, distRepo: 'https://github.com/acme/canonspec-kit' };
const CREDIT = 'Powered by [superpowers](https://github.com/obra/superpowers) by Jesse Vincent.';

const CANONSPEC_SKILLS = [
  'canonspec-server',
  'canonspec-setup',
  'qa-checklist',
  'qa-run',
  'spec-adopt',
  'spec-audit',
  'spec-authoring',
  'spec-design',
  'spec-drift-guard',
  'spec-driver',
  'spec-grounding',
];
// The skills superpowers v7.0.2 ships (skills/ at tag v7.0.2 of github.com/obra/superpowers).
const SUPERPOWERS_V702_SKILLS = [
  'brainstorming',
  'diagnosing-superpowers',
  'dispatching-parallel-agents',
  'executing-plans',
  'finishing-a-development-branch',
  'receiving-code-review',
  'requesting-code-review',
  'subagent-driven-development',
  'systematic-debugging',
  'test-driven-development',
  'using-git-worktrees',
  'using-superpowers',
  'verification-before-completion',
  'writing-plans',
  'writing-skills',
];
const ROOT = '${CLAUDE_PLUGIN_ROOT}';
const hookEntry = (args) => ({
  type: 'command',
  command: `"${ROOT}/hooks/run-hook.cmd" ${args}`,
  powershell: `& "${ROOT}/hooks/run-hook.cmd" ${args}`,
  shell: 'bash',
  async: false,
});

let out;
let outReminder;
const json = (p, dir = out) => JSON.parse(readFileSync(join(dir, p), 'utf8'));
const parts = renderAddendumParts(loadAddendum(join(srcDir, 'addendum')));

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}
const TEXT_EXT = new Set(['.md', '.json', '.mjs', '.js', '.cmd', '.ps1', '']);
const textFiles = (dir) => [...walk(dir)].filter((f) => TEXT_EXT.has(extname(f)));

before(async () => {
  out = mkdtempSync(join(tmpdir(), 'canonspec-kit-dist-'));
  outReminder = mkdtempSync(join(tmpdir(), 'canonspec-kit-dist-'));
  await buildDist(srcDir, out, config);
  await buildDist(srcDir, outReminder, config, { reminder: true });
});
after(() => {
  rmSync(out, { recursive: true, force: true });
  rmSync(outReminder, { recursive: true, force: true });
});

test('dist has only canonspec-kit skills', () => {
  assert.deepEqual(readdirSync(join(out, 'skills')).sort(), CANONSPEC_SKILLS);
});

test('dist holds the plugin parts and nothing from the upstream copy', () => {
  const expected = [
    '.agents',
    '.claude-plugin',
    '.codex-plugin',
    '.opencode',
    'LICENSE',
    'LICENSE.superpowers',
    'README.md',
    'addendum',
    'canonspec',
    'hooks',
    'package.json',
    'skills',
  ];
  assert.deepEqual(readdirSync(out).sort(), expected.sort());
  assert.deepEqual(readdirSync(join(out, 'canonspec')).sort(), ['bin', 'docs', 'kit.config.json']);
  assert.deepEqual(readdirSync(join(out, 'canonspec/docs')), ['harness-install.md']);
  assert.deepEqual(readdirSync(join(out, 'canonspec/bin')), ['install.mjs']);
  assert.ok(statSync(join(out, 'canonspec/kit.config.json')).isFile());
  assert.deepEqual(readdirSync(join(out, 'addendum')).sort(), readdirSync(join(srcDir, 'addendum')).sort());
});

test('hooks.json has one SessionStart entry per addendum part and a Stop entry', () => {
  assert.ok(parts.length >= 1);
  const hooks = json('hooks/hooks.json').hooks;
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'Stop']);
  assert.deepEqual(hooks.Stop, [
    { hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/spec-update-check.mjs"', timeout: 15 }] },
  ]);
  assert.deepEqual(
    hooks.SessionStart,
    parts.map((_, i) => ({ matcher: 'startup|clear|compact', hooks: [hookEntry(`session-start ${i + 1}`)] })),
  );
  parts.forEach((part, i) => {
    assert.equal(readFileSync(join(out, `hooks/addendum-${i + 1}.md`), 'utf8').trimEnd(), part, `addendum-${i + 1}.md`);
  });
  assert.equal(existsSync(join(out, `hooks/addendum-${parts.length + 1}.md`)), false);
  const expected = ['codex-session-start.mjs', 'hooks.json', 'run-hook.cmd', 'session-start', 'spec-update-check.mjs', ...parts.map((_, i) => `addendum-${i + 1}.md`)];
  assert.deepEqual(readdirSync(join(out, 'hooks')).sort(), expected.sort());
  if (process.platform !== 'win32') {
    for (const f of ['run-hook.cmd', 'session-start']) {
      assert.ok(statSync(join(out, 'hooks', f)).mode & 0o111, `${f} is executable`);
    }
  }
});

test('reminder flag adds the PostToolUse Skill hook', () => {
  const hooks = json('hooks/hooks.json', outReminder).hooks;
  assert.deepEqual(hooks.PostToolUse, [{ matcher: 'Skill', hooks: [hookEntry('skill-reminder')] }]);
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'Stop', 'PostToolUse']);
  assert.equal(hooks.SessionStart.length, parts.length);
  assert.ok(existsSync(join(outReminder, 'hooks/skill-reminder')));
  assert.equal(existsSync(join(out, 'hooks/skill-reminder')), false, 'no reminder script without the flag');
  if (process.platform !== 'win32') assert.ok(statSync(join(outReminder, 'hooks/skill-reminder')).mode & 0o111);
});

test('reminder defaults to kit.config.json addendum.reminder', async () => {
  assert.equal(typeof realConfig.addendum.reminder, 'boolean');
  const dir = mkdtempSync(join(tmpdir(), 'canonspec-kit-dist-'));
  try {
    await buildDist(srcDir, dir, { ...config, addendum: { reminder: true } });
    assert.ok(json('hooks/hooks.json', dir).hooks.PostToolUse);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every canonspec-kit:<name> reference in dist resolves to a dist skill', () => {
  let seen = 0;
  for (const f of textFiles(out)) {
    for (const [, name] of readFileSync(f, 'utf8').matchAll(/\bcanonspec-kit:([a-z][a-z0-9-]*)/g)) {
      seen++;
      assert.ok(existsSync(join(out, 'skills', name, 'SKILL.md')), `${f} names canonspec-kit:${name}, which dist does not ship`);
    }
  }
  assert.ok(seen > 0, 'expected canonspec-kit: references in the skills and addendum');
});

test('every superpowers:<name> reference is a skill present in superpowers v7.0.2', () => {
  let seen = 0;
  for (const f of textFiles(out)) {
    for (const [, name] of readFileSync(f, 'utf8').matchAll(/\bsuperpowers:([a-z][a-z0-9-]*)/g)) {
      seen++;
      assert.ok(SUPERPOWERS_V702_SKILLS.includes(name), `${f} names superpowers:${name}, which superpowers v7.0.2 does not have`);
    }
  }
  assert.ok(seen > 0, 'expected superpowers: references in the addendum');
});

test('LICENSE.superpowers is byte-identical to upstream v7.0.2\'s LICENSE', () => {
  const source = readFileSync(join(srcDir, 'LICENSE.superpowers'));
  assert.match(source.toString('utf8'), /Copyright \(c\) 2025 Jesse Vincent/);
  assert.ok(readFileSync(join(out, 'LICENSE.superpowers')).equals(source));
});

test('LICENSE is byte-identical to source', () => {
  assert.ok(readFileSync(join(out, 'LICENSE')).equals(readFileSync(join(srcDir, 'LICENSE'))));
});

test('Claude plugin manifest names canonspec-kit, Canonspec, the dist repo, no version, no dependencies', () => {
  const p = json('.claude-plugin/plugin.json');
  assert.equal(p.name, config.name);
  assert.equal(p.displayName, config.displayName);
  assert.deepEqual(p.author, { name: 'Canonspec' });
  assert.equal(p.homepage, config.distRepo);
  assert.equal(p.repository, config.distRepo);
  assert.equal(p.license, 'MIT');
  assert.equal(typeof p.description, 'string');
  assert.ok(Array.isArray(p.keywords));
  // No version: Claude Code then versions the plugin by git commit, so every release is new.
  assert.equal('version' in p, false);
  assert.equal('dependencies' in p, false);
});

test('marketplace lists canonspec-kit with source ./', () => {
  const m = json('.claude-plugin/marketplace.json');
  assert.equal(m.name, config.name);
  assert.deepEqual(m.owner, { name: 'Canonspec' });
  assert.equal(m.plugins.length, 1);
  const [p] = m.plugins;
  assert.equal(p.name, config.name);
  assert.equal(p.source, './');
  assert.deepEqual(p.author, { name: 'Canonspec' });
  assert.equal(p.homepage, config.distRepo);
  assert.equal('version' in p, false);
});

test('Codex manifest: canonspec-kit skills only, Canonspec interface', () => {
  const c = json('.codex-plugin/plugin.json');
  assert.equal(c.name, config.name);
  assert.equal(c.version, json('package.json').version);
  assert.equal(c.skills, './skills/');
  assert.deepEqual(c.hooks, {}, 'Codex gets its hook from the installer, not from hooks/hooks.json');
  assert.deepEqual(c.author, { name: 'Canonspec' });
  assert.equal(c.homepage, config.distRepo);
  assert.equal(c.repository, config.distRepo);
  const i = c.interface;
  assert.equal(i.displayName, config.displayName);
  assert.equal(i.developerName, 'Canonspec');
  assert.equal(i.websiteURL, config.distRepo);
  for (const k of ['shortDescription', 'longDescription', 'category']) assert.equal(typeof i[k], 'string', k);
  for (const k of ['composerIcon', 'logo']) {
    if (i[k] !== undefined) assert.ok(existsSync(join(out, i[k])), `${k} points at a file dist ships`);
  }
});

test('no upstream identity in dist manifests', () => {
  for (const f of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.codex-plugin/plugin.json', 'package.json']) {
    const text = readFileSync(join(out, f), 'utf8');
    assert.doesNotMatch(text, /Jesse Vincent|jesse@fsck\.com/, f);
    const j = JSON.parse(text);
    for (const v of [j.name, j.displayName, j.interface?.displayName, ...(j.plugins ?? []).map((p) => p.name)]) {
      if (v !== undefined) assert.doesNotMatch(v, /superpowers/i, f);
    }
  }
});

test('package.json is publishable under the dist name', () => {
  const pkg = json('package.json');
  assert.equal(pkg.name, config.name);
  assert.equal(pkg.version, '0.1.0');
  assert.equal('private' in pkg, false);
  assert.equal('scripts' in pkg, false);
  // OpenCode loads a git-installed plugin through main.
  assert.equal(pkg.main, '.opencode/plugins/canonspec-kit.js');
  assert.equal('pi' in pkg, false);
  assert.deepEqual(pkg.bin, { [config.name]: 'canonspec/bin/install.mjs' });
  assert.equal(pkg.homepage, config.distRepo);
  assert.equal(pkg.repository, config.distRepo);
  assert.deepEqual(pkg.author, { name: 'Canonspec' });
});

test('README carries the credit line and upstream link', () => {
  const readme = readFileSync(join(out, 'README.md'), 'utf8');
  const lines = readme.split('\n');
  assert.equal(lines[0], `# ${config.displayName}`);
  assert.equal(lines[2], CREDIT);
  assert.ok(readme.includes('https://github.com/obra/superpowers'));
});

test('README install line is built from distRepo', () => {
  const readme = readFileSync(join(out, 'README.md'), 'utf8');
  assert.ok(readme.includes('npx github:acme/canonspec-kit'), readme);
  assert.ok(readme.includes(config.distRepo));
  assert.doesNotMatch(readme, /\{\{|<org>/);
  assert.doesNotMatch(readme, /UPSTREAM\.md/);
  const source = readFileSync(join(srcDir, 'canonspec/README.md'), 'utf8');
  // The dist name equals the kit directory name, so check the repo slug, which only kit.config.json holds.
  assert.ok(!source.includes(realConfig.distRepo.replace('https://github.com/', '')), 'the dist repo lives only in kit.config.json');
});

test('placeholder distRepo is refused before anything is written', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonspec-kit-dist-'));
  try {
    await assert.rejects(buildDist(srcDir, join(dir, 'out'), { ...realConfig, distRepo: 'https://github.com/<org>/canonspec-kit' }), /distRepo/);
    assert.equal(existsSync(join(dir, 'out')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// outDir guards
test('outDir inside srcDir is not copied into itself', async () => {
  const inside = join(srcDir, `.tmp-build-${process.pid}`);
  try {
    await buildDist(srcDir, inside, config);
    assert.equal(existsSync(join(inside, basename(inside))), false);
    assert.ok(existsSync(join(inside, 'skills')));
  } finally {
    rmSync(inside, { recursive: true, force: true });
  }
});

test('outDir equal to or an ancestor of srcDir is refused', async () => {
  await assert.rejects(buildDist(srcDir, srcDir, config), /outDir/);
  await assert.rejects(buildDist(srcDir, dirname(srcDir), config), /outDir/);
  assert.ok(existsSync(join(srcDir, 'skills')));
});

test('a non-empty outDir that is not a previous dist is refused and left alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonspec-kit-dist-'));
  try {
    writeFileSync(join(dir, 'keep.txt'), 'mine');
    await assert.rejects(buildDist(srcDir, dir, config), /outDir/);
    assert.deepEqual(readdirSync(dir), ['keep.txt']);
    mkdirSync(join(dir, '.claude-plugin'));
    writeFileSync(join(dir, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'something-else' }));
    await assert.rejects(buildDist(srcDir, dir, config), /outDir/);
    assert.ok(existsSync(join(dir, 'keep.txt')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a previous dist in outDir is cleared before building', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonspec-kit-dist-'));
  try {
    await buildDist(srcDir, dir, config);
    writeFileSync(join(dir, 'stale.txt'), 'old');
    await buildDist(srcDir, dir, config);
    assert.equal(existsSync(join(dir, 'stale.txt')), false);
    assert.ok(existsSync(join(dir, 'skills')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex marketplace at .agents/plugins/marketplace.json lists the plugin at the dist root', () => {
  const m = json('.agents/plugins/marketplace.json');
  assert.deepEqual(m, {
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
  });
});

test('OpenCode plugin ships with the rendered addendum inlined', async () => {
  assert.deepEqual(readdirSync(join(out, '.opencode/plugins')).sort(), ['addendum.generated.js', 'canonspec-kit.js']);
  const mod = await import(pathToFileURL(join(out, '.opencode/plugins/addendum.generated.js')).href);
  assert.equal(mod.ADDENDUM, parts.join('\n\n'));
  assert.ok(!existsSync(join(srcDir, '.opencode/plugins/addendum.generated.js')), 'the source tree never holds the generated file');
});
