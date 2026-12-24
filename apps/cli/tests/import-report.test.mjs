import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareCounts, countInFile } from '../lib/import/count.mjs';
import { discoverSpecFolder } from '../lib/import/discover.mjs';
import { parseScreen } from '../lib/import/formats/ssot.mjs';
import { formatRunReport, formatScreenReport } from '../lib/import/report.mjs';
import { STRUCK_QA, STRUCK_SPEC } from './fixtures/ssot-struck.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ssot');
const read = (p) => readFileSync(p);

function load(id) {
  const files = discoverSpecFolder(FIX).screens.find((s) => s.screenId === id);
  const parsed = parseScreen(files, read);
  const counts = countInFile(
    read(files.spec).toString('utf8'),
    files.qa ? read(files.qa).toString('utf8') : null,
    files.boxes ? JSON.parse(read(files.boxes).toString('utf8')) : null,
  );
  return { files, ...parsed, counts };
}

for (const id of ['sc0101', 'sc0102']) {
  test(`countInFile on ${id} agrees with the parsed bundle`, () => {
    const { bundle, counts } = load(id);
    assert.deepEqual(compareCounts(counts, bundle), []);
    assert.deepEqual(counts.items, bundle.items.map((i) => i.key));
    assert.deepEqual(counts.acs, bundle.acs.map((a) => a.key));
    assert.ok(counts.items.length > 0 && counts.acs.length > 0 && counts.questions.length > 0);
  });
}

test('countInFile: sc0101 specifics (rules, anchors, questions)', () => {
  const { counts } = load('sc0101');
  assert.deepEqual(counts.br, ['BR-1', 'BR-2', 'BR-3']);
  assert.deepEqual(counts.ui, ['UI-1', 'UI-2']);
  assert.deepEqual(counts.questions, ['Q1', 'Q2', 'Q3', 'Q4', 'Q5']);
  assert.ok(counts.anchors.includes('A2'));
});

test('countInFile tolerates CRLF and a BOM', () => {
  const text = '﻿| ID | x |\r\n|---|---|\r\n| A1 | a |\r\n\r\n- **BR-1. T.**<a id="br-1"></a> x\r\n\r\n| AC | r |\r\n|---|---|\r\n| AC-1 | y |\r\n';
  const c = countInFile(text, null, null);
  assert.deepEqual(c.items, ['A1']);
  assert.deepEqual(c.br, ['BR-1']);
  assert.deepEqual(c.acs, ['AC-1']);
});

test('compareCounts: a dropped AC and an extra item are named', () => {
  const { bundle, counts } = load('sc0101');
  const copy = structuredClone(bundle);
  const dropped = copy.acs.pop().key;
  copy.items.push({ key: 'Z99', section: 'A', name: { vi: 'x' }, type: 'text', spec: { logic: '' } });
  const m = compareCounts(counts, copy);
  assert.deepEqual(m.find((x) => x.kind === 'acs'), { kind: 'acs', missingInBundle: [dropped], extraInBundle: [] });
  assert.deepEqual(m.find((x) => x.kind === 'items'), { kind: 'items', missingInBundle: [], extraInBundle: ['Z99'] });
});

test('compareCounts ignores MESSAGES and STATES rules', () => {
  const { bundle, counts } = load('sc0101');
  assert.ok(bundle.rules.some((r) => r.key === 'MESSAGES' || r.key === 'STATES'));
  assert.equal(compareCounts(counts, bundle).filter((m) => m.kind === 'br' || m.kind === 'ui').length, 0);
});

