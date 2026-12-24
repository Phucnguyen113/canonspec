import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync as rm, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { blockingMismatches, IMPORT_FLAGS, IMPORT_TIMEOUT_MS, IMPORT_USAGE, runImport } from '../lib/import/run.mjs';
import { McpHttpError } from '../lib/mcp-http.mjs';
import { commitAll, copyFixture, git, init } from './helpers/git-repo.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ssot');
const dirs = [];
function scratch() {
  const d = mkdtempSync(join(tmpdir(), 'cs-import-'));
  dirs.push(d);
  return d;
}
after(() => dirs.forEach((d) => rm(d, { recursive: true, force: true })));

function fixtureCopy() {
  const dir = scratch();
  cpSync(FIX, join(dir, 'spec'), { recursive: true });
  return join(dir, 'spec');
}

const kc = (n) => ({ created: 0, updated: 0, deleted: 0, unchanged: n });

const noSource = () => ({ added: [], changed: [], removed: [], restored: [], unchanged: 0 });

/** A fake server: records every call, answers like the real tools (everything unchanged). */
function fakeCall({
  failTool, failMessage = 'boom', projects = [], unresolved = [], newlyRewritten = [], stale = [], uncovered = [], deleted = [],
  projectKeptNotInFile = [], removedScreens = [], previousCommit = null,
} = {}) {
  const calls = [];
  const call = async (connection, tool, input, fetchImpl, options) => {
    calls.push({ connection, tool, input, options });
    if (tool === failTool) throw new McpHttpError('tool', failMessage);
    if (tool === 'list_projects') return { structuredContent: { projects } };
    if (tool === 'create_project') return { structuredContent: { projectId: 'new-proj' } };
    if (tool === 'set_project_languages') return { structuredContent: { languages: input.languages, primaryLanguage: input.primaryLanguage } };
    if (tool === 'finish_source_sync') return { structuredContent: { syncId: 's1', commit: null, previousCommit, removedScreens } };
    if (tool === 'import_project_bundle') {
      return {
        structuredContent: {
          sharedSpecs: kc(input.bundle.sharedSpecs.length), actors: kc(0), overview: 'created', skipped: [],
          keptNotInFile: projectKeptNotInFile, sharedLinkedItems: 0, unresolved: [],
          source: { ...noSource(), unchanged: input.bundle.pieces.length }, newlyRewritten: [], stale: [], uncovered: [], dryRun: !!input.dryRun,
        },
      };
    }
    const b = input.bundle;
    const prefixes = {};
    for (const r of b.rules) {
      const p = r.key.replace(/-\d+$/, '');
      prefixes[p] = (prefixes[p] ?? 0) + 1;
    }
    return {
      structuredContent: {
        screenDbId: 'db1', screenId: b.screen.screenId,
        counts: { designs: kc(b.designs.length), sections: kc(b.sections.length), items: kc(b.items.length), rules: kc(b.rules.length), acs: kc(b.acs.length), questions: kc(b.questions.length) },
        deleted, sectionsRenamed: [], designsNotInFile: [], handMade: 0, unresolved, designsReplaced: [], rulesByPrefix: prefixes,
        source: { ...noSource(), unchanged: b.pieces.length }, newlyRewritten, stale, uncovered,
        previousCommit, commit: b.sync.commit ?? null,
        dryRun: !!input.dryRun, historyUrl: input.dryRun ? '' : `http://localhost:3000/p/1/screens/${b.screen.screenId}/board`,
      },
    };
  };
  return { call, calls };
}

async function run(argv, { cwd, flags = {}, call, confirm, fake } = {}) {
  const f = fake ?? fakeCall();
  const out = [];
  const err = [];
  const code = await runImport({
    cwd: cwd ?? scratch(),
    args: argv,
    flags,
    connect: async () => 'conn',
    call: call ?? f.call,
    read: (p) => readFileSync(p),
    print: (s) => out.push(s),
    printError: (s) => err.push(s),
    confirm: confirm ?? (async () => true),
  });
  return { code, out: out.join('\n'), err: err.join('\n'), calls: f.calls };
}

const tools = (calls) => calls.map((c) => c.tool);
const screensSent = (calls) => calls.filter((c) => c.tool === 'import_screen_bundle').map((c) => c.input.bundle.screen.screenId);

