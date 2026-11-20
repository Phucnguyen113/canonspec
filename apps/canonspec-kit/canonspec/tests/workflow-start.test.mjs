// Workflow benchmark start states (evals/workflow/start.mjs): the fixture loader into Canonspec, the
// kit arm's connection and the spec Markdown export. Fakes only: no server, no model.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTICE } from '../../../cli/lib/sync.mjs';
import { exportSpecMarkdown, FIXTURE_DIR, loadFixtureSpec, makePrepareStart } from '../evals/workflow/start.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CONFIG_MJS = join(here, '..', '..', 'plugins', 'canonspec', 'skills', 'canonspec-setup', 'scripts', 'config.mjs');
const SPEC = JSON.parse(readFileSync(join(FIXTURE_DIR, 'spec.json'), 'utf8'));
const CODES = SPEC.screens.map((s) => s.code);
const DESIGNS = Object.fromEntries(CODES.map((c) => [c, readFileSync(join(FIXTURE_DIR, 'design', `${c}.html`), 'utf8')]));
const nodeItems = (screen) => screen.items.filter((i) => i.specScope !== 'screen');

const made = [];
const tmp = (name) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-start-${name}-`))); made.push(dir); return dir; };
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });

// What runLifecycle has made before prepareStart: the project's README and .gitignore, committed.
function newRepo() {
  const dir = tmp('repo');
  writeFileSync(join(dir, 'README.md'), '# Clinic Booking\n\nOnline booking for our physiotherapy clinic.\n');
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\ndist/\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  return dir;
}

function listFiles(dir, prefix = '') {
  const out = [];
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (rel === '.git') continue;
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else out.push(rel);
  }
  return out.sort();
}

// The real fixture (app, spec.json, designs) with a stand-in spec-md/, so these tests do not depend
// on the generated Markdown.
function fixtureCopy() {
  const dir = tmp('fixture');
  for (const part of ['app', 'design', 'spec.json']) cpSync(join(FIXTURE_DIR, part), join(dir, part), { recursive: true });
  mkdirSync(join(dir, 'spec-md'));
  writeFileSync(join(dir, 'spec-md', 'README.md'), '# Clinic Booking\n');
  writeFileSync(join(dir, 'spec-md', 'bk-03.md'), '# BK-03\n\nOnline cancellation closes 24 hours before.\n');
  return dir;
}

// A fake MCP: records every call and answers like the server. create_design_from_html anchors
// (suggested) every data-spec-id it finds in the HTML; `confirm` (the person's board action) confirms
// the suggested ones it is given, except `keepSuggested`.
function fakeMcp({ skip = false, languages = ['en'], keepSuggested = 0, confirmFails = false } = {}) {
  const calls = [];
  const confirms = [];
  const anchors = new Map();
  const onScreen = new Map();
  let n = 0;
  const fp = () => `fp-${++n}`;
  const confirm = async (screenDbId, nodeIds) => {
    confirms.push({ screenDbId, nodeIds });
    calls.push({ name: '(confirm)', args: { screenDbId } });
    if (confirmFails) return { success: false, error: 'locked' };
    nodeIds.slice(keepSuggested).forEach((id) => { if (anchors.get(id) === 'suggested') anchors.set(id, 'confirmed'); });
    return { success: true, data: [] };
  };
  const call = async (name, args = {}) => {
    calls.push({ name, args });
    switch (name) {
      case 'list_projects': return { projects: [{ id: 'other', languages: ['vi'], primaryLanguage: 'vi' }, ...['proj-1', 'proj-9', 'p'].map((id) => ({ id, languages, primaryLanguage: languages[0] }))] };
      case 'get_screen_spec': return { items: (onScreen.get(args.screenDbId) ?? []).map((id) => ({ id, anchorStatus: anchors.get(id) ?? null })) };
      case 'update_project_overview': return { projectId: args.projectId, status: 'draft' };
      case 'create_screen': return { screenDbId: `scr-${args.screenCode}`, newFingerprint: fp() };
      case 'create_spec_item': {
        const nodeId = `node-${calls.filter((c) => c.name === 'create_spec_item').length}`;
        onScreen.set(args.screenDbId, [...(onScreen.get(args.screenDbId) ?? []), nodeId]);
        return { nodeId, newFingerprint: fp() };
      }
      case 'update_spec_item': return { nodeId: args.nodeId, newFingerprint: fp() };
      case 'create_acceptance_criteria': return { created: args.items.map((_, i) => ({ id: `ac-${i}`, code: `AC-${i + 1}` })) };
      case 'create_design_from_html': {
        const ids = [...args.html.matchAll(/data-spec-id="([^"]+)"/g)].map((m) => m[1]);
        const anchored = (skip ? ids.slice(1) : ids).map((nodeId) => ({ nodeId, designLabel: 'x' }));
        for (const a of anchored) anchors.set(a.nodeId, 'suggested');
        return { designs: [{ id: `des-${args.screenId}`, label: 'x' }], anchoring: { anchored, skipped: skip ? [{ nodeId: ids[0], reason: 'element not extracted' }] : [] }, newFingerprint: fp(), warnings: [] };
      }
      case 'create_flow': return { flow: { id: `flow-${calls.filter((c) => c.name === 'create_flow').length}`, code: 'FL-01' } };
      case 'update_flow': return { flowId: args.flowId };
      case 'set_flow_steps': return { flowId: args.flowId, steps: [] };
      default: throw new Error(`fake MCP: unexpected ${name}`);
    }
  };
  return { call, calls, confirm, confirms, anchors };
}

const approvedAll = (calls) => async (home, projectId) => { calls.push({ home, projectId }); return CODES.map((code) => ({ code, from: 'draft', to: 'approved', steps: [] })); };

// ---- loadFixtureSpec --------------------------------------------------------------------------------

test('loadFixtureSpec: one screen per fixture code, its items and AC, one design per screen with the item ids', async () => {
  const { call, calls, confirm } = fakeMcp();
  const out = await loadFixtureSpec('/home', 'proj-1', SPEC, DESIGNS, { call, confirm });
  const screens = calls.filter((c) => c.name === 'create_screen');
  assert.deepEqual(screens.map((c) => [c.args.projectId, c.args.screenCode, c.args.name]), SPEC.screens.map((s) => ['proj-1', s.code, s.name]));
  assert.deepEqual(out.screens, CODES.map((code) => ({ code, id: `scr-${code}` })));

  const designs = calls.filter((c) => c.name === 'create_design_from_html');
  assert.deepEqual(designs.map((c) => c.args.screenId), CODES.map((c) => `scr-${c}`));
  assert.deepEqual(Object.keys(out.designs), CODES);

  // Items are created in order with chained fingerprints, then given their spec with logic in the
  // project language.
  const creates = calls.filter((c) => c.name === 'create_spec_item');
  assert.equal(creates.length, SPEC.screens.reduce((a, s) => a + s.items.length, 0));
  const allItems = SPEC.screens.flatMap((s) => s.items);
  creates.forEach((c, i) => {
    assert.deepEqual(c.args.itemName, { en: allItems[i].name });
    assert.equal(c.args.itemType, allItems[i].type);
    assert.equal(c.args.specScope, allItems[i].specScope);
  });
  const updates = calls.filter((c) => c.name === 'update_spec_item');
  updates.forEach((c, i) => {
    const { logic, ...rest } = allItems[i].spec;
    assert.deepEqual(c.args.spec, { ...rest, logic: { en: logic } });
    assert.equal(c.args.nodeId, `node-${i + 1}`);
  });

  // Each node item is in its screen's design exactly once, as data-spec-id next to its data-spec-name;
  // screen rules are not.
  let k = 0;
  for (const s of SPEC.screens) {
    const html = out.designs[s.code];
    assert.equal(designs.find((c) => c.args.screenId === `scr-${s.code}`).args.html, html, 'the pushed HTML is the returned one');
    for (const item of s.items) {
      const id = `node-${++k}`;
      const hits = [...html.matchAll(new RegExp(`data-spec-id="${id}" data-spec-name="([^"]*)"`, 'g'))];
      if (item.specScope === 'screen') assert.equal(hits.length, 0, `${item.name} is a screen rule`);
      else assert.deepEqual(hits.map((m) => m[1]), [item.name], `${s.code} ${item.name}`);
    }
    assert.equal(html.replace(/data-spec-id="[^"]*" /g, ''), DESIGNS[s.code], 'nothing else changed');
  }

  // AC: per screen, targets resolved to that screen's node ids.
  const acs = calls.filter((c) => c.name === 'create_acceptance_criteria');
  assert.deepEqual(acs.map((c) => c.args.screenDbId), CODES.map((c) => `scr-${c}`));
  const bk03 = SPEC.screens.find((s) => s.code === 'BK-03');
  const bk03Call = acs.find((c) => c.args.screenDbId === 'scr-BK-03');
  const firstBk03 = SPEC.screens.slice(0, SPEC.screens.indexOf(bk03)).reduce((a, s) => a + s.items.length, 0);
  bk03.ac.forEach((ac, i) => {
    const want = ac.targets.map((t) => `node-${firstBk03 + bk03.items.findIndex((it) => it.name === t) + 1}`);
    assert.deepEqual(bk03Call.args.items[i], { given: ac.given, when: ac.when, then: ac.then, targetIds: want });
  });

  // Overview and flows, steps pointing at the created screens.
  assert.deepEqual(calls.find((c) => c.name === 'update_project_overview').args, { projectId: 'proj-1', body: { en: SPEC.overview } });
  assert.deepEqual(calls.filter((c) => c.name === 'create_flow').map((c) => c.args), SPEC.flows.map((f) => ({ projectId: 'proj-1', name: { en: f.name } })));
  assert.deepEqual(calls.filter((c) => c.name === 'update_flow').map((c) => c.args.purpose), SPEC.flows.map((f) => ({ en: f.purpose })));
  assert.deepEqual(calls.filter((c) => c.name === 'set_flow_steps').map((c) => c.args.steps), SPEC.flows.map((f) => f.steps.map((code) => ({ kind: 'screen', screenDbId: `scr-${code}` }))));
});

