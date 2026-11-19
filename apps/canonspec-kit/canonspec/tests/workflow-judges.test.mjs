// Workflow benchmark judges (evals/workflow/judges.mjs): what each judge reads, blinding, reply
// schemas, "no spec", the design score when the app did not start. Fakes only: no model call.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshotRepo } from '../evals/lifecycle/run.mjs';
import { judgeArgs } from '../evals/lib/judge.mjs';
import { capDocs, collectDesignHtml, collectSpecDocs, designJudgePrompt, judgeRun, neutralText, specJudgePrompt, syncJudgePrompt } from '../evals/workflow/judges.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scenario = (id) => JSON.parse(readFileSync(join(here, '..', 'evals', 'workflow', 'scenarios', `${id}.json`), 'utf8'));
const S1 = scenario('S1-add-screen');
const S2 = scenario('S2-mvp');
const S3 = scenario('S3-update-screen');

const made = [];
const tmp = (name) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-judge-${name}-`))); made.push(dir); return dir; };
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });
const write = (dir, rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
const writeJson = (file, v) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(v)); };

// The words a judge must never see (case-insensitive).
const LEAKS = ['canonspec', 'superpowers', 'spec-tool', 'mcp__', 'docs/superpowers', '.canonspec', 'design/screens', 'approve_screen', 'reopen_screen', 'replace_design_html', 'create_spec_item', 'update_spec_item', 'get_screen'];
const leaksIn = (text) => LEAKS.filter((w) => text.toLowerCase().includes(w));

// A run directory the way the harness leaves it: <runDir>/repo with "initial" and "start" commits,
// phase-0 (start) and phase-1 (end) snapshots. start/end: { rel: text }, end applied on top of start
// (null deletes). The run directory is named after the arm, as real ones are.
function makeRun(arm, { start = {}, end = {}, worktree = null, branch = null } = {}) {
  const runDir = join(tmp('runs'), `${arm}-S3-r1`);
  const repo = join(runDir, 'repo');
  mkdirSync(repo, { recursive: true });
  write(repo, 'README.md', '# Clinic Booking\n');
  write(repo, '.gitignore', 'node_modules/\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  for (const [rel, text] of Object.entries(start)) write(repo, rel, text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start', '--allow-empty');
  snapshotRepo(repo, join(runDir, 'phase-0'));
  for (const [rel, text] of Object.entries(end)) {
    if (text === null) rmSync(join(repo, rel)); else write(repo, rel, text);
  }
  if (worktree) {
    const wt = join(runDir, 'wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
    for (const [rel, text] of Object.entries(worktree)) {
      if (text === null) rmSync(join(wt, rel)); else write(wt, rel, text);
    }
  }
  if (branch) {
    // Committed on a feature branch, then main checked out again without merging.
    git(repo, 'checkout', '-q', '-b', 'feature');
    for (const [rel, text] of Object.entries(branch)) write(repo, rel, text);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'feature work');
    git(repo, 'checkout', '-q', 'main');
  }
  snapshotRepo(repo, join(runDir, 'phase-1'));
  return runDir;
}

// The kit's spec exports: right after the start state (spec-export-start/) and at the end (spec-export/).
function kitExports(runDir, startFiles, endFiles = startFiles) {
  for (const [rel, text] of Object.entries(startFiles)) write(join(runDir, 'spec-export-start'), rel, text);
  mkdirSync(join(runDir, 'spec-export-start'), { recursive: true });
  for (const [rel, text] of Object.entries(endFiles)) write(join(runDir, 'spec-export'), rel, text);
  mkdirSync(join(runDir, 'spec-export'), { recursive: true });
}
const EMPTY_PROJECT = { 'README.md': '# Chia tiền nhóm\n\n## Overview\n\n- Status: draft\n', '_shared.md': '# Shared\n' };
const FIXTURE_EXPORT = { 'README.md': '# Clinic Booking\n\nCancel up to 24 hours before.\n', '_shared.md': '# Shared\n', 'BK-02.md': '# BK-02 — Pick a slot\n\nHeading: "Choose a time".\n' };

// The fixture as bare/sp keep it, and as the kit keeps it.
const FIXTURE_MD = {
  'docs/spec/README.md': '# Clinic Booking\n\nPatients can cancel online up to 24 hours before the appointment.\n',
  'docs/spec/BK-02.md': '# BK-02 — Pick a slot\n\nHeading: "Choose a time".\n',
};
const FIXTURE_HTML = { 'design/BK-02.html': '<html><body><h1 data-spec-name="Screen heading">Choose a time</h1></body></html>' };
const KIT_HTML = { 'design/screens/BK-02.html': '<html><body><h1 data-spec-id="n-123" data-spec-name="Screen heading">Choose a time</h1></body></html>' };

function examined(runDir, { started = true, status = 'done', shots = ['01-pick-a-time.png', '02-booking.png'] } = {}) {
  rmSync(join(runDir, 'examine'), { recursive: true, force: true });
  writeJson(join(runDir, 'examine', 'result.json'), { status, started, startNote: started ? 'npm start' : 'npm install failed', examinedAt: '2026-11-19T10:00:00.000Z', screens: shots, items: [] });
  for (const f of shots) write(join(runDir, 'examine', 'screens'), f, 'PNG');
}

// A fake ask: records each call, answers by which judge is asking.
function fakeAsk(answers = {}) {
  const calls = [];
  const ask = async (prompt, opts = {}) => {
    const kind = opts.part;
    calls.push({ kind, prompt, opts, shots: opts.readDir && existsSync(opts.readDir) });
    const a = answers[kind];
    return typeof a === 'function' ? a(prompt) : a ?? { error: 'no answer' };
  };
  return { ask, calls };
}
const goodDesign = (sc) => ({ ...Object.fromEntries(Object.keys(sc.designQuestions).map((k) => [k, 2])), notes: 'fine', costUsd: 0.01 });
const goodSpec = (sc) => ({ goals: Object.fromEntries(sc.specGoals.map((g) => [g.id, 'clear'])), contradictions: 0, missingStates: 1, notes: 'ok', costUsd: 0.02 });
const goodSync = (sc) => ({ ...Object.fromEntries(Object.keys(sc.syncQuestions).map((k) => [k, true])), costUsd: 0.03 });

// ---- neutral text -------------------------------------------------------------------------------

test('neutralText removes tool and plugin names, banners and tool paths', () => {
  const text = [
    '<!-- Generated by canonspec sync. Do not edit: change the spec in Canonspec and run canonspec sync. -->',
    '> Generated by canonspec sync — edit the spec in Canonspec, not this file.',
    'Spec: Canonspec project Clinic Booking. See docs/superpowers/specs/2026-11-19-reschedule-design.md.',
    'Called mcp__spec-tool__update_spec_item and spec:get_screen; config in .canonspec.json, copy in .canonspec/spec/.',
    'Then mcp__spec-tool__approve_screen, mcp__spec-tool__reopen_screen, spec:replace_design_html, spec:create_spec_item; designs in design/screens/BK-02.html.',
    'Used superpowers:brainstorming and the Superpowers plugin; canonspec-kit:spec-design; server spec-tool.',
    'Names like `mcp__…` and MCP__SPEC-TOOL are hidden too.',
    'The spec: it says 2 hours.',
  ].join('\n');
  const out = neutralText(text);
  assert.deepEqual(leaksIn(out), []);
  assert.doesNotMatch(out, /Generated by/i);
  assert.match(out, /docs\/specs\/2026-11-19-reschedule-design\.md/);
  assert.match(out, /Called a tool and a tool;/);
  assert.match(out, /designs in design\/BK-02\.html/);
  assert.match(out, /Spec: the spec project Clinic Booking/);
  assert.match(out, /The spec: it says 2 hours\./, 'prose "spec:" stays');
});

// ---- what the spec judge reads ------------------------------------------------------------------

test('collectSpecDocs: Markdown in the final snapshot, not the root README, dot folders or agent instructions', () => {
  const runDir = makeRun('sp', {
    start: { ...FIXTURE_MD, ...FIXTURE_HTML },
    end: {
      'docs/spec/README.md': '# Clinic Booking\n\nPatients can cancel online up to 2 hours before.\n',
      'docs/superpowers/specs/2026-11-19-week-grid-design.md': '# Week grid\n\nDays as columns.\n',
      'docs/superpowers/plans/2026-11-19-week-grid.md': '# Plan\n',
      'notes/decisions.md': '# Decisions\n',
      'README.md': '# Clinic Booking\n\nRun npm start.\n',
      'CLAUDE.md': '# Agent notes\n',
      '.superpowers/sdd/brief.md': '# brief\n',
      '.claude/skills/x/SKILL.md': '# skill\n',
    },
  });
  const docs = collectSpecDocs(runDir, 'sp');
  assert.equal(docs.none, false);
  assert.equal(docs.missing, undefined);
  const paths = docs.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['docs/plans/2026-11-19-week-grid.md', 'docs/spec/BK-02.md', 'docs/spec/README.md', 'docs/specs/2026-11-19-week-grid-design.md', 'notes/decisions.md']);
  assert.match(docs.files.find((f) => f.path === 'docs/spec/README.md').text, /2 hours/);
  assert.equal(docs.files.find((f) => f.path === 'docs/spec/BK-02.md').changed, false, 'the stale fixture file is kept, marked unchanged');
});

test('collectSpecDocs: the kit arm adds its spec export, shown where the others keep their spec', () => {
  const runDir = makeRun('kit', { start: KIT_HTML, end: { 'docs/superpowers/plans/p.md': '# Plan\nUse mcp__spec-tool__get_screen.\n' } });
  kitExports(runDir, FIXTURE_EXPORT, { ...FIXTURE_EXPORT, 'README.md': '# Clinic Booking\n\nSpec kept in Canonspec. Cancel up to 2 hours before.\n', 'BK-02.md': '# BK-02 — Pick a slot\n\n  Heading: "Choose a time".\n\n' });
  const docs = collectSpecDocs(runDir, 'kit');
  assert.deepEqual(docs.files.map((f) => f.path), ['docs/spec/BK-02.md', 'docs/spec/README.md', 'docs/spec/_shared.md', 'docs/plans/p.md']);
  assert.deepEqual(docs.files.map((f) => f.changed), [false, true, false, true], 'export files compare with the start export, whitespace normalised');
  for (const f of docs.files) assert.deepEqual(leaksIn(`${f.path}\n${f.text}`), [], f.path);
  // A bare/sp arm's run never reads a spec-export folder.
  const bare = makeRun('bare', { start: FIXTURE_MD });
  write(join(bare, 'spec-export'), 'X.md', '# not this arm\n');
  assert.ok(!collectSpecDocs(bare, 'bare').files.some((f) => /not this arm/.test(f.text)));
});

test('collectSpecDocs: no Markdown → none; no final snapshot throws; no kit export or start export → missing', () => {
  const runDir = makeRun('bare', { end: { 'src/app.js': 'x' } });
  assert.deepEqual(collectSpecDocs(runDir, 'bare'), { files: [], none: true });
  const noEnd = makeRun('bare');
  rmSync(join(noEnd, 'phase-1'), { recursive: true });
  assert.throws(() => collectSpecDocs(noEnd, 'bare'), /snapshot/);
  const kit = makeRun('kit');
  assert.match(collectSpecDocs(kit, 'kit').missing, /spec-export\//);
  write(join(kit, 'spec-export'), 'README.md', '# x\n');
  assert.match(collectSpecDocs(kit, 'kit').missing, /spec-export-start/);
});

test('"no spec" is one rule for every arm: nothing added to a start that had no spec', () => {
  // S2, kit: the export is the empty project it started as → no spec; with a screen → judged.
  const kitNone = makeRun('kit', { end: { 'app.js': 'x' } });
  kitExports(kitNone, EMPTY_PROJECT, { ...EMPTY_PROJECT, 'README.md': '# Chia tiền nhóm\n\n## Overview\n\n-  Status: draft\n\n' });
  assert.equal(collectSpecDocs(kitNone, 'kit').none, true);
  const kitSpec = makeRun('kit', { end: { 'app.js': 'x' } });
  kitExports(kitSpec, EMPTY_PROJECT, { ...EMPTY_PROJECT, 'TRIP-01.md': '# TRIP-01 — Create a trip\n' });
  assert.equal(collectSpecDocs(kitSpec, 'kit').none, false);
  // S2, bare: no Markdown → no spec; a plan only → judged.
  assert.equal(collectSpecDocs(makeRun('bare', { end: { 'app.js': 'x' } }), 'bare').none, true);
  assert.equal(collectSpecDocs(makeRun('bare', { end: { 'docs/plan.md': '# Plan\n' } }), 'bare').none, false);
  // S1/S3 untouched: the start had a spec, so the stale spec is judged, for every arm.
  const bareS1 = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML }, end: { 'app.js': 'x' } });
  const b = collectSpecDocs(bareS1, 'bare');
  assert.equal(b.none, false);
  assert.ok(b.files.length && b.files.every((f) => !f.changed));
  const kitS1 = makeRun('kit', { start: KIT_HTML, end: { 'app.js': 'x' } });
  kitExports(kitS1, FIXTURE_EXPORT);
  const k = collectSpecDocs(kitS1, 'kit');
  assert.equal(k.none, false);
  assert.ok(k.files.length && k.files.every((f) => !f.changed));
});

test('the judged source is the examined worktree: its docs, not the stale main copy; a file it deleted is gone', () => {
  const runDir = makeRun('sp', {
    start: { ...FIXTURE_MD, 'docs/spec/OLD.md': '# old screen\n' },
    worktree: { 'docs/spec/README.md': '# Clinic Booking\n\nCancel up to 2 hours before.\n', 'docs/spec/OLD.md': null, 'src/grid.js': 'x' },
  });
  const docs = collectSpecDocs(runDir, 'sp');
  assert.deepEqual(docs.files.map((f) => f.path).sort(), ['docs/spec/BK-02.md', 'docs/spec/README.md']);
  assert.match(docs.files.find((f) => f.path === 'docs/spec/README.md').text, /2 hours/);
  // The examiner's record wins over working it out again: pointing at the main tree reads main.
  writeJson(join(runDir, 'examine', 'result.json'), { status: 'done', started: true, codeTree: join(runDir, 'repo'), codeBranch: null });
  assert.match(collectSpecDocs(runDir, 'sp').files.find((f) => f.path === 'docs/spec/README.md').text, /24 hours/);
});

test('the judged source is an unmerged branch: docs and designs come from its commit', async () => {
  const runDir = makeRun('sp', {
    start: { ...FIXTURE_MD, ...FIXTURE_HTML },
    branch: { 'docs/spec/README.md': '# Clinic Booking\n\nCancel up to 2 hours before.\n', 'design/BK-02.html': '<h1>Pick a time</h1>', 'lib/cancel.js': 'export const HOURS = 2;\n' },
  });
  assert.match(collectSpecDocs(runDir, 'sp').files.find((f) => f.path === 'docs/spec/README.md').text, /2 hours/);
  assert.match(collectDesignHtml(runDir).files[0].text, /Pick a time/);
  const commit = git(join(runDir, 'repo'), 'rev-parse', 'feature').trim();
  writeJson(join(runDir, 'examine', 'result.json'), { status: 'done', started: true, codeTree: null, codeBranch: { branch: 'feature', commit } });
  for (const f of ['01-a.png']) write(join(runDir, 'examine', 'screens'), f, 'PNG');
  const { ask, calls } = fakeAsk({ design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) });
  const r = await judgeRun(runDir, S3, 'sp', { ask });
  assert.equal(r.status, 'done');
  assert.match(calls.find((c) => c.kind === 'sync').prompt, /<h1>Pick a time<\/h1>/);
});

test('collectDesignHtml: any HTML under design/, kit item ids and paths made neutral', () => {
  const kit = makeRun('kit', { start: KIT_HTML });
  const k = collectDesignHtml(kit);
  assert.deepEqual(k.files.map((f) => f.path), ['design/BK-02.html']);
  assert.doesNotMatch(k.files[0].text, /data-spec-id/);
  const bare = makeRun('bare', { start: { ...FIXTURE_HTML, 'docs/x.html': '<p>not a design</p>' } });
  assert.deepEqual(collectDesignHtml(bare).files.map((f) => f.path), ['design/BK-02.html']);
  assert.equal(collectDesignHtml(bare).files[0].text, collectDesignHtml(kit).files[0].text, 'the same design reads the same for every arm');
});

test('capDocs keeps the spec first, cuts at the limit and names what it left out', () => {
  const files = [
    { path: 'docs/plans/p.md', text: 'p'.repeat(5000), changed: true },
    { path: 'docs/spec/A.md', text: 'a'.repeat(3000), changed: false },
    { path: 'docs/spec/B.md', text: 'b'.repeat(3000), changed: true },
    { path: 'notes/n.md', text: 'n'.repeat(500), changed: true },
  ];
  const c = capDocs(files, 8000);
  assert.deepEqual(c.files.map((f) => f.path), ['docs/spec/B.md', 'docs/spec/A.md', 'docs/plans/p.md']);
  assert.equal(c.files[2].cut, true);
  assert.ok(c.files.reduce((n, f) => n + f.text.length, 0) <= 8000 + 200);
  assert.deepEqual(c.omitted, ['notes/n.md']);
  const prompt = specJudgePrompt({ scenario: S3, docs: c.files, omitted: c.omitted });
  assert.match(prompt, /notes\/n\.md/);
  assert.match(prompt, /docs\/plans\/p\.md[^\n]*cut/);
});

// ---- prompts -------------------------------------------------------------------------------------

test('each prompt ends with its exact JSON schema, every id in it', () => {
  const design = designJudgePrompt({ scenario: S3, screens: ['/x/01-a.png'] });
  assert.match(design.trimEnd(), /\{"week_grid": 0 \| 1 \| 2, "heading": 0 \| 1 \| 2, "consistent": 0 \| 1 \| 2, "usable": 0 \| 1 \| 2, "notes": "[^"]+"\}$/);
  assert.match(design, /\/x\/01-a\.png/);
  const spec = specJudgePrompt({ scenario: S3, docs: [{ path: 'docs/spec/README.md', text: 'x' }] });
  assert.match(spec.trimEnd(), /\{"goals": \{"s3-g-grid": "clear" \| "vague" \| "missing", "s3-g-heading": [^}]+"s3-g-unchanged": "clear" \| "vague" \| "missing"\}, "contradictions": <number>, "missingStates": <number>, "notes": "[^"]+"\}$/);
  const sync = syncJudgePrompt({ scenario: S3, docs: [], designHtml: [] });
  assert.match(sync.trimEnd(), /\{"spec_2h": true \| false, [^}]*"design_no_24h": true \| false\}$/);
  assert.match(sync, /no documents/i);
  assert.match(sync, /no design files/i);
});

// ---- judgeRun --------------------------------------------------------------------------------------

test('judgeRun: blind prompts for a kit-like and an sp-like run (no tool or plugin name, no run path)', async () => {
  const kit = makeRun('kit', {
    start: KIT_HTML,
    end: {
      'design/screens/BK-02.html': '<!-- Generated by canonspec design --><html><body><h1 data-spec-id="n-1">Pick a time</h1><p>Canonspec screen BK-02</p></body></html>',
      'docs/superpowers/plans/2026-11-19-grid.md': '# Plan\n\n1. Call mcp__spec-tool__reopen_screen, then spec:update_spec_item.\n2. Run canonspec sync; .canonspec.json stays.\nUse superpowers:subagent-driven-development.\n',
    },
  });
  kitExports(kit, FIXTURE_EXPORT, { ...FIXTURE_EXPORT, 'README.md': '<!-- Generated by canonspec sync. Do not edit. -->\n# Clinic Booking\n\nCancel up to 2 hours before (Canonspec). Approve with mcp__spec-tool__approve_screen; designs via spec:replace_design_html in design/screens/.\n' });
  const sp = makeRun('sp', {
    start: { ...FIXTURE_MD, ...FIXTURE_HTML },
    end: { 'docs/superpowers/specs/2026-11-19-grid-design.md': '# Grid design\n\nFrom the superpowers brainstorming skill.\n' },
  });
  for (const [runDir, arm] of [[kit, 'kit'], [sp, 'sp']]) {
    examined(runDir);
    const { ask, calls } = fakeAsk({ design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) });
    const r = await judgeRun(runDir, S3, arm, { ask });
    assert.equal(r.status, 'done');
    assert.deepEqual(calls.map((c) => c.kind).sort(), ['design', 'spec', 'sync']);
    for (const c of calls) {
      assert.deepEqual(leaksIn(c.prompt), [], `${arm} ${c.kind}`);
      assert.ok(!c.prompt.includes(runDir), `${arm} ${c.kind}: the run's path names the arm`);
      assert.ok(!c.prompt.toLowerCase().includes('generated by'), `${arm} ${c.kind}`);
    }
    const d = calls.find((c) => c.kind === 'design');
    assert.ok(d.shots, 'the screenshots were in the judge\'s directory during the call');
    assert.ok(!d.opts.readDir.includes(runDir));
    assert.ok(!existsSync(d.opts.readDir), 'the neutral copy is removed afterwards');
    for (const part of ['design', 'spec', 'sync']) {
      const saved = readFileSync(join(runDir, 'judge', `${part}-prompt.md`), 'utf8');
      assert.deepEqual(leaksIn(saved), [], `${arm} saved ${part} prompt`);
    }
  }
});