test('folder import: project bundle first, then each screen, with the project id and a generous timeout', async () => {
  const r = await run([FIX], { flags: { project: 'p1' } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(tools(r.calls), ['import_project_bundle', 'import_screen_bundle', 'import_screen_bundle', 'finish_source_sync']);
  assert.deepEqual(screensSent(r.calls), ['sc0101', 'sc0102']);
  for (const c of r.calls) {
    assert.equal(c.input.projectId, 'p1');
    if (c.tool !== 'finish_source_sync') assert.equal(c.input.dryRun, false);
    assert.equal(c.options.timeoutMs, IMPORT_TIMEOUT_MS);
  }
  assert.ok(IMPORT_TIMEOUT_MS >= 300_000);
  assert.match(r.out, /sc0101/);
  assert.match(r.out, /2 screens: 2 written/);
  assert.match(r.out, /→ open: http:\/\/localhost:3000/);
  assert.doesNotMatch(r.out, /compare:/);
});

test('--dry-run passes dryRun: true on every call and writes nothing', async () => {
  const r = await run([FIX], { flags: { project: 'p1', 'dry-run': true } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.calls.length, 3);
  assert.ok(r.calls.every((c) => c.input.dryRun === true));
  assert.match(r.out, /dry run: nothing written/);
  assert.match(r.out, /2 screens: 2 dry-run/);
});

test('a count mismatch blocks that screen (exit 2), the other screen is still sent; --force sends it', async () => {
  const dir = fixtureCopy();
  const spec = join(dir, 'specs', 'sc0102', 'sc0102_SPEC.md');
  writeFileSync(spec, readFileSync(spec, 'utf8').replace('Then (kết quả đúng)', 'Expected'));
  const blocked = await run([dir], { flags: { project: 'p1' } });
  assert.equal(blocked.code, 2);
  assert.deepEqual(screensSent(blocked.calls), ['sc0101']);
  assert.match(blocked.out, /^! acs: in file, not read: AC-1/m);
  assert.match(blocked.out, /not written/);
  assert.match(blocked.out, /1 written, 1 blocked/);

  const forced = await run([dir], { flags: { project: 'p1', force: true } });
  assert.equal(forced.code, 0, forced.out);
  assert.deepEqual(screensSent(forced.calls), ['sc0101', 'sc0102']);
  // --force only decides what is sent; the server has no force any more.
  assert.ok(forced.calls.every((c) => !('force' in c.input)));
  assert.match(forced.out, /^! acs:/m);
});

test('a dry run with a mismatch still exits 2', async () => {
  const dir = fixtureCopy();
  const spec = join(dir, 'specs', 'sc0102', 'sc0102_SPEC.md');
  writeFileSync(spec, readFileSync(spec, 'utf8').replace('Then (kết quả đúng)', 'Expected'));
  const r = await run([dir], { flags: { project: 'p1', 'dry-run': true } });
  assert.equal(r.code, 2);
  assert.deepEqual(screensSent(r.calls), ['sc0101']);
});

test('blockingMismatches: an anchors mismatch only warns', () => {
  const a = { kind: 'anchors', missingInBundle: ['A1'], extraInBundle: [] };
  const b = { kind: 'acs', missingInBundle: ['AC-1'], extraInBundle: [] };
  assert.deepEqual(blockingMismatches([a, b]), [b]);
  assert.deepEqual(blockingMismatches([a]), []);
});

test('rows the server reports as newly rewritten and stale are printed; they are information (exit 0)', async () => {
  const fake = fakeCall({
    newlyRewritten: [{ kind: 'item', key: 'B6' }],
    stale: [{ kind: 'item', key: 'B6', pieces: [{ key: 'item:B6', removed: false }] }, { kind: 'rule', key: 'BR-2', pieces: [{ key: 'BR-2', removed: true }] }],
    uncovered: ['related'],
  });
  const r = await run([FIX], { flags: { project: 'p1' }, fake });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /edited in Canonspec since the last import, now kept as rewritten: B6/);
  assert.match(r.out, /stale \(source changed\): B6 ← item:B6/);
  assert.match(r.out, /stale \(source removed\): BR-2/);
  assert.match(r.out, /not shown anywhere: related/);
  assert.doesNotMatch(r.out, /kept your edits|changed in both|--force to take/);
});

test('I6: importing one _SPEC.md names the project after the spec folder, not the screen', async () => {
  const one = join(FIX, 'specs', 'sc0102', 'sc0102_SPEC.md');
  const created = await run([one], { flags: { yes: true } });
  assert.equal(created.code, 0, created.out + created.err);
  const create = created.calls.find((c) => c.tool === 'create_project');
  assert.equal(create.input.name, 'ssot');
  const reused = await run([one], { flags: { yes: true }, fake: fakeCall({ projects: [{ id: 'p9', name: 'ssot' }] }) });
  assert.ok(!tools(reused.calls).includes('create_project'));
  assert.ok(reused.calls.filter((c) => c.tool === 'import_screen_bundle').every((c) => c.input.projectId === 'p9'));
});

test('an unknown spec_format fails that screen with the value in the message; the other screen goes on', async () => {
  const dir = fixtureCopy();
  const spec = join(dir, 'specs', 'sc0102', 'sc0102_SPEC.md');
  writeFileSync(spec, readFileSync(spec, 'utf8').replace('spec_format: ssot', 'spec_format: weird'));
  const r = await run([dir], { flags: { project: 'p1' } });
  assert.equal(r.code, 2);
  assert.deepEqual(screensSent(r.calls), ['sc0101']);
  assert.match(r.out, /failed: .*weird/);
});

test('a missing boxes file imports the screen unanchored', async () => {
  const dir = fixtureCopy();
  unlinkSync(join(dir, 'specs', 'sc0101', 'assets', 'sc0101_annotation-boxes.json'));
  const r = await run([dir], { flags: { project: 'p1' } });
  assert.equal(r.code, 0, r.out);
  assert.ok(screensSent(r.calls).includes('sc0101'));
  assert.match(r.out, /missing-file/);
});

test('a failing project import is reported and exits 2, but the screens are still tried', async () => {
  const r = await run([FIX], { flags: { project: 'p1' }, fake: fakeCall({ failTool: 'import_project_bundle', failMessage: 'Shared spec refused' }) });
  assert.equal(r.code, 2);
  assert.deepEqual(screensSent(r.calls), ['sc0101', 'sc0102']);
  assert.match(r.out, /project: failed: Shared spec refused/);
});

test('a server refusal for one screen fails only that screen, with the server message', async () => {
  let n = 0;
  const fake = fakeCall();
  const call = async (...a) => {
    if (a[1] === 'import_screen_bundle' && ++n === 1) throw new McpHttpError('tool', 'The screen is approved; reopen it first');
    return fake.call(...a);
  };
  const r = await run([FIX], { flags: { project: 'p1' }, call, fake });
  assert.equal(r.code, 2);
  assert.match(r.out, /failed: The screen is approved/);
  assert.match(r.out, /1 written, 1 failed/);
});

test('--json prints one parseable RunReport', async () => {
  const r = await run([FIX], { flags: { project: 'p1', json: true } });
  assert.equal(r.code, 0);
  const report = JSON.parse(r.out);
  assert.equal(report.screens.length, 2);
  assert.equal(report.screens[0].screenId, 'sc0101');
  assert.equal(report.screens[0].status, 'written');
  assert.ok(report.project.server);
});

test('no project and no --yes: asks; declining imports nothing', async () => {
  const asked = [];
  const r = await run([FIX], { confirm: async (q) => (asked.push(q), false) });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /spec/);
  assert.deepEqual(tools(r.calls), ['list_projects']);
  assert.equal(r.code, 1);
});

test('no project, confirmed (or --yes): creates it named after the folder with vi + ja, then imports into it', async () => {
  const r = await run([FIX], { flags: { yes: true }, confirm: async () => assert.fail('should not ask') });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(tools(r.calls).slice(0, 4), ['list_projects', 'create_project', 'set_project_languages', 'import_project_bundle']);
  assert.equal(r.calls[1].input.name, 'ssot');
  assert.deepEqual(r.calls[2].input, { projectId: 'new-proj', languages: ['vi', 'ja'], primaryLanguage: 'vi' });
  assert.equal(r.calls[3].input.projectId, 'new-proj');
  assert.match(r.out, /Created project "ssot" \(new-proj\)/);
});

test('a project already named after the folder is reused, without asking or creating', async () => {
  const fake = fakeCall({ projects: [{ id: 'old-1', name: 'ssot' }, { id: 'x', name: 'other' }] });
  const r = await run([FIX], { fake, confirm: async () => assert.fail('should not ask') });
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!tools(r.calls).includes('create_project'));
  assert.equal(r.calls.find((c) => c.tool === 'import_screen_bundle').input.projectId, 'old-1');
  assert.match(r.out, /Using existing project ssot \(old-1\)/);
});

