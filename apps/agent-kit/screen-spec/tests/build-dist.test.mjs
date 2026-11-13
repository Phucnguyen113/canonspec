import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from '../release/build-dist.mjs';

const srcDir = fileURLToPath(new URL('../../', import.meta.url));
const config = JSON.parse(readFileSync(join(srcDir, 'screen-spec/kit.config.json'), 'utf8'));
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
  out = mkdtempSync(join(tmpdir(), 'agent-kit-dist-'));
  await buildDist(srcDir, out, config);
});
after(() => rmSync(out, { recursive: true, force: true }));

test('no superpowers: skill prefix remains under skills, hooks, .opencode', () => {
  for (const d of ['skills', 'hooks', '.opencode']) {
    for (const f of walk(join(out, d))) {
      const text = readFileSync(f, 'utf8');
      assert.doesNotMatch(text, /\bsuperpowers:(?=[a-z])/, f);
    }
  }
  assert.match(
    readFileSync(join(out, 'skills/writing-plans/SKILL.md'), 'utf8'),
    /screen-spec-agent:subagent-driven-development/,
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
      assert.deepEqual(e.author, { name: 'Screen-spec' }, file);
      assert.equal(e.homepage, config.distRepo, file);
      assert.equal(e.repository, config.distRepo, file);
      assert.ok(e.description.endsWith(SUFFIX), file);
      assert.equal(e.description.split(SUFFIX).length, 2, file);
    }
  }
});

test('package.json is publishable under the dist name', () => {
  const pkg = json('package.json');
  assert.equal(pkg.name, config.name);
  assert.equal('private' in pkg, false);
  assert.deepEqual(pkg.bin, { [config.name]: 'screen-spec/bin/install.mjs' });
  assert.equal(pkg.homepage, config.distRepo);
  assert.equal(pkg.repository, config.distRepo);
  assert.deepEqual(pkg.author, { name: 'Screen-spec' });
  assert.ok(pkg.description.endsWith(SUFFIX));
});

test('LICENSE is byte-identical to source', () => {
  assert.ok(readFileSync(join(out, 'LICENSE')).equals(readFileSync(join(srcDir, 'LICENSE'))));
});

test('README carries the credit line and upstream link', () => {
  const readme = readFileSync(join(out, 'README.md'), 'utf8');
  assert.ok(readme.includes(CREDIT));
  assert.ok(readme.includes('https://github.com/obra/superpowers'));
});

test('dist, node_modules and screen-spec/tests are not copied', () => {
  assert.equal(existsSync(join(out, 'dist')), false);
  assert.equal(existsSync(join(out, 'node_modules')), false);
  assert.equal(existsSync(join(out, 'screen-spec/tests')), false);
  assert.ok(statSync(join(out, 'screen-spec/kit.config.json')).isFile());
});