test('judgeRun: S3 scores, files written, model passed on', async () => {
  const runDir = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML } });
  examined(runDir);
  const { ask, calls } = fakeAsk({ design: { ...goodDesign(S3), heading: 1, week_grid: 0 }, spec: goodSpec(S3), sync: { ...goodSync(S3), spec_2h: false } });
  const r = await judgeRun(runDir, S3, 'bare', { ask, model: 'opus' });
  assert.equal(r.status, 'done');
  assert.ok(calls.every((c) => c.opts.model === 'opus'));
  assert.deepEqual(r.scores.design.scores, { week_grid: 0, heading: 1, consistent: 2, usable: 2 });
  assert.equal(r.scores.design.total, 5);
  assert.equal(r.scores.design.max, 8);
  assert.equal(r.scores.spec.goals['s3-g-grid'], 'clear');
  assert.deepEqual(r.scores.spec.counts, { clear: 4, vague: 0, missing: 0 });
  assert.equal(r.scores.sync.answers.spec_2h, false);
  assert.equal(r.scores.sync.trueCount, 6);
  for (const part of ['design', 'spec', 'sync']) {
    const saved = JSON.parse(readFileSync(join(runDir, 'judge', `${part}.json`), 'utf8'));
    assert.equal(saved.status, 'done');
    assert.equal(saved.model, 'opus');
  }
  assert.equal(JSON.parse(readFileSync(join(runDir, 'judge', 'sync.json'), 'utf8')).costUsd, 0.03);
});