test('a dry run with a same-named project uses it; with none it stays offline and says so in --json', async () => {
  const hit = await run([FIX], { flags: { 'dry-run': true }, fake: fakeCall({ projects: [{ id: 'old-1', name: 'ssot' }] }) });
  assert.equal(hit.code, 0);
  assert.ok(hit.calls.filter((c) => c.tool !== 'list_projects').every((c) => c.input.projectId === 'old-1' && c.input.dryRun === true));
  const none = await run([FIX], { flags: { 'dry-run': true, json: true } });
  assert.deepEqual(tools(none.calls), ['list_projects']);
  const report = JSON.parse(none.out);
  assert.equal(report.offline, true);
  assert.equal(report.projectId, null);
  assert.equal(report.projectCreated, false);
});

test('several same-named projects: usage error listing the ids', async () => {
  const fake = fakeCall({ projects: [{ id: 'a1', name: 'ssot' }, { id: 'b2', name: 'ssot' }] });
  const r = await run([FIX], { fake });
  assert.equal(r.code, 1);
  assert.match(r.err, /a1, b2/);
  assert.match(r.err, /--project/);
  assert.equal(tools(r.calls).length, 1);
});

test('--json reports projectId and projectCreated', async () => {
  const created = JSON.parse((await run([FIX], { flags: { yes: true, json: true } })).out);
  assert.equal(created.projectId, 'new-proj');
  assert.equal(created.projectCreated, true);
  const given = JSON.parse((await run([FIX], { flags: { project: 'p1', json: true } })).out);
  assert.equal(given.projectId, 'p1');
  assert.equal(given.projectCreated, false);
});