test('loadFixtureSpec: chains each write from the previous fingerprint of the same screen', async () => {
  const { call, calls, confirm } = fakeMcp();
  const results = [];
  const recording = async (name, args) => { const r = await call(name, args); results.push(r); return r; };
  const confirming = async (...a) => { results.push(null); return confirm(...a); };
  await loadFixtureSpec('/home', 'proj-1', SPEC, DESIGNS, { call: recording, confirm: confirming });
  let last = null;
  calls.forEach((c, i) => {
    if (c.name === 'create_screen') last = results[i].newFingerprint;
    else if (c.name === 'create_spec_item' || c.name === 'update_spec_item') {
      assert.equal(c.args.expectedFingerprint, last, `${c.name} #${i}`);
      last = results[i].newFingerprint;
    }
  });
});

test('loadFixtureSpec: an item the server did not anchor, or a design naming an unknown item, stops the load', async () => {
  const fake = (o) => { const f = fakeMcp(o); return { call: f.call, confirm: f.confirm }; };
  await assert.rejects(loadFixtureSpec('/home', 'p', SPEC, DESIGNS, fake({ skip: true })), /BK-01: .*not anchored/);
  const bad = { ...DESIGNS, 'BK-02': DESIGNS['BK-02'].replace('data-spec-name="', 'data-spec-name="Nope') };
  await assert.rejects(loadFixtureSpec('/home', 'p', SPEC, bad, fake()), /BK-02: the design names "Nope[^"]*", which is not an item of the screen/);
  const { [CODES[3]]: _, ...missing } = DESIGNS;
  await assert.rejects(loadFixtureSpec('/home', 'p', SPEC, missing, fake()), /no design for ST-01/);
});

