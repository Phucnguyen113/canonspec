// The OpenCode plugin (.opencode/plugins/canonspec.js), loaded from a built dist the way
// OpenCode loads it, with fake V1 and V2 hosts. No OpenCode process, no model call.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDist } from '../release/build-dist.mjs';
import { loadAddendum, renderAddendumParts } from '../lib/addendum.mjs';
import { pluginOf } from '../lib/layout.mjs';

const srcDir = fileURLToPath(new URL('../../', import.meta.url));
const realConfig = JSON.parse(readFileSync(join(srcDir, 'canonspec/kit.config.json'), 'utf8'));
const config = { ...realConfig, distRepo: 'https://github.com/acme/canonspec-kit' };
const ADDENDUM = renderAddendumParts(loadAddendum(join(srcDir, 'plugins/canonspec-dev/addendum'))).join('\n\n');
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

let dist;
let root;
let generation = 0;
// Both plugins' skill dirs, in the order the plugin registers them.
const SKILL_DIRS = (root) => ['canonspec', 'canonspec-dev'].map((n) => join(root, 'plugins', n, 'skills'));
const load = async (file) => import(`${pathToFileURL(file).href}?t=${++generation}`);
const distPlugin = () => load(join(dist, '.opencode/plugins/canonspec.js'));

/** Create files under root. Keys ending in "/" are dirs. Returns the absolute path of `at`. */
function tree(entries, at) {
  const base = mkdtempSync(join(root, 'repo-'));
  for (const [rel, content] of Object.entries(entries)) {
    const p = join(base, rel);
    if (rel.endsWith('/')) mkdirSync(p, { recursive: true });
    else {
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, content);
    }
  }
  return join(base, at);
}

before(async () => {
  // Real path: Node resolves symlinks (macOS /var -> /private/var) in a module's own URL.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'canonspec-kit-opencode-')));
  dist = join(root, 'dist');
  await buildDist(srcDir, dist, config);
});
after(() => rmSync(root, { recursive: true, force: true }));

const v1Message = (sessionID, text = 'hello') => ({ info: { role: 'user', sessionID }, parts: [{ type: 'text', text }] });
const v2Message = (text = 'hello') => ({ role: 'user', content: [{ type: 'text', text }] });
const texts = (parts) => parts.filter((p) => p.type === 'text').map((p) => p.text);

// V1: SDK-envelope session lookups; V2: plain session records.
function v1Host(sessions = {}) {
  return { session: { get: async ({ path: { id } }) => ({ data: { id, ...sessions[id] } }) } };
}

async function v2Host(mod, sessions = {}, extra = {}) {
  const added = [];
  const hooks = {};
  await mod.default.setup({
    skill: { transform: async (fn) => fn({ add: (s) => added.push(s) }) },
    session: {
      get: async ({ sessionID }) => ({ id: sessionID, ...sessions[sessionID] }),
      hook: async (name, cb) => {
        hooks[name] = cb;
      },
    },
    ...extra,
  });
  return { added, hooks };
}

test('dist ships the plugin, its generated addendum and package.json main', () => {
  assert.ok(existsSync(join(dist, '.opencode/plugins/canonspec.js')));
  assert.ok(existsSync(join(dist, '.opencode/plugins/addendum.generated.js')));
  assert.equal(JSON.parse(readFileSync(join(dist, 'package.json'), 'utf8')).main, '.opencode/plugins/canonspec.js');
});

test('opencode plugin has the V1 named export and the V2 default export', async () => {
  const mod = await distPlugin();
  assert.equal(typeof mod.CanonspecKitPlugin, 'function');
  assert.equal(mod.default.id, 'canonspec-kit');
  assert.equal(typeof mod.default.setup, 'function');
});

test('opencode plugin registers the skills dir', async () => {
  const mod = await distPlugin();
  // V1: the config hook adds the dist skills dir to skills.paths, once.
  const hooks = await mod.CanonspecKitPlugin({ client: v1Host(), directory: root });
  const cfg = { skills: { paths: ['/other'] } };
  await hooks.config(cfg);
  await hooks.config(cfg);
  assert.deepEqual(cfg.skills.paths, ['/other', ...SKILL_DIRS(dist)]);
  const empty = {};
  await hooks.config(empty);
  assert.deepEqual(empty.skills.paths, SKILL_DIRS(dist));
  // V1 config with a V2-shaped skills array is left to setup().
  const v2cfg = { skills: [] };
  await hooks.config(v2cfg);
  assert.deepEqual(v2cfg.skills, []);

  // V2: every skills/<name>/SKILL.md is added natively.
  const { added } = await v2Host(mod);
  assert.deepEqual(added.map((s) => s.id).sort(), CANONSPEC_SKILLS);
  for (const s of added) {
    assert.equal(s.name, s.id);
    assert.equal(s.path, join(dist, 'plugins', pluginOf(s.id), 'skills', s.id, 'SKILL.md'));
    assert.equal(typeof s.description, 'string');
    assert.ok(s.description.length > 0, s.id);
    assert.ok(!s.content.startsWith('---'), `${s.id}: frontmatter stripped`);
  }
});