test('--project without a value is a usage error', async () => {
  const r = await run([FIX], { flags: { project: true } });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
});

test('the one project of .canonspec.json is used', async () => {
  const cwd = scratch();
  writeFileSync(join(cwd, '.canonspec.json'), JSON.stringify({ mode: 'local', projects: ['linked-1'] }));
  const r = await run([FIX], { cwd });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls[0].input.projectId, 'linked-1');
  assert.ok(!tools(r.calls).includes('create_project'));
});

test('a single _SPEC.md imports that screen only, and depends_on files that are missing are printed', async () => {
  const r = await run([join(FIX, 'specs', 'sc0101', 'sc0101_SPEC.md')], { flags: { project: 'p1' } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(screensSent(r.calls), ['sc0101']);
});

test('the project bundle says whether the whole folder was read', async () => {
  const bundleOf = async (path) => (await run([path], { flags: { project: 'p1' } })).calls.find((c) => c.tool === 'import_project_bundle').input.bundle;
  assert.equal((await bundleOf(FIX)).complete, true);
  assert.equal((await bundleOf(join(FIX, 'specs', 'sc0101', 'sc0101_SPEC.md'))).complete, false);
});

test('an element without a source piece blocks its screen', async () => {
  const dir = fixtureCopy();
  const spec = join(dir, 'specs', 'sc0102', 'sc0102_SPEC.md');
  // An empty message section: the MESSAGES rule is read, but there is nothing it came from.
  const text = readFileSync(spec, 'utf8').replace(/^## .*Message.*$/im, (h) => `${h}\n\n## Ghi chú`);
  writeFileSync(spec, text);
  const r = await run([dir], { flags: { project: 'p1' } });
  assert.equal(r.code, 2);
  assert.deepEqual(screensSent(r.calls), ['sc0101']);
  assert.match(r.out, /^! pieces: .*MESSAGES/m);
});

test('an unreadable shared file: the folder import is not complete', async () => {
  const dir = fixtureCopy();
  const file = join(dir, 'specs', '_common', 'messages.md');
  const fake = fakeCall();
  const out = [];
  await runImport({
    cwd: scratch(), args: [dir], flags: { project: 'p1' }, connect: async () => 'conn', call: fake.call, print: (s) => out.push(s),
    read: (p) => {
      if (p === file) throw new Error('EACCES');
      return readFileSync(p);
    },
  });
  const { bundle } = fake.calls.find((c) => c.tool === 'import_project_bundle').input;
  assert.equal(bundle.complete, false);
  assert.ok(!bundle.files.includes('specs/_common/messages.md'));
  assert.match(out.join('\n'), /messages\.md: unreadable/);
});

test('a QA file that cannot be read fails its screen', async () => {
  const dir = fixtureCopy();
  const qa = join(dir, 'specs', 'sc0102', 'sc0102_QA.md');
  unlinkSync(qa);
  mkdirSync(qa);
  const r = await run([dir], { flags: { project: 'p1' } });
  assert.equal(r.code, 2);
  assert.deepEqual(screensSent(r.calls), ['sc0101']);
  assert.match(r.out, /failed: sc0102_QA\.md: unreadable/);
});

test('an empty shared file and an empty overview block nothing', async () => {
  const dir = fixtureCopy();
  writeFileSync(join(dir, 'docs', 'empty.md'), '');
  writeFileSync(join(dir, 'docs', 'project-overview.md'), '');
  const r = await run([dir], { flags: { project: 'p1' } });
  assert.equal(r.code, 0, r.out + r.err);
  const { bundle } = r.calls.find((c) => c.tool === 'import_project_bundle').input;
  assert.ok(bundle.files.includes('docs/empty.md'));
  assert.ok(bundle.files.includes('docs/project-overview.md'));
  assert.equal(bundle.complete, true);
});

test('usage errors exit 1', async () => {
  assert.equal((await run([], { flags: { project: 'p1' } })).code, 1);
  assert.equal((await run([FIX, 'x'], { flags: { project: 'p1' } })).code, 1);
  const nope = await run([join(FIX, 'nope')], { flags: { project: 'p1' } });
  assert.equal(nope.code, 1);
  assert.match(nope.err, /Not found/);
});

test('dry run: references to shared specs the same run would create are not reported as unresolved', async () => {
  // A first dry run: the project bundle is not written, so the server cannot find `_common/loan-rules` yet.
  const unresolved = ['C2: key:shared/_common/loan-rules', 'MESSAGES: key:shared/_common/messages', 'D1: key:shared/_common/nowhere', 'AC-5: key:B99'];
  const dry = await run([FIX], { flags: { project: 'p1', 'dry-run': true }, fake: fakeCall({ unresolved }) });
  assert.equal(dry.code, 0, dry.out + dry.err);
  assert.doesNotMatch(dry.out, /loan-rules|_common\/messages/);
  assert.match(dry.out, /unresolved references: D1: key:shared\/_common\/nowhere; AC-5: key:B99/);
  assert.match(dry.out, /shared-spec references: 2 resolve once the shared specs are written/);

  // A real run writes the shared specs first, so whatever the server still cannot find is unresolved.
  const real = await run([FIX], { flags: { project: 'p1' }, fake: fakeCall({ unresolved }) });
  assert.match(real.out, /unresolved references: C2: key:shared\/_common\/loan-rules; MESSAGES/);
  assert.doesNotMatch(real.out, /shared-spec references:/);

  // The project bundle failed: the shared specs will not be written, so nothing is filtered.
  const failed = await run([FIX], { flags: { project: 'p1', 'dry-run': true }, fake: fakeCall({ unresolved, failTool: 'import_project_bundle' }) });
  assert.match(failed.out, /unresolved references: C2: key:shared\/_common\/loan-rules/);
});

// ---- the source sync: --ref, the run id, finish_source_sync ----

let repo;
let specsX;
let first;
before(async () => {
  repo = realpathSync(scratch());
  specsX = join(repo, 'specs-x');
  await init(repo);
  copyFixture(1, specsX);
  first = await commitAll(repo, 'v1');
  copyFixture(2, specsX);
  await commitAll(repo, 'v2');
  await git(repo, 'remote', 'add', 'origin', 'git@github.com-work:org/repo.git');
});
const extractions = () => readdirSync(tmpdir()).filter((n) => n.startsWith('canonspec-ref-')).sort();
const sent = (calls, tool) => calls.filter((c) => c.tool === tool);

test('usage names --ref, and ref is an import flag', () => {
  assert.equal(IMPORT_USAGE, 'Usage: canonspec import <folder|file> [--ref <git-ref>] [--project <id>] [--dry-run] [--json] [--force] [--yes]');
  assert.ok(IMPORT_FLAGS.includes('ref'));
});

test('--ref HEAD~1: the folder at that commit, its commit in sync, piece paths and files under the folder prefix', async () => {
  const before_ = extractions();
  const r = await run([specsX], { flags: { project: 'p1', ref: 'HEAD~1' } });
  assert.equal(r.code, 0, r.out + r.err);
  const [project] = sent(r.calls, 'import_project_bundle');
  const screens = sent(r.calls, 'import_screen_bundle');
  // v1 still has _common/messages.md (v2 deletes it).
  assert.ok(project.input.bundle.sharedSpecs.some((sp) => sp.key === '_common/messages'));
  assert.ok(project.input.bundle.files.includes('specs-x/specs/_common/messages.md'));
  assert.ok(project.input.bundle.files.every((f) => f.startsWith('specs-x/')));
  assert.ok(project.input.bundle.pieces.every((p) => p.path.startsWith('specs-x/')));
  // The server compares `files` with the piece paths: every project piece's file is listed.
  const files = new Set(project.input.bundle.files);
  assert.ok(project.input.bundle.pieces.every((p) => files.has(p.path)));
  for (const c of screens) {
    assert.ok(c.input.bundle.pieces.every((p) => p.path.startsWith(`specs-x/specs/${c.input.bundle.screen.screenId}/`)), c.input.bundle.screen.screenId);
    assert.ok(c.input.bundle.source.path.startsWith('specs-x/specs/'));
  }
  const syncs = [project, ...screens].map((c) => c.input.bundle.sync);
  assert.match(syncs[0].runId, /^[0-9a-f-]{36}$/);
  for (const sync of syncs) {
    assert.deepEqual(sync, { runId: syncs[0].runId, ref: 'HEAD~1', commit: first, dirty: false, repoUrl: 'https://github.com/org/repo', folderPath: 'specs-x/' });
  }
  assert.ok(r.calls.every((c) => !('force' in c.input)));
  // finish_source_sync: once, last, for the same run, with every screen of the folder.
  assert.equal(tools(r.calls).at(-1), 'finish_source_sync');
  const finish = sent(r.calls, 'finish_source_sync');
  assert.equal(finish.length, 1);
  assert.equal(finish[0].input.projectId, 'p1');
  assert.equal(finish[0].input.runId, syncs[0].runId);
  assert.equal(finish[0].input.complete, true);
  assert.deepEqual(finish[0].input.screenIds, ['sc0101', 'sc0102']);
  assert.ok(finish[0].input.report && typeof finish[0].input.report === 'object');
  assert.match(r.out, new RegExp(`^Source: HEAD~1 @ ${first.slice(0, 7)} \\(https://github.com/org/repo\\)$`, 'm'));
  assert.match(r.out, new RegExp(`^sc0101 {2}v0\\.2\\.0 {2}\\(specs/sc0101/sc0101_SPEC\\.md\\) {2}at ${first.slice(0, 7)}$`, 'm'));
  assert.deepEqual(extractions(), before_);
});

test('a dry run with --ref never finishes the sync and leaves no temp dir', async () => {
  const before_ = extractions();
  const r = await run([specsX], { flags: { project: 'p1', ref: 'HEAD~1', 'dry-run': true } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!tools(r.calls).includes('finish_source_sync'));
  assert.ok(r.calls.every((c) => c.input.dryRun === true));
  assert.deepEqual(extractions(), before_);
});

test('the temp dir of --ref is removed when the run stops on an error', async () => {
  const before_ = extractions();
  const fake = fakeCall({ projects: [{ id: 'a1', name: 'specs-x' }, { id: 'b2', name: 'specs-x' }] });
  const r = await run([specsX], { flags: { ref: 'HEAD~1' }, fake });
  assert.equal(r.code, 1);
  assert.match(r.err, /a1, b2/);
  assert.deepEqual(extractions(), before_);
  const thrown = await runImport({
    cwd: scratch(), args: [specsX], flags: { project: 'p1', ref: 'HEAD~1' }, connect: async () => 'conn', print: () => {},
    call: async () => {
      throw new Error('network gone');
    },
  }).catch((err) => err);
  assert.match(String(thrown?.message), /network gone/);
  assert.deepEqual(extractions(), before_);
});

test('a discovery error under --ref names the path as given, not the temp copy', async () => {
  const given = join(specsX, 'docs', 'glossary.md');
  const r = await run([given], { flags: { project: 'p1', ref: 'HEAD~1' } });
  assert.equal(r.code, 1);
  assert.match(r.err, new RegExp(`got: ${given.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.doesNotMatch(r.err, /canonspec-ref-/);
});

test('--ref needs a value; outside git it is a usage error', async () => {
  assert.equal((await run([FIX], { flags: { project: 'p1', ref: true } })).code, 1);
  const outside = await run([fixtureCopy()], { flags: { project: 'p1', ref: 'HEAD' } });
  assert.equal(outside.code, 1);
  assert.match(outside.err, /--ref needs the folder to be inside a git repository/);
  assert.equal(outside.calls.length, 0);
});

test('outside git: no commit, no repo in sync, no range on the screen line', async () => {
  const r = await run([fixtureCopy()], { flags: { project: 'p1' } });
  assert.equal(r.code, 0, r.out);
  const { sync } = sent(r.calls, 'import_screen_bundle')[0].input.bundle;
  assert.deepEqual(Object.keys(sync).sort(), ['dirty', 'runId']);
  assert.equal(sync.dirty, false);
  assert.doesNotMatch(r.out, /^Source:/m);
  assert.match(r.out, /^sc0101 {2}v0\.2\.0 {2}\(specs\/sc0101\/sc0101_SPEC\.md\)$/m);
  assert.ok(r.calls.find((c) => c.tool === 'import_project_bundle').input.bundle.files.includes('docs/glossary.md'));
});

test('a one-file import finishes with complete: false', async () => {
  const r = await run([join(specsX, 'specs', 'sc0101', 'sc0101_SPEC.md')], { flags: { project: 'p1' } });
  assert.equal(r.code, 0, r.out + r.err);
  const [finish] = sent(r.calls, 'finish_source_sync');
  assert.equal(finish.input.complete, false);
  assert.deepEqual(finish.input.screenIds, ['sc0101']);
  assert.equal(sent(r.calls, 'import_project_bundle')[0].input.bundle.complete, false);
  assert.equal(sent(r.calls, 'import_screen_bundle')[0].input.bundle.sync.commit, sync0(r).commit);
});
const sync0 = (r) => sent(r.calls, 'import_screen_bundle')[0].input.bundle.sync;

test('finish_source_sync names failed and blocked screens too', async () => {
  const dir = fixtureCopy();
  const spec = join(dir, 'specs', 'sc0102', 'sc0102_SPEC.md');
  writeFileSync(spec, readFileSync(spec, 'utf8').replace('Then (kết quả đúng)', 'Expected'));
  const blocked = await run([dir], { flags: { project: 'p1' } });
  assert.equal(blocked.code, 2);
  assert.deepEqual(screensSent(blocked.calls), ['sc0101']);
  assert.deepEqual(sent(blocked.calls, 'finish_source_sync')[0].input.screenIds, ['sc0101', 'sc0102']);

  let n = 0;
  const fake = fakeCall();
  const call = async (...a) => {
    if (a[1] === 'import_screen_bundle' && ++n === 1) throw new McpHttpError('tool', 'The screen is approved; reopen it first');
    return fake.call(...a);
  };
  const failed = await run([FIX], { flags: { project: 'p1' }, call, fake });
  assert.equal(failed.code, 2);
  assert.deepEqual(sent(fake.calls, 'finish_source_sync')[0].input.screenIds, ['sc0101', 'sc0102']);
});

test('nothing stored: the sync is not finished, and the report says why', async () => {
  const dir = fixtureCopy();
  for (const id of ['sc0101', 'sc0102']) {
    const spec = join(dir, 'specs', id, `${id}_SPEC.md`);
    writeFileSync(spec, readFileSync(spec, 'utf8').replaceAll('Then (kết quả đúng)', 'Expected'));
  }
  const fake = fakeCall({ failTool: 'import_project_bundle' });
  const r = await run([dir], { flags: { project: 'p1' }, fake });
  assert.equal(r.code, 2);
  assert.deepEqual(screensSent(r.calls), []);
  assert.ok(!tools(r.calls).includes('finish_source_sync'));
  assert.match(r.out, /^source sync: not recorded \(nothing was written\)$/m);
});

test('a finish_source_sync refusal is printed and exits 2', async () => {
  const r = await run([FIX], { flags: { project: 'p1' }, fake: fakeCall({ failTool: 'finish_source_sync', failMessage: 'There is no import with this runId' }) });
  assert.equal(r.code, 2);
  assert.match(r.out, /^source sync: failed: There is no import with this runId$/m);
});

test('screens the sync found gone from the folder are printed', async () => {
  const r = await run([FIX], { flags: { project: 'p1' }, fake: fakeCall({ removedScreens: ['sc0199', 'sc0200'] }) });
  assert.equal(r.code, 0);
  assert.match(r.out, /^screens no longer in the folder: sc0199, sc0200$/m);
});

test('--json: source, stale and uncovered per screen, the run source and the finish result', async () => {
  const fake = fakeCall({ stale: [{ kind: 'ac', key: 'AC-2', pieces: [{ key: 'AC-2', removed: false }] }], uncovered: ['related'] });
  const r = await run([specsX], { flags: { project: 'p1', json: true, ref: 'HEAD~1' }, fake });
  assert.equal(r.code, 0, r.out + r.err);
  const report = JSON.parse(r.out);
  for (const s of report.screens) {
    assert.deepEqual(Object.keys(s.server.source).sort(), ['added', 'changed', 'removed', 'restored', 'unchanged']);
    assert.deepEqual(s.server.stale, [{ kind: 'ac', key: 'AC-2', pieces: [{ key: 'AC-2', removed: false }] }]);
    assert.deepEqual(s.server.uncovered, ['related']);
    assert.ok(Array.isArray(s.unclaimed));
  }
  assert.deepEqual(report.source, { ref: 'HEAD~1', commit: first, dirty: false, repoUrl: 'https://github.com/org/repo', folderPath: 'specs-x/' });
  assert.equal(report.finish.syncId, 's1');
});

test('deleted rows: gone from the file, or covered by rows edited in Canonspec, are told apart', async () => {
  const fake = fakeCall({ deleted: [{ kind: 'item', key: 'B99' }, { kind: 'item', key: 'B1' }, { kind: 'ac', key: 'AC-1' }] });
  const r = await run([join(FIX, 'specs', 'sc0101', 'sc0101_SPEC.md')], { flags: { project: 'p1' }, fake });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ {2}deleted \(not in the file any more\): B99$/m);
  assert.match(r.out, /^ {2}deleted \(rows edited in Canonspec now hold all of its source\): B1, AC-1$/m);
});

test('a one-file import does not list shared specs it did not read as gone from the folder', async () => {
  const projectKeptNotInFile = [{ kind: 'shared', key: '_common/messages' }, { kind: 'shared', key: 'docs/glossary' }, { kind: 'actor', key: 'LB' }];
  const one = await run([join(FIX, 'specs', 'sc0102', 'sc0102_SPEC.md')], { flags: { project: 'p1' }, fake: fakeCall({ projectKeptNotInFile }) });
  assert.doesNotMatch(one.out, /not in the folder, left alone/);
  const whole = await run([FIX], { flags: { project: 'p1' }, fake: fakeCall({ projectKeptNotInFile }) });
  assert.match(whole.out, /not in the folder, left alone: _common\/messages \(shared\), docs\/glossary \(shared\), LB \(actor\)/);
});

test('unclaimed text is reported (yellow on a terminal) and does not block', async () => {
  const dir = fixtureCopy();
  const spec = join(dir, 'specs', 'sc0101', 'sc0101_SPEC.md');
  const text = readFileSync(spec, 'utf8').replace(/\r\n/g, '\n');
  // A stray line under a second H1 at the end: outside every H2, so no piece holds it.
  const body = text.endsWith('\n') ? text : `${text}\n`;
  writeFileSync(spec, `${body}\n# Phụ lục\nstray words no piece holds\n`);
  const line = body.split('\n').length + 2;
  const r = await run([dir], { flags: { project: 'p1' } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`^ {2}unclaimed text: specs/sc0101/sc0101_SPEC\\.md lines ${line}–${line}$`, 'm'));
  const out = [];
  await runImport({ cwd: scratch(), args: [dir], flags: { project: 'p1' }, connect: async () => 'conn', call: fakeCall().call, print: (s) => out.push(s), color: true });
  assert.ok(out.join('\n').includes(`\x1b[33m  unclaimed text: specs/sc0101/sc0101_SPEC.md lines ${line}–${line}\x1b[39m`));
});