test('loadFixtureSpec: each screen\'s anchors are confirmed as a person confirms them, and read back confirmed', async () => {
  const { call, calls, confirm, confirms, anchors } = fakeMcp();
  await loadFixtureSpec('/home', 'proj-1', SPEC, DESIGNS, { call, confirm });
  let k = 0;
  const want = SPEC.screens.map((s) => ({ screenDbId: `scr-${s.code}`, nodeIds: s.items.map(() => `node-${++k}`).filter((_, i) => s.items[i].specScope !== 'screen') }));
  assert.deepEqual(confirms, want);
  assert.equal(anchors.size, want.flatMap((w) => w.nodeIds).length);
  assert.ok([...anchors.values()].every((v) => v === 'confirmed'));
  // Per screen: design pushed, then confirmed, then read back.
  const names = calls.map((c) => c.name);
  for (const code of CODES) {
    const d = calls.findIndex((c) => c.name === 'create_design_from_html' && c.args.screenId === `scr-${code}`);
    assert.deepEqual(names.slice(d, d + 3), ['create_design_from_html', '(confirm)', 'get_screen_spec'], code);
    assert.equal(calls[d + 2].args.screenDbId, `scr-${code}`);
  }
});

test('loadFixtureSpec: an anchor left unconfirmed, or a refused confirm, stops the load', async () => {
  const one = fakeMcp({ keepSuggested: 1 });
  await assert.rejects(loadFixtureSpec('/home', 'p', SPEC, DESIGNS, { call: one.call, confirm: one.confirm }), /^Error: BK-01: anchors not confirmed: [^,]+ \(suggested\)$/);
  const refused = fakeMcp({ confirmFails: true });
  await assert.rejects(loadFixtureSpec('/home', 'p', SPEC, DESIGNS, { call: refused.call, confirm: refused.confirm }), /BK-01: confirming the anchors failed: locked/);
});