test('opencode plugin injects only in a canonspec repo', async () => {
  const mod = await distPlugin();
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}', 'apps/web/': '' }, 'apps/web');
  const plain = tree({ '.git/': '', 'src/': '' }, 'src');
  // .canonspec.json above the nearest .git belongs to another repo.
  const nested = tree({ '.canonspec.json': '{}', 'inner/.git/': '', 'inner/src/': '' }, 'inner/src');
  const gitFile = tree({ '.git': 'gitdir: /elsewhere', '.canonspec.json': '{}' }, '.');

  // V1
  for (const [directory, expected] of [[inRepo, true], [plain, false], [nested, false], [gitFile, true]]) {
    const hooks = await mod.CanonspecKitPlugin({ client: v1Host(), directory });
    const output = { messages: [v1Message('s1')] };
    await hooks['experimental.chat.messages.transform']({}, output);
    await hooks['experimental.chat.messages.transform']({}, output);
    const got = texts(output.messages[0].parts);
    assert.deepEqual(got, expected ? [ADDENDUM, 'hello'] : ['hello'], `V1 ${directory}`);
  }

  // V2: the session's directory decides.
  for (const [directory, expected] of [[inRepo, true], [plain, false], [nested, false]]) {
    const { hooks } = await v2Host(mod, { s2: { directory } });
    assert.deepEqual(Object.keys(hooks).sort(), ['compaction', 'context', 'generate']);
    for (const name of ['context', 'compaction', 'generate']) {
      const event = { sessionID: 's2', messages: [v2Message()] };
      await hooks[name](event);
      await hooks[name](event);
      assert.deepEqual(texts(event.messages[0].content), expected ? [ADDENDUM, 'hello'] : ['hello'], `V2 ${name} ${directory}`);
    }
  }
});

test('opencode plugin skips task subagent (child) sessions', async () => {
  const mod = await distPlugin();
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');
  const hooks = await mod.CanonspecKitPlugin({ client: v1Host({ child: { parentID: 'p' } }), directory: inRepo });
  const output = { messages: [v1Message('child')] };
  await hooks['experimental.chat.messages.transform']({}, output);
  assert.deepEqual(texts(output.messages[0].parts), ['hello']);

  const { hooks: v2 } = await v2Host(mod, { child: { parentID: 'p', directory: inRepo } });
  const event = { sessionID: 'child', messages: [v2Message()] };
  await v2.context(event);
  assert.deepEqual(texts(event.messages[0].content), ['hello']);
});

test('opencode plugin from a source checkout (no generated addendum) registers skills and injects nothing', async () => {
  assert.equal(existsSync(join(srcDir, '.opencode/plugins/addendum.generated.js')), false, 'only buildDist writes it');
  const mod = await load(join(srcDir, '.opencode/plugins/canonspec.js'));
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');
  const hooks = await mod.CanonspecKitPlugin({ client: v1Host(), directory: inRepo });
  const cfg = {};
  await hooks.config(cfg);
  assert.deepEqual(cfg.skills.paths, SKILL_DIRS(srcDir));
  const output = { messages: [v1Message('s1')] };
  await hooks['experimental.chat.messages.transform']({}, output);
  assert.deepEqual(texts(output.messages[0].parts), ['hello']);
});

test('opencode plugin setup returns quietly on a V1-shaped ctx', async () => {
  const mod = await distPlugin();
  await mod.default.setup({ client: {} });
  await mod.default.setup(undefined);
});

test('opencode V2 injects nothing when the session directory is unknown (fails closed)', async () => {
  const mod = await distPlugin();
  // The server runs inside a Canonspec repo; the session record has no directory, or no record exists.
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');
  const cwd = process.cwd();
  process.chdir(inRepo);
  try {
    for (const sessions of [{ s3: {} }, {}]) {
      const { hooks } = await v2Host(mod, sessions, { directory: inRepo });
      const event = { sessionID: 's3', messages: [v2Message()] };
      await hooks.context(event);
      assert.deepEqual(texts(event.messages[0].content), ['hello'], JSON.stringify(sessions));
    }
    // A host without session.get cannot tell the directory either.
    const hooks = {};
    await mod.default.setup({ directory: inRepo, skill: { transform: async () => {} }, session: { hook: async (n, cb) => { hooks[n] = cb; } } });
    const event = { sessionID: 's4', messages: [v2Message()] };
    await hooks.context(event);
    assert.deepEqual(texts(event.messages[0].content), ['hello']);
  } finally {
    process.chdir(cwd);
  }
});
