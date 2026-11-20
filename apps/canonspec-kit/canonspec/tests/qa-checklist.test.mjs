import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync as rmSyncReal } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  FIELDS, HEADERS, parseCsv, toCsv, stripRefs, acVersion, rowFromAc,
  columnsFromHeader, mergeChecklist, setResult, summarize, VIEWPOINTS,
} from '../../plugins/canonspec/skills/qa-checklist/scripts/checklist-core.mjs';
import { readChecklist, writeChecklist, checklistPath } from '../../plugins/canonspec/skills/qa-checklist/scripts/checklist.mjs';

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../evals/fixture.json', import.meta.url)), 'utf8'));
const cartAc1 = fixture.acceptanceCriteria.scr_cart01[0];

const ac = (code, over = {}) => ({
  id: `id_${code}`, code, section: 'S', sectionId: 's1', given: 'g', when: 'w', then: 't',
  verify: 'auto', status: 'confirmed', targets: [{ id: 'n1', code: '#1', name: 'Btn' }], ...over,
});
const rowFor = (a, person = {}) => {
  const fields = { ...rowFromAc(a), acVersion: acVersion(a), ...person };
  return { fields, extra: {} };
};

test('toCsv/parseCsv round-trip', () => {
  const cells = ['a,b', 'say "hi"', 'line1\nline2', ' pad ', '日本語', 'Tiếng Việt'];
  const csv = toCsv([cells]);
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.endsWith('\r\n'));
  assert.deepEqual(parseCsv(csv), [cells]);
});

test('parseCsv reads an Excel ;-separated file without BOM', () => {
  assert.deepEqual(parseCsv('AC;Result\r\nAC-1;Pass\r\n'), [['AC', 'Result'], ['AC-1', 'Pass']]);
});

test('stripRefs', () => {
  assert.equal(stripRefs('Tap [@Apply ·BR-2](spec:node/n1)\nnow'), 'Tap Apply ·BR-2 now');
});

test('acVersion is stable and changes with content or targets', () => {
  const a = ac('AC-1', { targets: [{ id: 'b' }, { id: 'a' }] });
  const b = ac('AC-1', { targets: [{ id: 'a' }, { id: 'b' }] });
  assert.equal(acVersion(a), acVersion(b));
  assert.equal(acVersion(a).length, 9);
  assert.notEqual(acVersion(a), acVersion({ ...a, then: 'other' }));
  assert.notEqual(acVersion(a), acVersion({ ...a, targets: [{ id: 'a' }] }));
});

test('rowFromAc', () => {
  const r = rowFromAc(cartAc1);
  assert.equal(r.target, 'Quantity stepper (#1)');
  assert.equal(r.acStatus, 'confirmed');
  assert.equal(r.check, 'auto');
  assert.equal(r.result, 'Not run');
  assert.equal(r.testedBy, '');
});

test('columnsFromHeader recognises vi and ja headers and keeps unknown ones', () => {
  assert.deepEqual(columnsFromHeader(['AC', 'Kết quả', 'Tester ghi chú']).map((c) => c.field), ['ac', 'result', null]);
  assert.equal(columnsFromHeader(['備考'])[0].field, 'note');
  assert.equal(columnsFromHeader(['X'], { X: 'note' })[0].field, 'note');
});

test('merge: unchanged AC keeps the person\'s result', () => {
  const a = ac('AC-1');
  const { rows, counts } = mergeChecklist([rowFor(a, { result: 'Pass', date: '2026-11-18', note: 'ok' })], [a]);
  assert.equal(counts.kept, 1);
  assert.equal(rows[0].fields.result, 'Pass');
  assert.equal(rows[0].fields.date, '2026-11-18');
  assert.equal(rows[0].fields.note, 'ok');
});

test('merge: an unchanged AC refreshes every AC-owned field', () => {
  const a = ac('AC-1');
  const old = rowFor(a, { result: 'Pass' });
  old.fields.given = 'stale'; old.fields.target = 'stale'; old.fields.acStatus = 'suggested (unconfirmed)'; old.fields.check = 'manual';
  const { rows } = mergeChecklist([old], [a]);
  assert.equal(rows[0].fields.given, 'g');
  assert.equal(rows[0].fields.target, 'Btn (#1)');
  assert.equal(rows[0].fields.acStatus, 'confirmed');
  assert.equal(rows[0].fields.check, 'auto');
  assert.equal(rows[0].fields.result, 'Pass');
});