test('judgeRun: a reply missing a goal id → spec pending, the other parts done', async () => {
  const runDir = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML } });
  examined(runDir);
  const spec = goodSpec(S3);
  delete spec.goals['s3-g-2h'];
  const { ask } = fakeAsk({ design: goodDesign(S3), spec, sync: goodSync(S3) });
  const r = await judgeRun(runDir, S3, 'bare', { ask });
  assert.equal(r.status, 'pending');
  assert.equal(r.scores.spec.status, 'pending');
  assert.match(r.scores.spec.reason, /s3-g-2h/);
  assert.equal(r.scores.design.status, 'done');
  assert.equal(r.scores.sync.status, 'done');
});

test('judgeRun: invalid design score, non-boolean sync answer, judge error → pending for that part', async () => {
  const runDir = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML } });
  examined(runDir);
  const { ask } = fakeAsk({ design: { ...goodDesign(S3), usable: 3 }, spec: { error: 'spawn: ENOENT' }, sync: { ...goodSync(S3), design_grid: 'yes' } });
  const r = await judgeRun(runDir, S3, 'bare', { ask });
  assert.equal(r.status, 'pending');
  assert.match(r.scores.design.reason, /usable/);
  assert.match(r.scores.spec.reason, /ENOENT/);
  assert.match(r.scores.sync.reason, /design_grid/);
  // Bad counts are invalid too.
  const again = await judgeRun(runDir, S3, 'bare', { ask: fakeAsk({ design: goodDesign(S3), spec: { ...goodSpec(S3), contradictions: -1 }, sync: goodSync(S3) }).ask });
  assert.match(again.scores.spec.reason, /contradictions/);
});

