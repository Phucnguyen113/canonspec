import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  FIELDS, HEADERS, parseCsv, toCsv, stripRefs, acVersion, rowFromAc,
  columnsFromHeader, mergeChecklist, setResult, summarize,
} from '../../skills/qa-checklist/scripts/checklist-core.mjs';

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
  assert.equal(acVersion(a).length, 8);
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
  assert.deepEqual(s.fails, ['AC-1', '']);
  assert.deepEqual(s.unconfirmedFails, ['AC-2']);
  assert.deepEqual(s.blocked, ['AC-3']);
  assert.equal(s.byResult.OK, 1);
});