test('merge: a row without an AC version is kept and gets the version filled in', () => {
  const a = ac('AC-1');
  const old = rowFor(a, { result: 'Pass', note: 'ok' });
  old.fields.acVersion = '';
  const { rows, counts } = mergeChecklist([old], [a]);
  assert.equal(counts.kept, 1);
  assert.equal(counts.retest, 0);
  assert.equal(rows[0].fields.result, 'Pass');
  assert.equal(rows[0].fields.acVersion, acVersion(a));
});

test('merge: changed AC goes to Retest with the old result in Note', () => {
  const a = ac('AC-1');
  const old = rowFor(a, { result: 'Pass', date: '2026-11-18', note: 'ok' });
  const { rows, counts } = mergeChecklist([old], [ac('AC-1', { then: 'new' })]);
  assert.equal(rows[0].fields.result, 'Retest');
  assert.equal(rows[0].fields.note, 'was: Pass 2026-11-18 | ok');
  assert.equal(rows[0].fields.then, 'new');
  assert.equal(counts.retest, 1);
});

test('merge: changed AC that was never run stays Not run', () => {
  const old = rowFor(ac('AC-1'));
  const { rows, counts } = mergeChecklist([old], [ac('AC-1', { then: 'new' })]);
  assert.equal(rows[0].fields.result, 'Not run');
  assert.equal(counts.retest, 0);
});

test('merge: AC gone from Canonspec is kept as removed', () => {
  const { rows, counts } = mergeChecklist([rowFor(ac('AC-1'), { result: 'Pass' })], [ac('AC-2')]);
  assert.equal(counts.removed, 1);
  assert.equal(counts.added, 1);
  assert.deepEqual(rows.map((r) => r.fields.ac), ['AC-2', 'AC-1']);
  assert.equal(rows[1].fields.acStatus, 'removed');
  assert.equal(rows[1].fields.result, 'Pass');
});

test('merge: new AC is added as Not run', () => {
  const { rows, counts } = mergeChecklist([], [ac('AC-1')]);
  assert.equal(counts.added, 1);
  assert.equal(rows[0].fields.result, 'Not run');
  assert.equal(rows[0].fields.acVersion, acVersion(ac('AC-1')));
});

test('merge: hand rows and duplicate codes are kept at the end with a warning', () => {
  const a = ac('AC-1');
  const hand = { fields: { ...rowFromAc(a), ac: '', note: 'mine' }, extra: {} };
  const dup = rowFor(a, { note: 'dup' });
  const { rows, warnings } = mergeChecklist([hand, rowFor(a), dup], [a]);
  assert.ok(warnings.includes('AC-1 appears twice; the second row is kept as a hand row'));
  assert.deepEqual(rows.map((r) => r.fields.note), ['', 'mine', 'dup']);
});

test('merge: counts.manual is the hand rows kept (no AC code, or a duplicate code)', () => {
  const a = ac('AC-1', { verify: 'manual' });
  const b = ac('AC-2', { verify: 'manual' });
  const hand = { fields: { ...rowFromAc(a), ac: '', note: 'mine' }, extra: {} };
  const dup = rowFor(a, { note: 'dup' });
  assert.equal(mergeChecklist([], [a, b]).counts.manual, 0, 'verify=manual AC are not hand rows');
  assert.equal(mergeChecklist([hand, rowFor(a), dup], [a, b]).counts.manual, 2);
});

test('merge: an unknown result is left as typed', () => {
  const a = ac('AC-1');
  const { rows } = mergeChecklist([rowFor(a, { result: 'OK' })], [a]);
  assert.equal(rows[0].fields.result, 'OK');
});

test('setResult refuses Retest and unknown codes', () => {
  const rows = [rowFor(ac('AC-1'))];
  assert.throws(() => setResult(rows, 'AC-1', { result: 'Retest', date: 'd' }));
  assert.throws(() => setResult(rows, 'AC-9', { result: 'Pass', date: 'd' }));
  const out = setResult(rows, 'AC-1', { result: 'Pass', date: '2026-11-18', note: 'n' });
  assert.equal(out[0].fields.result, 'Pass');
  assert.equal(out[0].fields.note, 'n');
  assert.equal(out[0].fields.testedBy, '');
});