test('loadFixtureSpec: a project that does not write in the fixture language only is refused before any write', async () => {
  for (const languages of [['vi'], ['en', 'vi']]) {
    const f = fakeMcp({ languages });
    await assert.rejects(loadFixtureSpec('/home', 'proj-1', SPEC, DESIGNS, { call: f.call, confirm: f.confirm }), /the fixture spec is en only/);
    assert.deepEqual(f.calls.map((c) => c.name), ['list_projects']);
  }
  const f = fakeMcp();
  await assert.rejects(loadFixtureSpec('/home', 'nope', SPEC, DESIGNS, { call: f.call, confirm: f.confirm }), /project nope is not on the server/);
});

// ---- makePrepareStart --------------------------------------------------------------------------------

const P = { id: 'S1', server: { projectName: 'Clinic Booking', language: 'en' } };

// prepareStart, then what runLifecycle does with its result: commit everything as "start" unless it
// returned { commit: false }.
async function prepare(arm, start, { approve, mcp = fakeMcp() } = {}) {
  const repoDir = newRepo();
  const before = listFiles(repoDir);
  const fixtureDir = fixtureCopy();
  const approvals = [];
  const fn = makePrepareStart({ home: '/h', scenarioStart: start, fixtureDir, call: mcp.call, confirm: mcp.confirm, approve: approve ?? approvedAll(approvals) });
  const res = await fn({ dir: dirname(repoDir), repoDir, arm, project: { ...P, start }, projectId: 'proj-9' });
  if (res?.commit !== false && git(repoDir, 'status', '--porcelain').trim()) {
    git(repoDir, 'add', '-A');
    git(repoDir, 'commit', '-q', '-m', 'start');
  }
  return { repoDir, before, after: listFiles(repoDir), fixtureDir, mcp, approvals, res };
}

