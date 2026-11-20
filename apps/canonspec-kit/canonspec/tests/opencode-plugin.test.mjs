// The OpenCode plugin (.opencode/plugins/canonspec.js), loaded from a built dist the way
// OpenCode loads it, with fake V1 and V2 hosts. No OpenCode process, no model call.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDist } from '../release/build-dist.mjs';
import { loadAddendum, loadCoreRouting, renderAddendumParts, renderCoreParts } from '../lib/addendum.mjs';
import { pluginOf, PLUGINS } from '../lib/layout.mjs';

const srcDir = fileURLToPath(new URL('../../', import.meta.url));
const realConfig = JSON.parse(readFileSync(join(srcDir, 'canonspec/kit.config.json'), 'utf8'));
const config = { ...realConfig, distRepo: 'https://github.com/acme/canonspec-kit' };
const CORE = renderCoreParts(loadCoreRouting(join(srcDir, 'plugins/canonspec/addendum'))).join('\n\n');
const DEV = renderAddendumParts(loadAddendum(join(srcDir, 'plugins/canonspec-dev/addendum'))).join('\n\n');
const CORE_SKILLS = [...PLUGINS.canonspec].sort();
const ALL_SKILLS = [...PLUGINS.canonspec, ...PLUGINS['canonspec-dev']].sort();
// The dev part loads on V2 when the installer wrote { "canonspecDev": true } into the plugin
// options, and on V1 when superpowers is in OpenCode's plugin list (or the same option is passed).
const DEV_OPTIONS = { canonspecDev: true };
const SUPERPOWERS = 'superpowers@git+https://github.com/obra/superpowers.git';

let dist;
let root;
let generation = 0;
// The skill dirs in the order the plugin registers them: core, then dev when the dev part loads.
const SKILL_DIRS = (root, dev = true) => ['canonspec', ...(dev ? ['canonspec-dev'] : [])].map((n) => join(root, 'plugins', n, 'skills'));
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

// V1 hooks with the config hook already run: dev → superpowers is in the plugin list.
async function v1Hooks(mod, { dev = true, ...input } = {}) {
  const hooks = await mod.CanonspecPlugin({ client: v1Host(), ...input });
  await hooks.config({ plugin: dev ? [SUPERPOWERS, 'canonspec@git+https://example.test/canonspec-kit.git'] : ['canonspec@git+https://example.test/canonspec-kit.git'] });
  return hooks;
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
  assert.equal(typeof mod.CanonspecPlugin, 'function');
  assert.equal(mod.default.id, 'canonspec');
  assert.equal(mod.default.server, mod.CanonspecPlugin);
  assert.equal(typeof mod.default.setup, 'function');
});

test('opencode plugin registers the skills dirs', async () => {
  const mod = await distPlugin();
  // V1: the config hook adds the dist skills dirs to skills.paths, once.
  const hooks = await mod.CanonspecPlugin({ client: v1Host(), directory: root });
  const cfg = { plugin: [SUPERPOWERS], skills: { paths: ['/other'] } };
  await hooks.config(cfg);
  await hooks.config(cfg);
  assert.deepEqual(cfg.skills.paths, ['/other', ...SKILL_DIRS(dist)]);
  const empty = { plugin: [[SUPERPOWERS, {}]] };
  await hooks.config(empty);
  assert.deepEqual(empty.skills.paths, SKILL_DIRS(dist));
  // V1 config with a V2-shaped skills array is left to setup().
  const v2cfg = { skills: [] };
  await hooks.config(v2cfg);
  assert.deepEqual(v2cfg.skills, []);

  // V2: every skills/<name>/SKILL.md is added natively.
  const { added } = await v2Host(mod, {}, { options: DEV_OPTIONS });
  assert.deepEqual(added.map((s) => s.id).sort(), ALL_SKILLS);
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
    const hooks = await v1Hooks(mod, { directory });
    const output = { messages: [v1Message('s1')] };
    await hooks['experimental.chat.messages.transform']({}, output);
    const got = texts(output.messages[0].parts);
    assert.deepEqual(got, expected ? [CORE, DEV, 'hello'] : ['hello'], `V1 ${directory}`);
  }

  // V2: the session's directory decides.
  for (const [directory, expected] of [[inRepo, true], [plain, false], [nested, false]]) {
    const { hooks } = await v2Host(mod, { s2: { directory } }, { options: DEV_OPTIONS });
    assert.deepEqual(Object.keys(hooks).sort(), ['compaction', 'context', 'generate']);
    const event = { sessionID: 's2', messages: [v2Message()] };
    await hooks.context(event);
    assert.deepEqual(texts(event.messages[0].content), expected ? [CORE, DEV, 'hello'] : ['hello'], `V2 ${directory}`);
  }
});