test('summarize separates fails on unconfirmed AC', () => {
  const rows = [
    rowFor(ac('AC-1'), { result: 'Fail' }),
    rowFor(ac('AC-2', { status: 'suggested' }), { result: 'Fail' }),
    rowFor(ac('AC-3'), { result: 'Blocked' }),
    rowFor(ac('AC-4'), { result: 'OK' }),
    { fields: { ...rowFor(ac('AC-5'), { result: 'Fail' }).fields, acStatus: 'removed' }, extra: {} },
    { fields: { ...rowFor(ac('AC-6'), { result: 'Fail' }).fields, ac: '', acStatus: '' }, extra: {} },
  ];
  const s = summarize(rows);
  assert.equal(s.total, 6);
  assert.deepEqual(s.fails, ['AC-1']);
  assert.equal(s.byResult.Fail, 4);
  assert.deepEqual(s.unconfirmedFails, ['AC-2']);
  assert.deepEqual(s.blocked, ['AC-3']);
  assert.equal(s.byResult.OK, 1);
});

test('toCsv quotes a cell with ; so the header separator survives', () => {
  const csv = toCsv([['A;B;C', 'D;E'], ['1', '2']]);
  assert.deepEqual(parseCsv(csv), [['A;B;C', 'D;E'], ['1', '2']]);
});

test('summarize lists each fail code once', () => {
  const r = rowFor(ac('AC-1'), { result: 'Fail' });
  assert.deepEqual(summarize([r, r]).fails, ['AC-1']);
});

test('merge: a hand-typed AC code is normalised so setResult finds it', () => {
  const a = ac('AC-1');
  const { rows } = mergeChecklist([rowFor(a, { ac: ' AC-1 ' })], [a]);
  assert.equal(rows[0].fields.ac, 'AC-1');
  assert.equal(setResult(rows, 'AC-1', { result: 'Pass' })[0].fields.result, 'Pass');
});

// ---- command line ----
const CLI = fileURLToPath(new URL('../../plugins/canonspec/skills/qa-checklist/scripts/checklist.mjs', import.meta.url));
const teamCfg = { version: 1, server: 'https://canonspec.example.com', keyEnv: 'SPEC_TOOL_KEY', projects: ['p1'] };
const repo = (cfg = teamCfg) => {
  const d = mkdtempSync(join(tmpdir(), 'cl-'));
  writeFileSync(join(d, '.canonspec.json'), JSON.stringify(cfg));
  return d;
};
const run = (cwd, args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8' });
const acJson = JSON.stringify({ items: [cartAc1] });
const exportCart = (d, extra = []) => run(d, ['export', '--screen', 'CART-01', '--ac', '-', ...extra], acJson);

test('export creates qa/CART-01/checklist.csv from the fixture AC', () => {
  const d = repo();
  const r = exportCart(d);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.counts.added, 1);
  const text = readFileSync(join(d, 'qa/CART-01/checklist.csv'), 'utf8');
  assert.ok(text.startsWith('\ufeff'));
  assert.deepEqual(parseCsv(text)[0], FIELDS.map((f) => HEADERS.en[f]));
});