// The files of the "start" commit (none: no such commit), and whether anything was left out of it.
function startCommit(repoDir) {
  const subjects = git(repoDir, 'log', '--format=%s').trim().split('\n');
  const files = subjects[0] === 'start' ? git(repoDir, 'show', '--format=', '--name-only', 'HEAD').trim().split('\n').filter(Boolean).sort() : [];
  return { subjects, files, leftOver: git(repoDir, 'status', '--porcelain').trim() };
}

const appFiles = (fixtureDir) => listFiles(join(fixtureDir, 'app'));
const added = (r) => r.after.filter((f) => !r.before.includes(f));

for (const arm of ['bare', 'sp']) {
  test(`prepareStart ${arm} + fixture:clinic: app at the root, spec in docs/spec/, designs in design/, no Canonspec`, async () => {
    const r = await prepare(arm, 'fixture:clinic');
    const want = [...appFiles(r.fixtureDir).filter((f) => f !== '.gitignore'), 'docs/spec/README.md', 'docs/spec/bk-03.md', ...CODES.map((c) => `design/${c}.html`)].sort();
    assert.deepEqual(added(r), want);
    for (const f of appFiles(r.fixtureDir)) if (f !== '.gitignore') assert.equal(readFileSync(join(r.repoDir, f), 'utf8'), readFileSync(join(r.fixtureDir, 'app', f), 'utf8'), f);
    for (const c of CODES) assert.equal(readFileSync(join(r.repoDir, 'design', `${c}.html`), 'utf8'), DESIGNS[c], `design/${c}.html is the original, without ids`);
    assert.equal(readFileSync(join(r.repoDir, 'docs', 'spec', 'bk-03.md'), 'utf8'), readFileSync(join(r.fixtureDir, 'spec-md', 'bk-03.md'), 'utf8'));
    assert.equal(readFileSync(join(r.repoDir, 'README.md'), 'utf8'), '# Clinic Booking\n\nOnline booking for our physiotherapy clinic.\n\nSpec: docs/spec/. Screen designs: design/.\n');
    assert.equal(readFileSync(join(r.repoDir, '.gitignore'), 'utf8'), 'node_modules/\ndist/\ndata/\n', 'the app\'s ignores are merged in');
    assert.equal(existsSync(join(r.repoDir, '.canonspec.json')), false);
    assert.deepEqual(r.mcp.calls, [], 'no server call');
    assert.deepEqual(r.approvals, []);
    // Every added file is in the "start" commit (none git-ignored), plus the merged .gitignore.
    assert.deepEqual(startCommit(r.repoDir), { subjects: ['start', 'initial'], files: [...want, '.gitignore', 'README.md'].sort(), leftOver: '' });
  });

  test(`prepareStart ${arm} + empty: nothing added`, async () => {
    const r = await prepare(arm, 'empty');
    assert.deepEqual(r.after, r.before);
    assert.equal(readFileSync(join(r.repoDir, 'README.md'), 'utf8'), '# Clinic Booking\n\nOnline booking for our physiotherapy clinic.\n');
    assert.deepEqual(r.mcp.calls, []);
  });
}