test('opencode V2 reads the session directory from session.location.directory (OpenCode 2.3.2 shape)', async () => {
  const mod = await distPlugin();
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');
  const plain = tree({ '.git/': '' }, '.');
  for (const [directory, expected] of [[inRepo, true], [plain, false]]) {
    const { hooks } = await v2Host(mod, { s5: { location: { directory } } }, { options: DEV_OPTIONS });
    const event = { sessionID: 's5', messages: [v2Message()] };
    await hooks.context(event);
    assert.deepEqual(texts(event.messages[0].content), expected ? [CORE, DEV, 'hello'] : ['hello'], directory);
  }
});

test('opencode injects core and dev once each', async () => {
  const mod = await distPlugin();
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');
  assert.ok(CORE.startsWith('<canonspec-addendum plugin="canonspec" '));
  assert.ok(DEV.startsWith('<canonspec-addendum plugin="canonspec-dev" '));

  // V1: repeated transforms, and a message that already carries one of the two.
  const v1 = await v1Hooks(mod, { directory: inRepo });
  const output = { messages: [v1Message('s1')] };
  for (let i = 0; i < 3; i++) await v1['experimental.chat.messages.transform']({}, output);
  assert.deepEqual(texts(output.messages[0].parts), [CORE, DEV, 'hello'], 'V1 repeated');
  const devOnly = { messages: [{ info: { role: 'user', sessionID: 's1' }, parts: [{ type: 'text', text: DEV }, { type: 'text', text: 'hello' }] }] };
  await v1['experimental.chat.messages.transform']({}, devOnly);
  assert.deepEqual(texts(devOnly.messages[0].parts), [CORE, DEV, 'hello'], 'V1 adds the missing core part only');
  const coreOnly = { messages: [{ info: { role: 'user', sessionID: 's1' }, parts: [{ type: 'text', text: CORE }, { type: 'text', text: 'hello' }] }] };
  await v1['experimental.chat.messages.transform']({}, coreOnly);
  assert.deepEqual(texts(coreOnly.messages[0].parts), [DEV, CORE, 'hello'], 'V1 adds the missing dev part only');

  // V2: every hook, including compaction, called more than once on the same event.
  const { hooks } = await v2Host(mod, { s2: { directory: inRepo } }, { options: DEV_OPTIONS });
  for (const name of ['context', 'compaction', 'generate']) {
    const event = { sessionID: 's2', messages: [v2Message()] };
    for (let i = 0; i < 3; i++) await hooks[name](event);
    assert.deepEqual(texts(event.messages[0].content), [CORE, DEV, 'hello'], `V2 ${name}`);
    for (const name2 of ['context', 'compaction', 'generate']) await hooks[name2](event);
    assert.deepEqual(texts(event.messages[0].content), [CORE, DEV, 'hello'], `V2 ${name} then the others`);
  }
  // V2 with no user message yet: one new message carries both.
  const empty = { sessionID: 's2', messages: [{ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }] };
  await hooks.compaction(empty);
  assert.deepEqual(texts(empty.messages[1].content), [CORE, DEV]);
});