test('export honours qaDir and --lang vi', () => {
  const d = repo({ ...teamCfg, qaDir: 'tests/qa' });
  const r = exportCart(d, ['--lang', 'vi']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(parseCsv(readFileSync(join(d, 'tests/qa/CART-01/checklist.csv'), 'utf8'))[0].includes('Điều kiện'));
});

test('export keeps a hand-edited ;-separated CL and writes it back with semicolons', () => {
  const d = repo();
  mkdirSync(join(d, 'qa/CART-01'), { recursive: true });
  const f = join(d, 'qa/CART-01/checklist.csv');
  writeFileSync(f, `AC;Result;Date\r\n${cartAc1.code};Pass;2026-11-18\r\n`);
  const r = exportCart(d);
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(f, 'utf8');
  assert.ok(text.startsWith('\ufeffAC;Result;Date;'), text.slice(0, 40));
  const t = parseCsv(text);
  assert.ok(t[0].slice(0, 3).join() === 'AC,Result,Date');
  assert.deepEqual(t[1].slice(0, 3), [cartAc1.code, 'Pass', '2026-11-18']);
});

test('export uses template.csv with its map', () => {
  const d = repo();
  mkdirSync(join(d, 'qa'), { recursive: true });
  writeFileSync(join(d, 'qa/template.csv'), 'No,Test case,Expected,Status,Remarks\r\n');
  writeFileSync(join(d, 'qa/template-map.json'), JSON.stringify({ No: 'ac', 'Test case': 'when', Expected: 'then', Status: 'result', Remarks: 'note' }));
  const r = exportCart(d);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(parseCsv(readFileSync(join(d, 'qa/CART-01/checklist.csv'), 'utf8'))[0].join(), 'No,Test case,Expected,Status,Remarks,AC status,Evidence,Tested by,Environment,AC version');
});

test('export refuses a template without a map', () => {
  const d = repo();
  mkdirSync(join(d, 'qa'), { recursive: true });
  writeFileSync(join(d, 'qa/template.csv'), 'No,Test case\r\n');
  const r = exportCart(d);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /template\.csv has no template-map\.json yet; map its columns first/);
});

test('set-result writes one row', () => {
  const d = repo();
  exportCart(d);
  const r = run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Fail', '--note', 'broken']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).result, 'Fail');
  const s = JSON.parse(run(d, ['summary', '--screen', 'CART-01']).stdout);
  assert.equal(s.byResult.Fail, 1);
  assert.deepEqual(s.fails, [cartAc1.code]);
});

test('template-columns reports no template', () => {
  const r = run(repo(), ['template-columns']);
  const o = JSON.parse(r.stdout);
  assert.equal(o.template, null);
  assert.deepEqual(o.fields, FIELDS);
  assert.deepEqual(o.checklists, []);
});

test('template-columns lists the existing CLs, sorted, under qaDir', () => {
  const d = repo();
  for (const s of ['PAY-01', 'CART-01']) {
    mkdirSync(join(d, 'qa', s), { recursive: true });
    writeFileSync(join(d, 'qa', s, 'checklist.csv'), 'AC,Result\r\n');
  }
  mkdirSync(join(d, 'qa/EMPTY-01'), { recursive: true }); // a screen folder with no CL
  writeFileSync(join(d, 'qa/template.csv'), 'No,Expected\r\n');
  const r = run(d, ['template-columns']);
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.deepEqual(o.template, ['No', 'Expected']);
  assert.deepEqual(o.checklists, ['qa/CART-01/checklist.csv', 'qa/PAY-01/checklist.csv']);

  const t = repo({ ...teamCfg, qaDir: 'tests/qa' });
  assert.equal(exportCart(t).status, 0);
  mkdirSync(join(t, 'qa/PAY-01'), { recursive: true }); // outside qaDir: not counted
  writeFileSync(join(t, 'qa/PAY-01/checklist.csv'), 'AC\r\n');
  const o2 = JSON.parse(run(t, ['template-columns']).stdout);
  assert.equal(o2.template, null);
  assert.deepEqual(o2.checklists, ['tests/qa/CART-01/checklist.csv']);
});

test('invalid screen code is refused before touching the disk', () => {
  const d = repo();
  const r = run(d, ['export', '--screen', '../x', '--ac', '-'], acJson);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /invalid screen code/);
  assert.equal(existsSync(join(d, 'qa')), false);
});

test('readChecklist drops all-empty rows', () => {
  const d = repo();
  const f = join(d, 'c.csv');
  writeFileSync(f, 'AC,Result\r\nAC-1,Pass\r\n,\r\n\r\n');
  assert.equal(readChecklist(f).rows.length, 1);
});

test('writeChecklist reports a locked file plainly', () => {
  const d = repo();
  const f = join(d, 'c.csv');
  const fs = {
    mkdirSync() {}, writeFileSync(p, s) { writeFileSync(p, s); },
    renameSync() { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); },
    rmSync(p, o) { rmSyncReal(p, o); },
  };
  assert.throws(() => writeChecklist(f, [], { columns: [{ header: 'AC', field: 'ac' }], fs }), /is locked; close it in Excel/);
  assert.deepEqual(readdirSync(d).filter((n) => n.endsWith('.tmp')), []);
  assert.equal(typeof checklistPath, 'function');
});