test('prepareStart kit + fixture:clinic: spec loaded and approved, designs with ids in design/screens/, connected, no docs/spec/', async () => {
  const r = await prepare('kit', 'fixture:clinic');
  const want = [...appFiles(r.fixtureDir).filter((f) => f !== '.gitignore'), '.canonspec.json', ...CODES.map((c) => `design/screens/${c}.html`)].sort();
  assert.deepEqual(added(r), want);
  assert.equal(existsSync(join(r.repoDir, 'docs')), false);
  const pushed = r.mcp.calls.filter((c) => c.name === 'create_design_from_html');
  for (const c of CODES) {
    const file = readFileSync(join(r.repoDir, 'design', 'screens', `${c}.html`), 'utf8');
    assert.equal(file, pushed.find((p) => p.args.screenId === `scr-${c}`).args.html, `${c}: the repository file is the pushed HTML`);
    assert.match(file, /data-spec-id="node-\d+" data-spec-name=/);
  }
  assert.ok(r.mcp.calls.every((c) => !('projectId' in c.args) || c.args.projectId === 'proj-9'));
  assert.deepEqual(r.approvals, [{ home: '/h', projectId: 'proj-9' }]);
  assert.equal(readFileSync(join(r.repoDir, 'README.md'), 'utf8'), '# Clinic Booking\n\nOnline booking for our physiotherapy clinic.\n\nSpec: Canonspec project Clinic Booking. Screen designs: design/screens/.\n');
  assert.deepEqual(JSON.parse(readFileSync(join(r.repoDir, '.canonspec.json'), 'utf8')), { version: 1, mode: 'local', projects: ['proj-9'] });
  assert.ok([...r.mcp.anchors.values()].every((v) => v === 'confirmed'), 'anchors confirmed before approval');
  assert.deepEqual(startCommit(r.repoDir), { subjects: ['start', 'initial'], files: [...want.filter((f) => f !== '.canonspec.json'), '.gitignore', 'README.md'].sort(), leftOver: '' });
  // Local mode: the file is excluded from git, so the start commit leaves it out, as on a user's machine.
  assert.equal(git(r.repoDir, 'status', '--porcelain', '--ignored', '.canonspec.json').trim(), '!! .canonspec.json');
});

test('prepareStart kit + fixture:clinic: a screen that could not be approved stops the start', async () => {
  const approve = async () => CODES.map((code, i) => ({ code, from: 'draft', to: i === 2 ? 'review' : 'approved', steps: [{ action: 'approve', ok: i !== 2, error: i === 2 ? 'nope' : undefined }] }));
  await assert.rejects(prepare('kit', 'fixture:clinic', { approve }), /BK-03 \(review: nope\)/);
});

test('prepareStart kit + fixture:clinic: a project in another language stops the start before anything is written', async () => {
  const repoDir = newRepo();
  const before = listFiles(repoDir);
  const mcp = fakeMcp({ languages: ['vi'] });
  const fn = makePrepareStart({ home: '/h', scenarioStart: 'fixture:clinic', fixtureDir: fixtureCopy(), call: mcp.call, confirm: mcp.confirm, approve: approvedAll([]) });
  await assert.rejects(fn({ repoDir, arm: 'kit', project: P, projectId: 'proj-9' }), /the fixture spec is en only/);
  assert.deepEqual(listFiles(repoDir), before);
  assert.deepEqual(mcp.calls.map((c) => c.name), ['list_projects']);
});

test('prepareStart kit + empty: only .canonspec.json, no server write', async () => {
  const r = await prepare('kit', 'empty');
  assert.deepEqual(added(r), ['.canonspec.json']);
  assert.deepEqual(r.mcp.calls, []);
  assert.deepEqual(r.approvals, []);
  assert.equal(readFileSync(join(r.repoDir, 'README.md'), 'utf8'), '# Clinic Booking\n\nOnline booking for our physiotherapy clinic.\n');
});

test('prepareStart: the start comes from scenarioStart, else the scenario\'s start; unknown arm or start throws', async () => {
  const repoDir = newRepo();
  const fromProject = makePrepareStart({ home: '/h', call: fakeMcp().call, approve: approvedAll([]) });
  await fromProject({ repoDir, arm: 'kit', project: { ...P, start: 'empty' }, projectId: 'p' });
  assert.ok(existsSync(join(repoDir, '.canonspec.json')));
  await assert.rejects(fromProject({ repoDir: newRepo(), arm: 'kit', project: P, projectId: 'p' }), /start must be one of empty, fixture:clinic/);
  await assert.rejects(makePrepareStart({ home: '/h', scenarioStart: 'fixture:other' })({ repoDir: newRepo(), arm: 'bare', project: P, projectId: 'p' }), /start must be one of/);
  await assert.rejects(makePrepareStart({ home: '/h', scenarioStart: 'empty' })({ repoDir: newRepo(), arm: 'A', project: P, projectId: 'p' }), /arm must be one of bare, sp, kit/);
});