test('opencode registers only core skills and core addendum when superpowers is absent', async () => {
  const mod = await distPlugin();
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');

  // V1: superpowers missing from config.plugin (and config.plugins), no plugin options.
  for (const pluginCfg of [{}, { plugin: ['canonspec@git+https://example.test/x.git'] }, { plugins: ['other'] }, { plugin: [['superpower-ish-not', {}]] }]) {
    const hooks = await mod.CanonspecPlugin({ client: v1Host(), directory: inRepo });
    const cfg = { ...pluginCfg };
    await hooks.config(cfg);
    assert.deepEqual(cfg.skills.paths, SKILL_DIRS(dist, false), JSON.stringify(pluginCfg));
    const output = { messages: [v1Message('s1')] };
    await hooks['experimental.chat.messages.transform']({}, output);
    assert.deepEqual(texts(output.messages[0].parts), [CORE, 'hello'], JSON.stringify(pluginCfg));
  }
  // V1: superpowers in config.plugins, or the canonspecDev option, loads the dev part.
  for (const [cfgIn, options] of [[{ plugins: [SUPERPOWERS] }, undefined], [{}, DEV_OPTIONS]]) {
    const hooks = await mod.CanonspecPlugin({ client: v1Host(), directory: inRepo }, options);
    const cfg = { ...cfgIn };
    await hooks.config(cfg);
    assert.deepEqual(cfg.skills.paths, SKILL_DIRS(dist), JSON.stringify(cfgIn));
  }

  // V2: no canonspecDev option (absent, false, or not a boolean true).
  for (const extra of [{}, { options: {} }, { options: { canonspecDev: false } }, { options: { canonspecDev: 'true' } }]) {
    const { added, hooks } = await v2Host(mod, { s2: { directory: inRepo } }, extra);
    assert.deepEqual(added.map((s) => s.id).sort(), CORE_SKILLS, JSON.stringify(extra));
    for (const s of added) assert.equal(s.path, join(dist, 'plugins/canonspec/skills', s.id, 'SKILL.md'));
    for (const name of ['context', 'compaction', 'generate']) {
      const event = { sessionID: 's2', messages: [v2Message()] };
      await hooks[name](event);
      await hooks[name](event);
      assert.deepEqual(texts(event.messages[0].content), [CORE, 'hello'], `V2 ${name} ${JSON.stringify(extra)}`);
    }
  }
});

test('opencode plugin skips task subagent (child) sessions', async () => {
  const mod = await distPlugin();
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');
  const hooks = await mod.CanonspecPlugin({ client: v1Host({ child: { parentID: 'p' } }), directory: inRepo });
  await hooks.config({ plugin: [SUPERPOWERS] });
  const output = { messages: [v1Message('child')] };
  await hooks['experimental.chat.messages.transform']({}, output);
  assert.deepEqual(texts(output.messages[0].parts), ['hello']);

  const { hooks: v2 } = await v2Host(mod, { child: { parentID: 'p', directory: inRepo } }, { options: DEV_OPTIONS });
  const event = { sessionID: 'child', messages: [v2Message()] };
  await v2.context(event);
  assert.deepEqual(texts(event.messages[0].content), ['hello']);
});

test('opencode plugin from a source checkout (no generated addendum) registers skills and injects nothing', async () => {
  assert.equal(existsSync(join(srcDir, '.opencode/plugins/addendum.generated.js')), false, 'only buildDist writes it');
  const mod = await load(join(srcDir, '.opencode/plugins/canonspec.js'));
  const inRepo = tree({ '.git/': '', '.canonspec.json': '{}' }, '.');
  const hooks = await mod.CanonspecPlugin({ client: v1Host(), directory: inRepo });
  const cfg = { plugin: [SUPERPOWERS] };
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
      const { hooks } = await v2Host(mod, sessions, { directory: inRepo, options: DEV_OPTIONS });
      const event = { sessionID: 's3', messages: [v2Message()] };
      await hooks.context(event);
      assert.deepEqual(texts(event.messages[0].content), ['hello'], JSON.stringify(sessions));
    }
    // A host without session.get cannot tell the directory either.
    const hooks = {};
    await mod.default.setup({ directory: inRepo, options: DEV_OPTIONS, skill: { transform: async () => {} }, session: { hook: async (n, cb) => { hooks[n] = cb; } } });
    const event = { sessionID: 's4', messages: [v2Message()] };
    await hooks.context(event);
    assert.deepEqual(texts(event.messages[0].content), ['hello']);
  } finally {
    process.chdir(cwd);
  }
});