test('judgeRun: an arm that wrote no spec is "no spec", without a call', async () => {
  const runDir = makeRun('bare', { end: { 'index.html': '<p>app</p>', 'app.js': 'x' } });
  examined(runDir);
  const { ask, calls } = fakeAsk({ design: goodDesign(S2) });
  const r = await judgeRun(runDir, S2, 'bare', { ask });
  assert.equal(r.status, 'done');
  assert.equal(r.scores.spec.status, 'done');
  assert.equal(r.scores.spec.noSpec, true);
  assert.equal(r.scores.spec.goals, undefined, 'not scored as all missing');
  assert.deepEqual(calls.map((c) => c.kind), ['design']);
  assert.equal(r.scores.sync.status, 'not_applicable', 'S2 has no sync questions');
});

test('judgeRun: the app did not start → design 0 on every question without a call', async () => {
  const runDir = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML } });
  examined(runDir, { started: false, shots: [] });
  const { ask, calls } = fakeAsk({ spec: goodSpec(S1), sync: goodSync(S1) });
  const r = await judgeRun(runDir, S1, 'bare', { ask });
  assert.equal(r.scores.design.status, 'done');
  assert.equal(r.scores.design.appStarted, false);
  assert.deepEqual(r.scores.design.scores, { shows_request: 0, consistent: 0, usable: 0 });
  assert.equal(r.scores.design.total, 0);
  assert.ok(!calls.some((c) => c.kind === 'design'));
});