test('prepareStart: a fixture without spec-md/ (build-md.mjs not run) stops bare and sp', async () => {
  const fixtureDir = fixtureCopy();
  execFileSync('rm', ['-r', join(fixtureDir, 'spec-md')]);
  const fn = makePrepareStart({ home: '/h', scenarioStart: 'fixture:clinic', fixtureDir });
  await assert.rejects(fn({ repoDir: newRepo(), arm: 'sp', project: P, projectId: 'p' }), /spec-md.*build-md\.mjs/);
});

test('.canonspec.json equals what the setup script\'s init-local writes for the same project id', async () => {
  const r = await prepare('kit', 'empty');
  const other = newRepo();
  const home = tmp('home');
  execFileSync(process.execPath, [CONFIG_MJS, 'init-local', '--cli', '/opt/canonspec/bin/canonspec', '--project', 'proj-9', '--harness', 'opencode'], { cwd: other, env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: 'ignore' });
  assert.equal(readFileSync(join(r.repoDir, '.canonspec.json'), 'utf8'), readFileSync(join(other, '.canonspec.json'), 'utf8'));
  const exclude = (dir) => readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8').split('\n').filter((l) => l === '.canonspec.json');
  assert.deepEqual(exclude(r.repoDir), exclude(other));
  assert.deepEqual(exclude(r.repoDir), ['.canonspec.json']);
});

// ---- exportSpecMarkdown ------------------------------------------------------------------------------

test('exportSpecMarkdown: collectFiles with the local server\'s endpoint and key; files written without the sync notice', async () => {
  const home = tmp('cshome');
  writeFileSync(join(home, 'server.json'), JSON.stringify({ port: 4321, key: 'k-1', uiToken: 't' }));
  const seen = [];
  const body = (t) => [NOTICE, '', '> Generated by canonspec sync — edit the spec in Canonspec, not this file.', '', t].join('\n') + '\n';
  const call = async (connection, name, args) => {
    seen.push({ connection, name, args });
    return { projectName: 'Clinic Booking', folderName: 'clinic-booking', files: [{ path: 'README.md', content: body('# Clinic Booking') }, { path: 'bk-03-your-details.md', content: body('# BK-03\n\n24 hours') }] };
  };
  const out = tmp('out');
  const files = await exportSpecMarkdown(home, 'proj-1', join(out, 'spec-md'), { call });
  assert.deepEqual(seen, [{ connection: { endpoint: 'http://127.0.0.1:4321/api/mcp', key: 'k-1' }, name: 'export_spec_files', args: { projectId: 'proj-1' } }]);
  assert.deepEqual(files, ['README.md', 'bk-03-your-details.md']);
  assert.deepEqual(listFiles(join(out, 'spec-md')), files);
  assert.equal(readFileSync(join(out, 'spec-md', 'README.md'), 'utf8'), '# Clinic Booking\n');
  assert.equal(readFileSync(join(out, 'spec-md', 'bk-03-your-details.md'), 'utf8'), '# BK-03\n\n24 hours\n');
});

// ---- the generated fixture Markdown ------------------------------------------------------------------

test('fixture spec-md/ is generated: every screen, the 24 h rule, no tool name', () => {
  const dir = join(FIXTURE_DIR, 'spec-md');
  assert.ok(existsSync(dir), 'run node canonspec/evals/workflow/fixture/build-md.mjs');
  const files = listFiles(dir);
  const text = files.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  for (const s of SPEC.screens) assert.ok(text.includes(s.code), s.code);
  assert.match(text, /Online cancellation closes 24 hours before the appointment\./);
  assert.doesNotMatch(text, /canonspec/i);
  assert.ok(files.every((f) => f.endsWith('.md')), relative(FIXTURE_DIR, dir));
});