// ---- template and map round trips ----
const mapTemplate = (d, header, map) => {
  mkdirSync(join(d, 'qa'), { recursive: true });
  writeFileSync(join(d, 'qa/template.csv'), header + '\r\n');
  writeFileSync(join(d, 'qa/template-map.json'), JSON.stringify(map));
};
const TMAP = { No: 'ac', 'Test case': 'when', Expected: 'then', Status: 'result', Remarks: 'note' };
const clFile = (d) => join(d, 'qa/CART-01/checklist.csv');

test('re-exporting a template CL keeps one AC version column and turns a changed AC into Retest', () => {
  const d = repo();
  mapTemplate(d, 'No,Test case,Expected,Status,Remarks', TMAP);
  exportCart(d);
  run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Pass']);
  exportCart(d);
  assert.equal(parseCsv(readFileSync(clFile(d), 'utf8'))[0].join(), 'No,Test case,Expected,Status,Remarks,AC status,Evidence,Tested by,Environment,AC version');
  const changed = JSON.stringify({ items: [{ ...cartAc1, then: 'something else entirely' }] });
  const r = run(d, ['export', '--screen', 'CART-01', '--ac', '-'], changed);
  assert.equal(JSON.parse(r.stdout).counts.retest, 1);
  assert.equal(parseCsv(readFileSync(clFile(d), 'utf8'))[0].length, 10);
  assert.equal(parseCsv(readFileSync(clFile(d), 'utf8'))[1][3], 'Retest');
});

test('a default CL keeps its results after a template and map are added', () => {
  const d = repo();
  exportCart(d);
  mapTemplate(d, 'No,Test case,Expected,Status,Remarks', TMAP);
  run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Pass']);
  const r = exportCart(d);
  assert.equal(JSON.parse(r.stdout).counts.added, 0);
  const s = JSON.parse(run(d, ['summary', '--screen', 'CART-01']).stdout);
  assert.deepEqual(s.byResult, { Pass: 1 });
  assert.equal(parseCsv(readFileSync(clFile(d), 'utf8'))[0].filter((h) => h === 'AC').length, 1);
});

test('a map without ac does not duplicate rows on re-export', () => {
  const d = repo();
  mapTemplate(d, 'Test case,Expected,Status', { 'Test case': 'when', Expected: 'then', Status: 'result' });
  exportCart(d);
  exportCart(d);
  const t = parseCsv(readFileSync(clFile(d), 'utf8'));
  assert.equal(t.length, 2);
  assert.equal(t[0].join(), 'Test case,Expected,Status,AC,AC status,Evidence,Tested by,Environment,AC version');
});

// ---- final review fixes ----
const csvOf = (d) => parseCsv(readFileSync(clFile(d), 'utf8'));

test('export appends AC status, Result and Environment to a template that lacks them', () => {
  const d = repo();
  mapTemplate(d, 'No,Expected result,Tester', { No: 'ac', 'Expected result': 'then', Tester: 'testedBy' });
  const r = exportCart(d);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(csvOf(d)[0].join(), 'No,Expected result,Tester,AC status,Result,Evidence,Environment,AC version');
  const s = run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Fail', '--env', 'staging']);
  assert.equal(s.status, 0, s.stderr);
  const sum = JSON.parse(run(d, ['summary', '--screen', 'CART-01']).stdout);
  assert.deepEqual(sum.byResult, { Fail: 1 });
  assert.deepEqual(sum.fails, [cartAc1.code]);
});

test('set-result refuses a field the checklist has no column for, and writes nothing', () => {
  const d = repo();
  mkdirSync(join(d, 'qa/CART-01'), { recursive: true });
  const before = `AC,Result\r\n${cartAc1.code},Not run\r\n`;
  writeFileSync(clFile(d), before);
  const r = run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Fail', '--note', 'broken']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no column for Note/);
  assert.equal(readFileSync(clFile(d), 'utf8'), before);
  // No Result column at all: refused too, never a silent success.
  writeFileSync(clFile(d), `AC,Expected\r\n${cartAc1.code},x\r\n`);
  const r2 = run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Pass']);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /no column for Result/);
  // The default date is written only where there is a Date column: no error without one.
  writeFileSync(clFile(d), before);
  const r3 = run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Pass']);
  assert.equal(r3.status, 0, r3.stderr);
});