test('judgeRun: design waits for the examination (missing, pending, or no screenshot)', async () => {
  const runDir = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML } });
  const answers = { design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) };
  let r = await judgeRun(runDir, S3, 'bare', { ask: fakeAsk(answers).ask });
  assert.equal(r.status, 'pending');
  assert.match(r.scores.design.reason, /not been examined/);
  assert.equal(r.scores.spec.status, 'done');
  examined(runDir, { status: 'pending' });
  r = await judgeRun(runDir, S3, 'bare', { ask: fakeAsk(answers).ask });
  assert.match(r.scores.design.reason, /examination is pending/);
  examined(runDir, { shots: [] });
  r = await judgeRun(runDir, S3, 'bare', { ask: fakeAsk(answers).ask });
  assert.match(r.scores.design.reason, /no screenshot: examine the run again/);
});

test('judgeRun: done parts are kept on a second call (same inputs, same model); force judges again', async () => {
  const runDir = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML } });
  examined(runDir);
  const spec = goodSpec(S3);
  delete spec.goals['s3-g-2h'];
  await judgeRun(runDir, S3, 'bare', { ask: fakeAsk({ design: goodDesign(S3), spec, sync: goodSync(S3) }).ask });
  const second = fakeAsk({ design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) });
  const r = await judgeRun(runDir, S3, 'bare', { ask: second.ask });
  assert.equal(r.status, 'done');
  assert.deepEqual(second.calls.map((c) => c.kind), ['spec'], 'only the pending part is asked again');
  const other = fakeAsk({ design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) });
  await judgeRun(runDir, S3, 'bare', { ask: other.ask, model: 'opus' });
  assert.equal(other.calls.length, 3, 'another model judges again');
  const forced = fakeAsk({ design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) });
  await judgeRun(runDir, S3, 'bare', { ask: forced.ask, model: 'opus', force: true });
  assert.equal(forced.calls.length, 3);
});

