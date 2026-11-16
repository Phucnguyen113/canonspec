import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist, creditDescription } from '../release/build-dist.mjs';

const srcDir = fileURLToPath(new URL('../../', import.meta.url));
const realConfig = JSON.parse(readFileSync(join(srcDir, 'canonspec/kit.config.json'), 'utf8'));
// kit.config.json keeps a placeholder distRepo until the real repo exists; releases refuse it.
const config = { ...realConfig, distRepo: 'https://github.com/acme/canonspec-kit' };
const CREDIT = 'Powered by [superpowers](https://github.com/obra/superpowers) by Jesse Vincent.';
let out;
const json = (p) => JSON.parse(readFileSync(join(out, p), 'utf8'));

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

before(async () => {
  out = mkdtempSync(join(tmpdir(), 'canonspec-kit-dist-'));
  await buildDist(srcDir, out, config);
});
after(() => rmSync(out, { recursive: true, force: true }));

test('no superpowers: skill prefix remains under skills, hooks, .opencode', () => {
  for (const d of ['skills', 'hooks', '.opencode']) {
    for (const f of walk(join(out, d))) {
      const text = readFileSync(f, 'utf8');
      assert.doesNotMatch(text, /\bsuperpowers:(?=[a-z]|\\?`)/, f);
    }
  }
  assert.match(
    readFileSync(join(out, 'skills/writing-plans/SKILL.md'), 'utf8'),
    /canonspec-kit:subagent-driven-development/,
  );
});

const SUFFIX = ' Powered by superpowers (github.com/obra/superpowers).';
const manifests = [
  ['.claude-plugin/plugin.json', (j) => [j]],
  ['.codex-plugin/plugin.json', (j) => [j]],
  ['.claude-plugin/marketplace.json', (j) => j.plugins],
  ['.agents/plugins/marketplace.json', (j) => j.plugins],
];

for (const [file, pick] of manifests) {
  test(`${file} is renamed and rebranded`, () => {
    const entries = pick(json(file));
    assert.ok(entries.length > 0);
    for (const e of entries) {
      assert.equal(e.name, config.name);
    }
  });
}

test('branding fields in plugin manifests and marketplace entries', () => {
  for (const [file, pick] of manifests) {
    for (const e of pick(json(file))) {
      assert.deepEqual(e.author, { name: 'Canonspec' }, file);
      assert.equal(e.homepage, config.distRepo, file);
      assert.equal(e.repository, config.distRepo, file);
      assert.ok(e.description.endsWith(SUFFIX.trim()), file);
      assert.equal(e.description.split(SUFFIX.trim()).length, 2, file);
    }
  }
});

test('no upstream identity in dist manifest names or authorship', () => {
  const files = [...manifests.map(([f]) => f), 'package.json'];
  const all = files.map((f) => [f, json(f)]);
  for (const [f, j] of all) {
    for (const v of [j.name, j.interface?.displayName]) {
      if (v !== undefined) assert.doesNotMatch(v, /uperpowers/i, f);
    }
    for (const v of [j.author?.name, j.owner?.name, j.interface?.developerName]) {
      if (v !== undefined) assert.notEqual(v, 'Jesse Vincent', f);
    }
    for (const e of j.plugins ?? []) assert.notEqual(e.author?.name, 'Jesse Vincent', f);
  }
  assert.equal(json('.claude-plugin/marketplace.json').name, config.name);
  assert.deepEqual(json('.claude-plugin/marketplace.json').owner, { name: 'Canonspec' });
  assert.equal(json('.agents/plugins/marketplace.json').name, config.name);
  assert.equal(json('.agents/plugins/marketplace.json').interface.displayName, config.displayName);
  const i = json('.codex-plugin/plugin.json').interface;
  assert.equal(i.displayName, config.displayName);
  assert.equal(i.developerName, 'Canonspec');
  assert.equal(i.websiteURL, config.distRepo);
  assert.doesNotMatch(i.shortDescription + i.longDescription, /Superpowers/);
  assert.ok(i.longDescription.endsWith(SUFFIX.trim()));
});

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

test('package.json is publishable under the dist name', () => {
  const pkg = json('package.json');
  assert.equal(pkg.name, config.name);
  assert.equal('private' in pkg, false);
  assert.deepEqual(pkg.bin, { [config.name]: 'canonspec/bin/install.mjs' });
  assert.equal(pkg.homepage, config.distRepo);
  assert.equal(pkg.repository, config.distRepo);
  assert.deepEqual(pkg.author, { name: 'Canonspec' });
  assert.ok(pkg.description.endsWith(SUFFIX));
});

test('LICENSE is byte-identical to source', () => {
  assert.ok(readFileSync(join(out, 'LICENSE')).equals(readFileSync(join(srcDir, 'LICENSE'))));
});

test('README carries the credit line and upstream link', () => {
  const readme = readFileSync(join(out, 'README.md'), 'utf8');
  const lines = readme.split('\n');
  assert.equal(lines[0], `# ${config.displayName}`);
  assert.equal(lines[2], CREDIT);
  assert.ok(readme.includes(CREDIT));
  assert.ok(readme.includes('https://github.com/obra/superpowers'));
});

test('dist, node_modules, canonspec/tests and canonspec/evals are not copied', () => {
  assert.equal(existsSync(join(out, 'dist')), false);
  assert.equal(existsSync(join(out, 'node_modules')), false);
  assert.equal(existsSync(join(out, 'canonspec/tests')), false);
  assert.equal(existsSync(join(out, 'canonspec/evals')), false);
  assert.ok(statSync(join(out, 'canonspec/kit.config.json')).isFile());
});

test('backticked superpowers: prefix in the OpenCode plugin is renamed', () => {
  const text = readFileSync(join(out, '.opencode/plugins/superpowers.js'), 'utf8');
  assert.doesNotMatch(text, /superpowers:\\?`/);
  assert.match(text, new RegExp(`${config.name}:\\\\\``));
});

test('README install line is built from distRepo', () => {
  const readme = readFileSync(join(out, 'README.md'), 'utf8');
  assert.ok(readme.includes('npx github:acme/canonspec-kit'), readme);
  assert.ok(readme.includes(config.distRepo));
  assert.doesNotMatch(readme, /\{\{|<org>/);
  const source = readFileSync(join(srcDir, 'canonspec/README.md'), 'utf8');
  // The dist name equals the kit directory name now, so check the repo slug, which only kit.config.json holds.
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

test('credit suffix is separated by a sentence end', () => {
  const S = SUFFIX.trim();
  assert.equal(creditDescription('Does things'), `Does things. ${S}`);
  assert.equal(creditDescription('Does things.'), `Does things. ${S}`);
  assert.equal(creditDescription('Does things!  '), `Does things! ${S}`);
  assert.equal(creditDescription(''), S);
  assert.equal(creditDescription(`Does things. ${S}`), `Does things. ${S}`);
});

test('Claude manifests carry no version, so each commit is a new plugin version', () => {
  assert.equal(json('.claude-plugin/plugin.json').version, undefined);
  for (const p of json('.claude-plugin/marketplace.json').plugins) assert.equal(p.version, undefined);
});