test('a template-map.json that is not JSON, or maps to an unknown field, is refused by name', () => {
  const d = repo();
  mkdirSync(join(d, 'qa'), { recursive: true });
  writeFileSync(join(d, 'qa/template.csv'), 'No,Expected\r\n');
  writeFileSync(join(d, 'qa/template-map.json'), '{ "No": "ac", ');
  const r = exportCart(d);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /template-map\.json is not valid JSON/);
  writeFileSync(join(d, 'qa/template-map.json'), JSON.stringify({ No: 'ac', Expected: 'expected' }));
  const r2 = exportCart(d);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /template-map\.json: "Expected" maps to "expected", which is not one of the fields/);
  writeFileSync(join(d, 'qa/template-map.json'), '["ac"]');
  const r3 = run(d, ['template-columns']);
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /template-map\.json must be one JSON object/);
});

test('setResult clears the old Note and Evidence on a new result unless given', () => {
  const rows = [rowFor(ac('AC-1'), { result: 'Fail', note: 'plus stays enabled', evidence: 'evidence/2026-11-17/AC-1.png' })];
  const out = setResult(rows, 'AC-1', { result: 'Pass', date: '2026-11-18' });
  assert.equal(out[0].fields.note, '');
  assert.equal(out[0].fields.evidence, '');
  const kept = setResult(rows, 'AC-1', { result: 'Fail', note: 'n', evidence: 'e.png' });
  assert.equal(kept[0].fields.note, 'n');
  assert.equal(kept[0].fields.evidence, 'e.png');
});

test('setResult takes a result in any case and writes the canonical word', () => {
  const out = setResult([rowFor(ac('AC-1'))], 'AC-1', { result: ' fail ' });
  assert.equal(out[0].fields.result, 'Fail');
});

test('acVersion is v + 8 hex, so Excel keeps it as text', () => {
  for (const t of ['a', 'b', 'c', 'd', 'e']) assert.match(acVersion(ac('AC-1', { then: t })), /^v[0-9a-f]{8}$/);
});

test('merge: an AC version without the v prefix still matches by its hex part', () => {
  const a = ac('AC-1');
  const old = rowFor(a, { result: 'Pass' });
  old.fields.acVersion = acVersion(a).slice(1);
  const { rows, counts } = mergeChecklist([old], [a]);
  assert.equal(counts.kept, 1);
  assert.equal(counts.retest, 0);
  assert.equal(rows[0].fields.result, 'Pass');
  assert.equal(rows[0].fields.acVersion, acVersion(a));
});

test('merge: a hand-typed "not run" in any case is not turned into a Retest', () => {
  const old = rowFor(ac('AC-1'), { result: 'not run' });
  const { rows, counts } = mergeChecklist([old], [ac('AC-1', { then: 'new' })]);
  assert.equal(rows[0].fields.result, 'Not run');
  assert.equal(counts.retest, 0);
});

test('summarize matches results case-insensitively and lists unknown values', () => {
  const rows = [
    rowFor(ac('AC-1'), { result: 'fail' }),
    rowFor(ac('AC-2'), { result: ' PASS ' }),
    rowFor(ac('AC-3'), { result: 'OK' }),
    rowFor(ac('AC-4'), { result: 'blocked' }),
    rowFor(ac('AC-5'), { result: '' }),
  ];
  const s = summarize(rows);
  assert.deepEqual(s.fails, ['AC-1']);
  assert.deepEqual(s.blocked, ['AC-4']);
  assert.deepEqual(s.byResult, { Fail: 1, Pass: 1, OK: 1, Blocked: 1, 'Not run': 1 });
  assert.deepEqual(s.unknownResults, [{ ac: 'AC-3', value: 'OK' }]);
});

test('summarize lists Fails on removed AC apart', () => {
  const removed = { fields: { ...rowFor(ac('AC-5'), { result: 'Fail' }).fields, acStatus: 'removed' }, extra: {} };
  const s = summarize([removed, rowFor(ac('AC-1'), { result: 'Fail' })]);
  assert.deepEqual(s.fails, ['AC-1']);
  assert.deepEqual(s.removedFails, ['AC-5']);
});