function screenReport(over = {}) {
  const { bundle, counts, notes } = load('sc0101');
  return {
    screenId: 'sc0101',
    version: '0.2.0',
    specPath: 'specs/sc0101/sc0101_SPEC.md',
    counts,
    mismatches: [],
    notes,
    status: 'written',
    server: {
      counts: {
        items: { created: 2, updated: 3, deleted: 0, unchanged: bundle.items.length - 5 },
        rules: { created: 0, updated: 0, deleted: 0, unchanged: 7 },
        acs: { created: 0, updated: 0, deleted: 0, unchanged: bundle.acs.length },
        questions: { created: 0, updated: 0, deleted: 0, unchanged: bundle.questions.length },
      },
      rulesByPrefix: { BR: 3, UI: 2, MESSAGES: 1, STATES: 1 },
      unresolved: [],
      deleted: [],
      sectionsRenamed: [],
      designsNotInFile: [],
      handMade: 0,
      designsReplaced: [],
      source: { added: [], changed: [], removed: [], restored: [], unchanged: 40 },
      newlyRewritten: [],
      stale: [],
      uncovered: [],
      previousCommit: null,
      commit: null,
    },
    historyUrl: 'http://localhost:3000/p/1/screens/9/history',
    ...over,
  };
}

test('formatScreenReport: layout lines', () => {
  const out = formatScreenReport(screenReport());
  assert.match(out, /^sc0101 {2}v0\.2\.0 {2}\(specs\/sc0101\/sc0101_SPEC\.md\)/);
  assert.match(out, /items {6}in file \d+ {3}written \d+ {3}\(created 2, updated 3, unchanged \d+\)/);
  assert.match(out, /anchors {4}in file/);
  assert.match(out, /rules {6}in file 5 {3}written 5 {3}\(BR 3, UI 2\)/);
  assert.match(out, /tables {5}MESSAGES 1, STATES 1/);
  assert.match(out, /AC {9}in file/);
  assert.match(out, /questions {2}in file 5 {3}written 5/);
  assert.match(out, /unresolved references: none/);
  assert.match(out, /skipped headings: "/);
  assert.match(out, /→ open: http:\/\/localhost:3000/);
  assert.match(out, /^ {2}source {5}pieces 40$/m);
  assert.doesNotMatch(out, /kept your edits|changed in both|deleted|renamed|stale|not shown anywhere|unclaimed/);
});

test('formatScreenReport: mismatch lines start with !; deleted keys, renamed sections and designs not in the file are listed', () => {
  const out = formatScreenReport(
    screenReport({
      status: 'blocked',
      mismatches: [{ kind: 'acs', missingInBundle: ['AC-9'], extraInBundle: ['AC-77'] }],
      deletedCovered: ['item:B8'],
      server: {
        counts: {}, unresolved: ['AC-3 → B99'],
        deleted: [{ kind: 'item', key: 'B9' }, { kind: 'ac', key: 'AC-40' }, { kind: 'item', key: 'B8' }, { kind: 'section', key: 'D' }],
        sectionsRenamed: [{ code: 'B', from: 'Nhập', to: 'Nhập liệu' }],
        designsNotInFile: ['old'], handMade: 2, designsReplaced: ['list'] },
    }),
  );
  const bang = out.split('\n').filter((l) => l.startsWith('!'));
  assert.equal(bang.length, 1);
  assert.match(bang[0], /acs/);
  assert.match(bang[0], /AC-9/);
  assert.match(bang[0], /AC-77/);
  assert.match(out, /not written/);
  assert.match(out, /^ {2}deleted \(not in the file any more\): B9, AC-40, D \(section\)$/m);
  assert.match(out, /^ {2}deleted \(rows edited in Canonspec now hold all of its source\): B8$/m);
  assert.match(out, /sections renamed: B "Nhập" → "Nhập liệu"/);
  assert.match(out, /unresolved references: AC-3 → B99/);
  assert.match(out, /design images not in the file, kept: old/);
  assert.match(out, /added by hand in Canonspec, untouched: 2/);
  assert.match(out, /design images replaced: list/);
  assert.doesNotMatch(out, /kept your edits|changed in both|--force to take/);
});

test('formatScreenReport: pieces mismatches say what is missing', () => {
  const out = formatScreenReport(
    screenReport({
      status: 'blocked',
      mismatches: [{ kind: 'pieces', missingInBundle: ['B1', 'Q1#state'], extraInBundle: [], unsourced: ['B1'], named: [{ element: 'Q1', piece: 'Q1#state' }] }],
    }),
  );
  assert.match(out, /^! pieces: no source piece for B1; Q1 names piece Q1#state, which the file does not have$/m);
  assert.doesNotMatch(out, /in file, not read/);
});

const kc = (n) => ({ created: 0, updated: 0, deleted: 0, unchanged: n });
const BD = 'abc12340c4e5f60718293a4b5c6d7e8f90a1b2c3';
const FF = 'def5678d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b';
function fixedScreen(over = {}, serverOver = {}) {
  return {
    screenId: 'sc0101', version: '0.6.0', specPath: 'specs/sc0101/sc0101_SPEC.md', status: 'written', mismatches: [], notes: [],
    counts: { items: ['A1', 'B1', 'B2'], anchors: ['A1', 'B1'], br: ['BR-1', 'BR-2'], ui: ['UI-1'], acs: ['AC-1', 'AC-2'], questions: ['Q1'] },
    unclaimed: [{ path: 'specs/sc0101/sc0101_SPEC.md', lines: [57, 57] }],
    server: {
      counts: { items: kc(3), acs: kc(2), questions: kc(1) },
      rulesByPrefix: { BR: 2, UI: 1, MESSAGES: 1 },
      unresolved: [], deleted: [], sectionsRenamed: [], designsNotInFile: [], handMade: 0, designsReplaced: [],
      source: { added: ['AC-8'], changed: ['AC-2', 'item:B2'], removed: ['BR-2'], restored: [], unchanged: 93 },
      newlyRewritten: [{ kind: 'item', key: 'B1' }],
      stale: [
        { kind: 'item', key: 'B1', pieces: [{ key: 'item:B1', removed: false }] },
        { kind: 'rule', key: 'BR-2', pieces: [{ key: 'BR-2', removed: true }] },
        { kind: 'ac', key: 'AC-2', pieces: [{ key: 'AC-2', removed: false }] },
      ],
      uncovered: ['related', 'crosscheck', 'history', 'item:A1', 'AC-1'],
      notRewritten: ['item:A1', 'AC-1'],
      staleDropped: ['legend'],
      previousCommit: BD, commit: FF,
      ...serverOver,
    },
    ...over,
  };
}

test('formatScreenReport: the source block, exactly', () => {
  assert.equal(
    formatScreenReport(fixedScreen()),
    [
      'sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)  abc1234..def5678',
      '  items      in file 3   written 3   (unchanged 3)',
      '  anchors    in file 2   written 2',
      '  rules      in file 3   written 3   (BR 2, UI 1)',
      '  tables     MESSAGES 1',
      '  AC         in file 2   written 2   (unchanged 2)',
      '  questions  in file 1   written 1   (unchanged 1)',
      '  unresolved references: none',
      '  source     pieces 96   added 1 (AC-8)   changed 2 (AC-2, item:B2)   removed 1 (BR-2)',
      '  edited in Canonspec since the last import, now kept as rewritten: B1',
      '  stale (source changed): B1 ← item:B1;  AC-2 ← AC-2',
      '  stale (source removed): BR-2',
      '  not shown anywhere: related, crosscheck, history',
      '  not rewritten yet: item:A1, AC-1',
      '  dropped but changed in the file: legend',
      '  unclaimed text: specs/sc0101/sc0101_SPEC.md lines 57–57',
    ].join('\n'),
  );
});

test('formatScreenReport: the commit range on a first sync, dirty, outside git; unclaimed in yellow with colour', () => {
  const head = (r, opts) => formatScreenReport(r, opts).split('\n')[0];
  assert.equal(head(fixedScreen({}, { previousCommit: null })), 'sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)  at def5678');
  assert.equal(head(fixedScreen({}, { previousCommit: FF })), 'sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)  at def5678');
  assert.equal(head(fixedScreen({ dirty: true })), 'sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)  abc1234..def5678 (dirty)');
  assert.equal(head(fixedScreen({}, { previousCommit: null, commit: null })), 'sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)');
  // No server answer (blocked, offline dry run): the run's commit.
  assert.equal(head(fixedScreen({ server: undefined, commit: FF, status: 'blocked' })), 'sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)  at def5678');
  const colored = formatScreenReport(fixedScreen(), { color: true });
  assert.ok(colored.includes('\x1b[33m  unclaimed text: specs/sc0101/sc0101_SPEC.md lines 57–57\x1b[39m'));
  assert.equal(colored.replace(/\x1b\[\d+m/g, ''), formatScreenReport(fixedScreen()));
});

test('formatScreenReport: lists longer than 10 keys stop at 10; a stale row with only some pieces removed names them', () => {
  const keys = Array.from({ length: 13 }, (_, i) => `AC-${i + 1}`);
  const out = formatScreenReport(
    fixedScreen({}, {
      source: { added: keys, changed: [], removed: [], restored: ['BR-9'], unchanged: 0 },
      uncovered: keys,
      notRewritten: [],
      staleDropped: [],
      stale: [{ kind: 'item', key: 'B4', pieces: [{ key: 'item:B4', removed: false }, { key: 'data:B4', removed: true }, { key: 'display:B4', removed: false }] }],
      newlyRewritten: [],
    }),
  );
  assert.match(out, /^ {2}source {5}pieces 14 {3}added 13 \(AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, … and 3 more\) {3}restored 1 \(BR-9\)$/m);
  assert.match(out, /^ {2}not shown anywhere: AC-1, .*AC-10, … and 3 more$/m);
  assert.match(out, /^ {2}stale \(source changed\): B4 ← item:B4, display:B4$/m);
  assert.match(out, /^ {2}stale \(source removed\): B4 ← data:B4$/m);
  assert.doesNotMatch(out, /edited in Canonspec since/);
});

test('formatScreenReport: a dry run says would write; an edited row makes written fall below the file count', () => {
  const out = formatScreenReport(screenReport({ status: 'dry-run', historyUrl: undefined }));
  assert.match(out, /rules {6}in file 5 {3}would write 5/);
  assert.match(out, /dry run: nothing written/);
});

test('formatRunReport: project result lines', () => {
  const out = formatRunReport({
    screens: [],
    project: {
      unclaimed: [{ path: 'docs/glossary.md', lines: [3, 4] }],
      server: {
        sharedSpecs: { created: 1, updated: 0, deleted: 0, unchanged: 1 }, actors: { created: 0, updated: 0, deleted: 0, unchanged: 0 }, overview: 'created',
        skipped: ['docs/empty: the file has no text; left as it is'], keptNotInFile: [{ kind: 'shared', key: '_common/old' }], sharedLinkedItems: 0, unresolved: [],
        covered: [{ kind: 'shared', key: '_common/loan' }, { kind: 'actor', key: 'Admin' }],
        source: { added: [], changed: ['_common/messages#BR-1'], removed: [], restored: [], unchanged: 9 },
        newlyRewritten: [{ kind: 'actor', key: 'Admin' }],
        stale: [{ kind: 'shared', key: '_common/messages', pieces: [{ key: '_common/messages#BR-1', removed: false }] }],
        uncovered: ['docs/screen-flow#top', '_common/messages#top'],
        notRewritten: ['_common/messages#top'],
        staleDropped: ['docs/glossary#top'],
      },
    },
  });
  assert.match(out, /project: shared specs 2 \(created 1, unchanged 1\); actors 0; overview created/);
  assert.match(out, /^ {2}source {5}pieces 10 {3}changed 1 \(_common\/messages#BR-1\)$/m);
  assert.match(out, /^ {2}edited in Canonspec since the last import, now kept as rewritten: Admin \(actor\)$/m);
  assert.match(out, /^ {2}stale \(source changed\): _common\/messages \(shared\) ← _common\/messages#BR-1$/m);
  assert.match(out, /^ {2}not shown anywhere: docs\/screen-flow#top$/m);
  assert.match(out, /^ {2}not rewritten yet: _common\/messages#top$/m);
  assert.match(out, /^ {2}dropped but changed in the file: docs\/glossary#top$/m);
  assert.match(out, /^ {2}unclaimed text: docs\/glossary\.md lines 3–4$/m);
  assert.match(out, /skipped: docs\/empty: the file has no text; left as it is/);
  assert.match(out, /not in the folder, left alone: _common\/old \(shared\)/);
  assert.match(out, /^ {2}kept, every piece rewritten elsewhere: _common\/loan \(shared\), Admin \(actor\)$/m);
  assert.doesNotMatch(out, /kept your edits|changed in both/);
});

test('formatRunReport: the source of the run, and what closing the sync said', () => {
  const base = { screens: [], project: { notes: [] } };
  const source = { ref: 'HEAD~1', commit: FF, dirty: false, repoUrl: 'https://github.com/org/repo', folderPath: 'specs-x/' };
  assert.match(formatRunReport({ ...base, source }), /^Source: HEAD~1 @ def5678 \(https:\/\/github\.com\/org\/repo\)$/m);
  assert.match(formatRunReport({ ...base, source: { ...source, ref: null, dirty: true, repoUrl: null } }), /^Source: working tree @ def5678 \(dirty\)$/m);
  assert.doesNotMatch(formatRunReport({ ...base, source: { ref: null, commit: null, dirty: false, repoUrl: null, folderPath: null } }), /Source:/);
  assert.match(formatRunReport({ ...base, finish: { syncId: 's', commit: FF, previousCommit: null, removedScreens: ['sc0199'] } }), /^screens no longer in the folder: sc0199$/m);
  assert.doesNotMatch(formatRunReport({ ...base, finish: { syncId: 's', commit: FF, previousCommit: null, removedScreens: [] } }), /no longer/);
  assert.match(formatRunReport({ ...base, finish: { skipped: 'nothing was written' } }), /^source sync: not recorded \(nothing was written\)$/m);
  assert.match(formatRunReport({ ...base, finish: { error: 'no such run' } }), /^source sync: failed: no such run$/m);
});

test('formatScreenReport: dry run without server, and failed with error', () => {
  const dry = formatScreenReport(screenReport({ server: undefined, status: 'dry-run', historyUrl: undefined }));
  assert.match(dry, /dry run/);
  assert.match(dry, /items {6}in file \d+/);
  assert.doesNotMatch(dry, /written \d+ {3}\(created/);
  const failed = formatScreenReport(screenReport({ server: undefined, status: 'failed', error: 'boom' }));
  assert.match(failed, /failed: boom/);
});

test('formatRunReport joins screens and summarises', () => {
  const ok = screenReport();
  const bad = screenReport({ screenId: 'sc0102', status: 'failed', error: 'x', server: undefined });
  const out = formatRunReport({ screens: [ok, bad], project: { notes: [] } });
  assert.match(out, /sc0101/);
  assert.match(out, /sc0102/);
  assert.match(out, /2 screens: 1 written, 1 failed/);
});

test('screen report: keys struck out in the file are listed as struck-out', () => {
  const dir = join(FIX, 'specs', 'sc0103');
  const files = { screenId: 'sc0103', root: FIX, spec: join(dir, 'sc0103_SPEC.md'), qa: join(dir, 'sc0103_QA.md'), boxes: null };
  const texts = { [files.spec]: STRUCK_SPEC, [files.qa]: STRUCK_QA };
  const { notes } = parseScreen(files, (p) => texts[p]);
  const out = formatScreenReport(screenReport({ notes }));
  assert.match(out, /^ {2}struck-out \(6\): BR-2; UI-2; A2; A3; AC-2; Q2$/m);
});