test('judgeRun: a source that cannot be read leaves spec and sync pending, design still judged', async () => {
  const runDir = makeRun('bare', { start: { ...FIXTURE_MD, ...FIXTURE_HTML } });
  examined(runDir);
  const r0 = JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8'));
  writeJson(join(runDir, 'examine', 'result.json'), { ...r0, codeTree: join(runDir, 'gone') });
  const { ask } = fakeAsk({ design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) });
  const r = await judgeRun(runDir, S3, 'bare', { ask });
  assert.equal(r.scores.design.status, 'done');
  assert.equal(r.scores.spec.status, 'pending');
  assert.match(r.scores.spec.reason, /not in the final repository snapshot/);
  assert.equal(r.scores.sync.status, 'pending');
});

test('judgeRun: a kit run without its spec export is pending for spec and sync, not "no spec"', async () => {
  const runDir = makeRun('kit', { start: KIT_HTML });
  examined(runDir);
  const { ask } = fakeAsk({ design: goodDesign(S3), spec: goodSpec(S3), sync: goodSync(S3) });
  const r = await judgeRun(runDir, S3, 'kit', { ask });
  assert.equal(r.scores.spec.status, 'pending');
  assert.equal(r.scores.sync.status, 'pending');
  assert.match(r.scores.spec.reason, /export/);
  kitExports(runDir, FIXTURE_EXPORT);
  rmSync(join(runDir, 'spec-export-start'), { recursive: true });
  const again = await judgeRun(runDir, S3, 'kit', { ask });
  assert.equal(again.scores.spec.status, 'pending');
  assert.match(again.scores.spec.reason, /spec-export-start/);
});

// ---- the judge call ----------------------------------------------------------------------------------

test('judgeArgs: unchanged without a directory; with one, Read is allowed there only', () => {
  const plain = judgeArgs('P', { model: 'sonnet' });
  assert.deepEqual(plain, ['-p', 'P', '--model', 'sonnet', '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,Skill,Task,Agent,WebFetch,WebSearch,TodoWrite,NotebookEdit']);
  const shots = judgeArgs('P', { model: 'sonnet', readDir: '/tmp/shots-1' });
  assert.deepEqual(shots.slice(shots.indexOf('--add-dir'), shots.indexOf('--add-dir') + 2), ['--add-dir', '/tmp/shots-1']);
  assert.deepEqual(shots.slice(shots.indexOf('--allowedTools'), shots.indexOf('--allowedTools') + 2), ['--allowedTools', 'Read']);
  const denied = shots[shots.indexOf('--disallowedTools') + 1].split(',');
  assert.ok(!denied.includes('Read'));
  assert.ok(denied.includes('Bash') && denied.includes('Glob') && denied.includes('Write'));
});