test('set-result keeps a ;-separated CL ;-separated', () => {
  const d = repo();
  mkdirSync(join(d, 'qa/CART-01'), { recursive: true });
  writeFileSync(clFile(d), `AC;Result;Note;Date\r\n${cartAc1.code};Not run;;\r\n`);
  const r = run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Pass']);
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(clFile(d), 'utf8');
  assert.ok(text.startsWith('﻿AC;Result;Note;Date\r\n'), text);
  assert.match(text, new RegExp(`^${cartAc1.code};Pass;;\\d{4}-\\d{2}-\\d{2}\\r$`, 'm'));
});

const withVp = (vp) => JSON.stringify({ items: [{ ...cartAc1, viewpoint: vp }] });
const exportVp = (d, vp, extra = []) => run(d, ['export', '--screen', 'CART-01', '--ac', '-', ...extra], withVp(vp));

test('columnsFromHeader recognises Góc kiểm tra and 観点', () => {
  assert.deepEqual(columnsFromHeader(['Góc kiểm tra', '観点', 'Viewpoint']).map((c) => c.field), ['viewpoint', 'viewpoint', 'viewpoint']);
  assert.deepEqual(VIEWPOINTS, ['display', 'input', 'actions', 'permissions', 'rules', 'ui']);
  assert.equal(FIELDS[FIELDS.indexOf('target') + 1], 'viewpoint');
});

test('export writes the viewpoint column for a new CL', () => {
  const d = repo();
  const r = exportVp(d, 'ui');
  assert.equal(r.status, 0, r.stderr);
  const t = csvOf(d);
  assert.equal(t[0][2], 'Viewpoint');
  assert.equal(t[1][2], 'ui');
  const d2 = repo();
  assert.equal(exportCart(d2).status, 0);
  assert.equal(csvOf(d2)[1][2], '');
});

test('re-export without viewpoints keeps existing viewpoint cells', () => {
  const d = repo();
  assert.equal(exportVp(d, 'rules').status, 0);
  assert.equal(exportCart(d).status, 0);
  assert.equal(csvOf(d)[1][2], 'rules');
  assert.equal(exportVp(d, 'display').status, 0);
  assert.equal(csvOf(d)[1][2], 'display');
});

test('re-export of an old CL adds Viewpoint only when items carry one', () => {
  const d = repo();
  assert.equal(exportCart(d).status, 0);
  // Old CL: the default one without the Viewpoint column.
  const t = csvOf(d);
  const old = t.map((r) => r.filter((_, i) => i !== 2));
  writeFileSync(clFile(d), toCsv(old));
  const before = readFileSync(clFile(d), 'utf8');
  assert.equal(exportCart(d).status, 0);
  assert.equal(readFileSync(clFile(d), 'utf8'), before);
  assert.equal(exportVp(d, 'ui').status, 0);
  const after = csvOf(d);
  assert.deepEqual(after[0].slice(0, -1), old[0]);
  assert.equal(after[0].at(-1), 'Viewpoint');
  assert.deepEqual(after[1].slice(0, -1), old[1]);
  assert.equal(after[1].at(-1), 'ui');
});

test('an unknown viewpoint is refused and nothing is written', () => {
  const d = repo();
  const r = exportVp(d, 'layout');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /display, input, actions, permissions, rules, ui/);
  assert.equal(existsSync(clFile(d)), false);
});

test('a template without Evidence and Tested by gets both appended and set-result --evidence --by works', () => {
  const d = repo();
  mapTemplate(d, 'No,Expected result', { No: 'ac', 'Expected result': 'then' });
  assert.equal(exportCart(d).status, 0);
  const h = csvOf(d)[0];
  assert.ok(h.includes('Evidence') && h.includes('Tested by'), h.join());
  const s = run(d, ['set-result', '--screen', 'CART-01', '--ac-code', cartAc1.code, '--result', 'Pass', '--evidence', 'shot.png', '--by', 'Mai']);
  assert.equal(s.status, 0, s.stderr);
  const t = csvOf(d);
  assert.equal(t[1][h.indexOf('Evidence')], 'shot.png');
  assert.equal(t[1][h.indexOf('Tested by')], 'Mai');
});
