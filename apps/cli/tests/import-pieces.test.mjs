import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { comparePieces } from '../lib/import/count.mjs';
import { discoverSpecFolder } from '../lib/import/discover.mjs';
import { parseProject, parseScreen } from '../lib/import/formats/ssot.mjs';
import { parseTables } from '../lib/import/markdown.mjs';
import { extractProjectPieces, extractScreenPieces, pieceSlug } from '../lib/import/pieces.mjs';
import { fixtureAt } from './fixture-at.mjs';
import { STRUCK_QA, STRUCK_SPEC } from './fixtures/ssot-struck.mjs';

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function fixture(version) {
  const dir = fixtureAt(version);
  dirs.push(dir);
  return dir;
}

const SPEC = (id) => `specs/${id}/${id}_SPEC.md`;
const QA = (id) => `specs/${id}/${id}_QA.md`;

function screenPieces(dir, id) {
  return extractScreenPieces({
    specText: readFileSync(join(dir, SPEC(id)), 'utf8'),
    specPath: SPEC(id),
    qaText: readFileSync(join(dir, QA(id)), 'utf8'),
    qaPath: QA(id),
    screenId: id,
  });
}
const byKey = (pieces, key) => pieces.find((p) => p.key === key);
const range = (prefix, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);

test('pieceSlug: NFC, lowercase, leading number dropped, other characters become dashes', () => {
  assert.equal(pieceSlug('4. Quy tắc nghiệp vụ'), 'quy-tắc-nghiệp-vụ');
  assert.equal(pieceSlug('Role & quyền'), 'role-quyền');
  assert.equal(pieceSlug('10) Đối chiếu nguồn'), 'đối-chiếu-nguồn');
  assert.equal(pieceSlug('Quy tắc'.normalize('NFD')), 'quy-tắc');
});

test('parseTables gives the 1-based line of every row', () => {
  const text = ['a', '', 'b', '| X | Y |', '|---|---|', '| 1 | 2 |', '| 3 | 4 |', '| 5 | 6 |', '', 'after'].join('\n');
  const [t] = parseTables(text);
  assert.equal(t.line, 4);
  assert.deepEqual(t.rowLines, [6, 7, 8]);
});

test('sc0101: every expected piece key', () => {
  const { pieces } = screenPieces(fixture(1), 'sc0101');
  const keys = pieces.map((p) => p.key);
  const expected = [
    'meta',
    'meta:version',
    'intro:top',
    'intro:tổng-quan',
    'intro:mục-đích',
    'intro:role-quyền',
    'intro:cách-hoạt-động',
    'area:A',
    'area:B',
    'area:C',
    'item:A1',
    'item:A2',
    'item:A3',
    'item:B1',
    'item:B2',
    'item:B3',
    'item:B4',
    'item:C1',
    'item:C2',
    ...range('BR-', 1, 3),
    'UI-1',
    'UI-2',
    ...range('AC-', 1, 7),
    ...range('Q', 1, 5),
    ...range('Q', 1, 5).map((q) => `${q}#state`),
    'related',
    'crosscheck',
    'history',
    'data:B1',
    'data:B2',
    'display:C1',
    'display:C2',
    'msg:(riêng màn)',
    'msg:M_01',
    'state:1',
    'state:2',
  ];
  for (const k of expected) assert.ok(keys.includes(k), `missing ${k}`);
  assert.equal(new Set(keys).size, keys.length, 'keys are unique');
  for (const p of pieces) {
    assert.ok(p.lineStart >= 1 && p.lineEnd >= p.lineStart, `${p.key} lines`);
    assert.ok(p.text.trim(), `${p.key} has text`);
  }
});

test('sc0101: lines, paths and kinds', () => {
  const { pieces } = screenPieces(fixture(1), 'sc0101');
  const b1 = byKey(pieces, 'item:B1');
  assert.deepEqual([b1.lineStart, b1.lineEnd, b1.path, b1.kind], [99, 99, SPEC('sc0101'), 'item']);
  assert.equal(byKey(pieces, 'AC-1').lineStart, 128);
  assert.equal(byKey(pieces, 'AC-1').kind, 'ac');
  const q1 = byKey(pieces, 'Q1');
  assert.deepEqual([q1.path, q1.lineStart, q1.lineEnd, q1.kind], [QA('sc0101'), 5, 5, 'question']);
  assert.equal(byKey(pieces, 'Q1#state').kind, 'question-state');
  const meta = byKey(pieces, 'meta');
  assert.deepEqual([meta.lineStart, meta.lineEnd, meta.kind], [1, 16, 'meta']);
  assert.ok(meta.text.startsWith('---\nscreen_id: sc0101'));
  // The version line is its own piece; `meta` keeps the other frontmatter lines.
  assert.doesNotMatch(meta.text, /^version:/m);
  assert.match(meta.text, /^status: draft\nupdated: 2026-12-01$/m);
  const version = byKey(pieces, 'meta:version');
  assert.deepEqual([version.lineStart, version.lineEnd, version.kind, version.text], [5, 5, 'meta', 'version: 0.2.0']);
  const top = byKey(pieces, 'intro:top');
  assert.deepEqual([top.lineStart, top.lineEnd], [18, 22]);
  assert.deepEqual([byKey(pieces, 'intro:mục-đích').lineStart, byKey(pieces, 'intro:mục-đích').lineEnd], [34, 41]);
  assert.equal(byKey(pieces, 'data:B1').kind, 'data');
  assert.equal(byKey(pieces, 'display:C1').kind, 'display');
  assert.equal(byKey(pieces, 'msg:M_01').kind, 'msg');
  assert.equal(byKey(pieces, 'state:2').kind, 'state');
  assert.equal(byKey(pieces, 'UI-1').kind, 'rule');
  assert.deepEqual([byKey(pieces, 'history').lineStart, byKey(pieces, 'history').lineEnd], [170, 175]);
  assert.equal(byKey(pieces, 'crosscheck').kind, 'crosscheck');
});

test('sc0101: table rows are one `<header>: <cell>` line per column', () => {
  const { pieces } = screenPieces(fixture(1), 'sc0101');
  assert.equal(
    byKey(pieces, 'item:B1').text,
    [
      'ID: B1',
      'Label (tiếng Nhật): キーワード',
      'Tiếng Việt: Từ khoá',
      'Loại: Ô chữ',
      'Hành vi: Nhập từ khoá → [Tìm theo từ khoá · BR-2](#br-2); xoá nhanh bằng B3',
    ].join('\n'),
  );
  const q1 = byKey(pieces, 'Q1').text.split('\n');
  assert.deepEqual(
    q1.map((l) => l.slice(0, l.indexOf(':'))),
    ['#', 'Vấn đề', 'Nguồn', 'Người hỏi', 'Phương án'],
  );
  assert.equal(byKey(pieces, 'Q1#state').text, ['Mức: Cao', 'Trả lời: a) Khớp đúng (PM, 2026-11-30)', 'Status: Reflected'].join('\n'));
  assert.equal(byKey(pieces, 'Q3#state').text, ['Mức: Thấp', 'Trả lời:', 'Status: Waiting'].join('\n'));
});

test('sc0101: a rule piece holds its list item and sub-lines, raw', () => {
  const { pieces } = screenPieces(fixture(1), 'sc0101');
  const br1 = byKey(pieces, 'BR-1');
  const br2 = byKey(pieces, 'BR-2');
  assert.ok(br1.text.split('\n')[0].includes('id="br-1"'));
  assert.deepEqual([br1.lineStart, br1.lineEnd, br2.lineStart], [58, 60, 61]);
  assert.ok(br1.text.endsWith('  - Thể loại chưa chọn → không lọc theo thể loại.'));
  const ui1 = byKey(pieces, 'UI-1');
  assert.deepEqual([ui1.lineStart, ui1.lineEnd], [92, 93]);
});

test('sc0101: an area piece is its heading line; the area\'s other text is a `text:` piece', () => {
  const { pieces } = screenPieces(fixture(1), 'sc0101');
  const a = byKey(pieces, 'area:A');
  assert.equal(a.kind, 'area');
  assert.deepEqual([a.lineStart, a.lineEnd], [82, 82]);
  assert.equal(a.text, '### A. Tiêu đề (蔵書検索)');
  // The section shows only its name, so the area's text outside tables and rules is a piece of its own.
  const text = byKey(pieces, 'text:a-tiêu-đề-蔵書検索');
  assert.deepEqual([text.kind, text.lineStart, text.lineEnd], ['text', 82, 90]);
  assert.equal(text.text, '### A. Tiêu đề (蔵書検索)\n\n**Hành vi màn hình:**');
  // An area with nothing but its table and rules has no text piece.
  assert.equal(byKey(pieces, 'area:B').text, '### B. Tìm kiếm (検索)');
  assert.ok(!pieces.some((p) => p.key.startsWith('text:b-')));
});

test('sc0101: text at the head of a classified section is its own `text:` piece', () => {
  const { pieces, unclaimed } = screenPieces(fixture(1), 'sc0101');
  assert.deepEqual(
    pieces.filter((p) => p.key.startsWith('text:')).map((p) => p.key),
    ['text:màn-hình-item-hành-vi', 'text:tiêu-chí-nghiệm-thu-acceptance-criteria', 'text:a-tiêu-đề-蔵書検索'],
  );
  assert.deepEqual(unclaimed, []);
  const items = byKey(pieces, 'text:màn-hình-item-hành-vi');
  assert.deepEqual([items.lineStart, items.lineEnd, items.kind], [78, 80, 'text']);
  assert.match(items.text, /\*\*ID\*\* = mã trên ảnh/);
  const ac = byKey(pieces, 'text:tiêu-chí-nghiệm-thu-acceptance-criteria');
  assert.deepEqual([ac.lineStart, ac.lineEnd], [120, 122]);
  // Sections made only of tables and rules have no such piece.
  assert.equal(byKey(pieces, 'text:quy-tắc-nghiệp-vụ'), undefined);
  assert.ok(!pieces.some((p) => p.key.startsWith('section:')));
});

test('nothing is unclaimed in the fixture screens; sc0102 (CRLF, BOM) keeps its line numbers', () => {
  const dir = fixture(1);
  assert.deepEqual(screenPieces(dir, 'sc0101').unclaimed, []);
  const { pieces, unclaimed } = screenPieces(dir, 'sc0102');
  assert.deepEqual(unclaimed, []);
  const b1 = byKey(pieces, 'item:B1');
  assert.deepEqual([b1.lineStart, b1.lineEnd], [63, 63]);
  assert.ok(!b1.text.includes('\r'));
  assert.deepEqual([byKey(pieces, 'meta').lineStart, byKey(pieces, 'meta').lineEnd], [1, 14]);
  assert.equal(byKey(pieces, 'meta:version').text, 'version: 0.1.0');
  assert.ok(byKey(pieces, 'msg:E_02'));
  assert.ok(byKey(pieces, 'state:1'));
});

test('text under a sub-heading is a `text:` piece; stray text after a second H1 is unclaimed; repeated slugs and message codes get numbers', () => {
  const specText = [
    '---', // 1
    'screen_id: x1',
    '---',
    '# x1',
    '',
    '## 4. Quy tắc nghiệp vụ', // 6
    '#### Nhóm',
    'Một câu lạc chỗ.', // 8
    'Câu thứ hai.', // 9
    '',
    '- **BR-1. A.**<a id="br-1"></a> text',
    '',
    '## 7. Message', // 13
    '',
    '| Mã | Câu |',
    '|---|---|',
    '| E_01 | a |', // 17
    '| | b |', // 18
    '| E_01 | c |', // 19
    '',
    '## Ghi chú', // 21
    'một',
    '',
    '## Ghi chú', // 24
    'hai',
    '',
    '# Phụ lục', // 27: a second H1 ends the last H2; what follows is in no piece
    'lạc chỗ', // 28
  ].join('\n');
  const { pieces, unclaimed } = extractScreenPieces({ specText, specPath: 'x.md', qaText: null, qaPath: null, screenId: 'x1' });
  assert.deepEqual(unclaimed, [{ path: 'x.md', lines: [28, 28] }]);
  const group = byKey(pieces, 'text:nhóm');
  assert.deepEqual([group.lineStart, group.lineEnd, group.kind], [7, 9, 'text']);
  assert.equal(group.text, '#### Nhóm\nMột câu lạc chỗ.\nCâu thứ hai.');
  const keys = pieces.map((p) => p.key);
  assert.ok(keys.includes('msg:E_01'));
  assert.ok(keys.includes('msg:2'));
  assert.ok(keys.includes('msg:3'));
  assert.equal(byKey(pieces, 'msg:3').lineStart, 19);
  assert.deepEqual([byKey(pieces, 'section:ghi-chú').lineStart, byKey(pieces, 'section:ghi-chú').lineEnd], [21, 22]);
  assert.deepEqual([byKey(pieces, 'section:ghi-chú-2').lineStart, byKey(pieces, 'section:ghi-chú-2').lineEnd], [24, 25]);
});

test('struck-out rows, notes under sub-headings, rows after a break and transition tables are claimed', () => {
  const specText = [
    '# x2 — Trả sách', // 1
    '',
    '## 3. Màn hình & Item', // 3
    '',
    '### A. Khung trả', // 5
    '',
    '| ID | Tên | Loại | Logic |',
    '|---|---|---|---|',
    '| A1 | Mã sách | Ô nhập | quét mã |', // 9
    '| ~~A2~~ | Nút in | Nút | thay bằng A1 |', // 10
    '',
    '## 4. Quy tắc nghiệp vụ', // 12
    '',
    '- **BR-1. Hạn trả.**<a id="br-1"></a> 14 ngày', // 14
    '',
    '#### Vòng đời phiếu mượn', // 16
    '',
    'Phiếu đổi bước khi thủ thư xác nhận:', // 18
    '',
    '| Từ | Sang | Ai |', // 20
    '|---|---|---|',
    '| Đang mượn | Đã trả | Thủ thư |', // 22
    '',
    '## 8. Tiêu chí nghiệm thu', // 24
    '',
    '| AC | Quy tắc | Given | When | Then |',
    '|---|---|---|---|---|',
    '| AC-1 | BR-1 | sách mượn 3 ngày | Bấm trả | Đã trả |', // 28
    '| ~~AC-2~~ | (gộp vào AC-1) | | | |', // 29
    '| AC-3 | BR-1 | sách quá hạn | Bấm trả | Báo phí |', // 30
    '',
    '| AC-4 | BR-1 | sách mất | Bấm trả | Báo mất |', // 32
    '',
    '#### Ghi chú kiểm thử', // 34
    '',
    'Chạy sau khi kho sách đã nạp xong.', // 36
    '',
    '| AC | Quy tắc | Given | When | Then |',
    '|---|---|---|---|---|',
    '| AC-5 | BR-1 | đã trả | Mở x1 | Sách sẵn sàng |', // 40
  ].join('\n');
  const qaText = [
    '# x2 — Câu hỏi', // 1
    '',
    'Ghi lại trong buổi họp với thủ thư.', // 3
    '',
    '| # | Mức | Vấn đề | Nguồn | Người hỏi | Phương án | Trả lời | Status |',
    '|---|---|---|---|---|---|---|---|',
    '| Q1 | Cao | Phí trễ hạn | BR-1 | Team | — | | Open |', // 7
    '',
    'Q2 đã gộp vào Q1.', // 9
    '<!-- ghi chú nội bộ của nhóm -->', // 10
    '',
    '## Hỏi thêm về kho sách', // 12
    '',
    'Kho phụ có mở cửa cuối tuần không.', // 14
  ].join('\n');
  const { pieces, unclaimed } = extractScreenPieces({ specText, specPath: 'x.md', qaText, qaPath: 'q.md' });
  assert.deepEqual(unclaimed, []);
  const lines = (key) => {
    const p = byKey(pieces, key);
    return p && [p.lineStart, p.lineEnd];
  };
  // A struck-out item row stays in its area's text piece; no `item:` piece for it.
  assert.deepEqual(lines('item:A1'), [9, 9]);
  assert.equal(byKey(pieces, 'area:A').text, '### A. Khung trả');
  assert.match(byKey(pieces, 'text:a-khung-trả').text, /~~A2~~/);
  assert.ok(!pieces.some((p) => p.key.includes('A2')));
  // The transition table under a rules sub-heading: its note and rows, not its header and separator.
  assert.deepEqual(lines('BR-1'), [14, 14]);
  const transition = byKey(pieces, 'text:vòng-đời-phiếu-mượn');
  assert.equal(transition.text, '#### Vòng đời phiếu mượn\n\nPhiếu đổi bước khi thủ thư xác nhận:\n\n| Đang mượn | Đã trả | Thủ thư |');
  // AC rows keep their keys, also the row after the blank line (the table goes on); the struck-out row joins the
  // section's text piece.
  assert.deepEqual(['AC-1', 'AC-3', 'AC-4', 'AC-5'].map(lines), [[28, 28], [30, 30], [32, 32], [40, 40]]);
  assert.deepEqual(lines('text:tiêu-chí-nghiệm-thu'), [24, 29]);
  assert.match(byKey(pieces, 'text:tiêu-chí-nghiệm-thu').text, /~~AC-2~~/);
  assert.deepEqual(lines('text:ghi-chú-kiểm-thử'), [34, 36]);
  // QA: the text around the rows, the question rows unchanged.
  assert.deepEqual([lines('Q1'), lines('Q1#state')], [[7, 7], [7, 7]]);
  assert.deepEqual(lines('qa:top'), [1, 10]);
  assert.ok(!/\| Q1 \|/.test(byKey(pieces, 'qa:top').text));
  assert.equal(byKey(pieces, 'qa:top').kind, 'text');
  assert.deepEqual(lines('qa:hỏi-thêm-về-kho-sách'), [12, 14]);
});

test('a sub-heading titled like a later H2 does not take that H2\'s `text:` key', () => {
  const specText = [
    '# x3 — Gia hạn', // 1
    '',
    '## 4. Quy tắc nghiệp vụ', // 3
    '',
    '- **BR-1. Gia hạn.**<a id="br-1"></a> một lần', // 5
    '',
    '#### Thông báo', // 7
    'Nhắc thủ thư trước khi gia hạn.', // 8
    '',
    '## 6. Thông báo', // 10
    'Mọi câu báo hiện ở góc phải.', // 11
    '',
    '| Mã | Câu |',
    '|---|---|',
    '| I_01 | Đã gia hạn |', // 15
    '',
    '## 8. Tiêu chí nghiệm thu', // 17
    '',
    '| AC | Quy tắc | Given | When | Then |',
    '|---|---|---|---|---|',
    '| AC-1 | BR-1 | sách đang mượn | Bấm gia hạn | Hạn mới |', // 21
    '',
    '### Dữ liệu trạng thái', // 23
    'Đang lưu thì khoá nút.', // 24
    '',
    '## 9. Dữ liệu trạng thái', // 26: a data section
    'Ghi chú riêng.', // 27
  ].join('\n');
  const { pieces, unclaimed, textOf } = extractScreenPieces({ specText, specPath: 'x.md', qaText: null, qaPath: null });
  assert.deepEqual(unclaimed, []);
  const at = (key) => {
    const p = byKey(pieces, key);
    return p && [p.lineStart, p.lineEnd];
  };
  // The message H2 keeps `text:thông-báo`; the rules sub-heading of the same title gets the number.
  assert.deepEqual(at('text:thông-báo'), [10, 11]);
  assert.deepEqual(at('text:thông-báo-2'), [7, 8]);
  assert.deepEqual(textOf.MESSAGES, ['text:thông-báo']);
  // The same for an AC state heading titled like a later data H2.
  assert.deepEqual(at('text:dữ-liệu-trạng-thái'), [26, 27]);
  assert.deepEqual(at('text:dữ-liệu-trạng-thái-2'), [23, 24]);
  assert.deepEqual(textOf.STATES, ['text:dữ-liệu-trạng-thái-2']);
});

test('extractProjectPieces: shared files, overview and the screen flow', () => {
  const dir = fixture(1);
  const files = [
    ['specs/_common/loan-rules.md', '_common/loan-rules'],
    ['specs/_common/messages.md', '_common/messages'],
    ['docs/project-overview.md', 'docs/project-overview'],
    ['docs/screen-flow.md', 'docs/screen-flow'],
    ['docs/glossary.md', 'docs/glossary'],
  ].map(([path, sharedKey]) => ({ path, sharedKey, text: readFileSync(join(dir, path), 'utf8') }));
  const { pieces, unclaimed } = extractProjectPieces({ files });
  assert.deepEqual(unclaimed, []);
  const keys = pieces.map((p) => p.key);
  for (const k of ['#meta', '#top', '#phạm-vi', '#BR-1', '#BR-2', '#BR-3', '#câu-hỏi-còn-mở']) {
    assert.ok(keys.includes(`_common/loan-rules${k}`), `missing _common/loan-rules${k}`);
  }
  for (const p of pieces) assert.equal(p.kind, 'shared');
  const br2 = byKey(pieces, '_common/loan-rules#BR-2');
  assert.deepEqual([br2.path, br2.lineStart, br2.lineEnd], ['specs/_common/loan-rules.md', 19, 19]);
  // Rule lines are not repeated in the block that holds them.
  assert.equal(byKey(pieces, '_common/loan-rules#quy-tắc').text, '## Quy tắc');
  assert.ok(!byKey(pieces, '_common/messages#top').text.includes('BR-1'));
  assert.ok(keys.includes('_common/messages#BR-2'));
  assert.ok(keys.some((k) => k.startsWith('docs/screen-flow#')));
  // Without the rows the actors are read from, the roles table stays in its block.
  assert.ok(byKey(pieces, 'docs/project-overview#người-dùng-và-vai-trò').text.includes('| Thủ thư (司書) | LB |'));
  assert.ok(!keys.some((k) => k.startsWith('docs/glossary#meta')));
});

test('fixtureAt(2) overlays v2 and deletes the listed files', () => {
  const v1 = fixture(1);
  const v2 = fixture(2);
  assert.notEqual(v1, v2);
  assert.ok(existsSync(join(v1, 'specs/_common/messages.md')));
  assert.ok(!existsSync(join(v2, 'specs/_common/messages.md')));
  assert.ok(!existsSync(join(v2, 'DELETED')));
  assert.ok(existsSync(join(v2, 'specs/sc0102/sc0102_SPEC.md')));

  const one = screenPieces(v1, 'sc0101');
  const two = screenPieces(v2, 'sc0101');
  assert.deepEqual(two.unclaimed, []);
  const k1 = one.pieces.map((p) => p.key);
  const k2 = two.pieces.map((p) => p.key);
  assert.ok(k2.includes('AC-8'));
  assert.ok(!k2.includes('BR-2'));
  assert.deepEqual(
    k1.filter((k) => !k2.includes(k)),
    ['BR-2'],
  );
  assert.deepEqual(
    k2.filter((k) => !k1.includes(k)),
    ['AC-8'],
  );
  const changed = (key) => byKey(one.pieces, key).text !== byKey(two.pieces, key).text;
  assert.ok(changed('AC-2'));
  assert.ok(changed('item:B2'));
  assert.ok(changed('Q3#state'));
  assert.ok(!changed('Q3'));
  assert.match(byKey(one.pieces, 'Q3#state').text, /Trả lời:\nStatus: Waiting/);
  assert.match(byKey(two.pieces, 'Q3#state').text, /Trả lời: \S.*\nStatus: Reflected/);
  // Every piece whose text differs between v1 and v2 (line shifts alone do not count).
  assert.deepEqual(
    k2.filter((k) => k1.includes(k) && changed(k)),
    ['meta', 'item:B1', 'item:B2', 'UI-1', 'msg:M_01', 'AC-2', 'AC-4', 'state:1', 'Q3#state'],
  );
  // sc0101's frontmatter changes (open_questions, depends_on), not its version.
  assert.ok(!changed('meta:version'));
  // sc0102 changes only its version: only `meta:version` differs.
  const v1b = screenPieces(v1, 'sc0102').pieces;
  const v2b = screenPieces(v2, 'sc0102').pieces;
  assert.deepEqual(v2b.map((p) => p.key), v1b.map((p) => p.key));
  assert.deepEqual(
    v2b.filter((p) => p.text !== byKey(v1b, p.key).text).map((p) => [p.key, p.text]),
    [['meta:version', 'version: 0.1.1']],
  );
  // UI-1 differs only by trailing spaces.
  const trim = (t) => t.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
  assert.ok(changed('UI-1'));
  assert.equal(trim(byKey(two.pieces, 'UI-1').text), trim(byKey(one.pieces, 'UI-1').text));
  // The screen's BR-2 and every link to it are gone (`_common/loan-rules.md BR-2` is another rule).
  assert.ok(!/#br-2|\*\*BR-2\./.test(readFileSync(join(v2, SPEC('sc0101')), 'utf8')));
  assert.ok(!readFileSync(join(v2, SPEC('sc0101')), 'utf8').includes('_common/messages'));
  assert.notEqual(readFileSync(join(v1, 'docs/screen-flow.md'), 'utf8'), readFileSync(join(v2, 'docs/screen-flow.md'), 'utf8'));
});

// ---- bundles name the pieces of every element ---------------------------------------------------

const readFile = (p) => readFileSync(p);
function screenBundle(id, dir = fixture(1)) {
  const files = discoverSpecFolder(dir).screens.find((s) => s.screenId === id);
  return parseScreen(files, readFile);
}
const keysOf = (bundle, test) => bundle.pieces.map((p) => p.key).filter(test);
const element = (xs, key) => xs.find((x) => x.key === key);

test('screen bundle: version 2, the screen pieces, and pieces on every element', () => {
  const dir = fixture(1);
  const { bundle, unclaimed } = screenBundle('sc0101', dir);
  assert.equal(bundle.formatVersion, 2);
  assert.deepEqual(unclaimed, []);
  assert.deepEqual(bundle.pieces, screenPieces(dir, 'sc0101').pieces);
  assert.equal(bundle.pieces.find((p) => p.key === 'item:B1').path, bundle.source.path);

  const expected = ['item:B1', 'data:B1', 'display:B1'].filter((k) => bundle.pieces.some((p) => p.key === k));
  assert.ok(expected.length >= 2);
  assert.deepEqual(element(bundle.items, 'B1').pieces, expected);
  const messages = keysOf(bundle, (k) => k.startsWith('msg:'));
  assert.ok(messages.length);
  assert.deepEqual(element(bundle.rules, 'MESSAGES').pieces, messages);
  const states = keysOf(bundle, (k) => k.startsWith('state:'));
  assert.ok(states.length);
  assert.deepEqual(element(bundle.rules, 'STATES').pieces, states);
  assert.deepEqual(element(bundle.rules, 'BR-1').pieces, ['BR-1']);
  assert.deepEqual(element(bundle.rules, 'UI-1').pieces, ['UI-1']);
  assert.deepEqual(element(bundle.acs, 'AC-6').pieces, ['AC-6']);
  assert.deepEqual(element(bundle.questions, 'sc0101/Q1').pieces, ['Q1', 'Q1#state']);
  // A section names only its heading line; the area's text piece belongs to no element (shown as uncovered).
  assert.deepEqual(bundle.sections.find((s) => s.code === 'A').pieces, ['area:A']);
  assert.ok(keysOf(bundle, (k) => k === 'text:a-tiêu-đề-蔵書検索').length);

  assert.deepEqual(bundle.screen.pieces.slice(0, 2), ['meta', 'meta:version']);
  assert.deepEqual(bundle.screen.pieces.slice(2), keysOf(bundle, (k) => k.startsWith('intro:')));
  const named = [bundle.screen, ...bundle.sections, ...bundle.items, ...bundle.rules, ...bundle.acs, ...bundle.questions];
  assert.ok(named.every((x) => x.pieces.length > 0));
  assert.ok(!named.some((x) => x.pieces.some((k) => k.startsWith('text:'))));
});

test('comparePieces: nothing on the fixture screens, names what has no piece', () => {
  // sc0101's area A has a text piece no element names: not a mismatch (a `text:` piece belongs to no element).
  assert.deepEqual(comparePieces(screenBundle('sc0101').bundle), []);
  assert.deepEqual(comparePieces(screenBundle('sc0102').bundle), []);

  const { bundle } = screenBundle('sc0101');
  const without = (key) => ({ ...bundle, pieces: bundle.pieces.filter((p) => p.key !== key) });
  const report = (key, unsourced = [key], named = []) => [{ kind: 'pieces', missingInBundle: [key], extraInBundle: [], unsourced, named }];
  assert.deepEqual(comparePieces(without('AC-1')), report('AC-1'));
  // Q1 has its own piece; the state piece it names is what the file lacks.
  assert.deepEqual(comparePieces(without('Q1#state')), report('Q1#state', [], [{ element: 'Q1', piece: 'Q1#state' }]));
  // An element that names no piece at all is reported by its own key.
  const bare = { ...bundle, items: bundle.items.map((i) => (i.key === 'B1' ? { ...i, pieces: [] } : i)), pieces: bundle.pieces.filter((p) => !/^(item|data|display):B1$/.test(p.key)) };
  assert.deepEqual(comparePieces(bare), report('B1'));
  const noMessages = { ...bundle, rules: bundle.rules.map((r) => (r.key === 'MESSAGES' ? { ...r, pieces: [] } : r)) };
  assert.deepEqual(comparePieces({ ...noMessages, pieces: bundle.pieces.filter((p) => p.kind !== 'msg') }), report('MESSAGES'));
});

function screenWith(id, change) {
  const dir = fixture(1);
  const path = join(dir, SPEC(id));
  writeFileSync(path, change(readFileSync(path, 'utf8').replace(/\r\n/g, '\n')));
  return screenBundle(id, dir);
}

test('a messages H2 with only bullets: MESSAGES names its text piece', () => {
  const { bundle, unclaimed } = screenWith('sc0102', (t) =>
    t.replace(/(## 7\. Message[^\n]*\n)[\s\S]*?(?=## 8\.)/, '$1\n- E_01: lỗi một\n\n### Toast\n\n- E_02: lỗi hai\n\n'),
  );
  assert.deepEqual(unclaimed, []);
  const messages = element(bundle.rules, 'MESSAGES');
  assert.deepEqual(messages.pieces, ['text:message-nguyên-văn']);
  assert.match(bundle.pieces.find((p) => p.key === messages.pieces[0]).text, /E_01[\s\S]*E_02/);
  assert.deepEqual(comparePieces(bundle), []);
});

test('a state heading with only prose: STATES names its text piece', () => {
  const { bundle, unclaimed } = screenWith('sc0102', (t) => t.replace(/### Bảng kiểm trạng thái[\s\S]*?(?=## 9\.)/, '### Trạng thái màn\n\nĐang tải thì khoá nút.\n\n'));
  assert.deepEqual(unclaimed, []);
  const states = element(bundle.rules, 'STATES');
  assert.deepEqual(states.pieces, ['text:trạng-thái-màn']);
  assert.match(bundle.pieces.find((p) => p.key === states.pieces[0]).text, /khoá nút/);
  assert.deepEqual(comparePieces(bundle), []);
});

test('an item names every data and display row of its ID', () => {
  const { bundle } = screenWith('sc0101', (t) => t.replace(/^(\| B1 [^\n]*\n)(?=[\s\S]*\n## 6\.)/gm, '$1$1'));
  const rows = bundle.pieces.map((p) => p.key).filter((k) => /^(data|display):B1(-\d+)?$/.test(k));
  assert.ok(rows.some((k) => k.endsWith('-2')), rows.join());
  assert.deepEqual(element(bundle.items, 'B1').pieces.slice().sort(), ['item:B1', ...rows].sort());
});

test('comparePieces: any element that names no piece is reported', () => {
  const { bundle } = screenBundle('sc0101');
  const none = (xs, i) => xs.map((x, n) => (n === i ? { ...x, pieces: [] } : x));
  const missing = (b) => comparePieces(b)[0]?.missingInBundle;
  assert.deepEqual(missing({ ...bundle, screen: { ...bundle.screen, pieces: [] } }), ['sc0101']);
  assert.deepEqual(missing({ ...bundle, sections: none(bundle.sections, 0) }), ['A']);
  const shared = [{ key: 'docs/x', logic: 'text', pieces: [] }];
  const overview = { body: 'text', actors: [{ name: 'LB', pieces: [] }], pieces: [] };
  assert.deepEqual(missing({ sharedSpecs: shared, overview, pieces: [] }), ['docs/x', 'overview', 'LB']);
  // A file with no text has no source to name: the server skips it.
  const empty = { sharedSpecs: [{ key: 'docs/x', logic: '', pieces: [] }], overview: { body: '', actors: [], pieces: [] }, pieces: [] };
  assert.deepEqual(comparePieces(empty), []);
  // An actor needs its own roles-row piece, not only the block around the table.
  const block = { key: 'docs/o#roles', kind: 'shared' };
  const blockOnly = { sharedSpecs: [], overview: { body: 'text', actors: [{ name: 'LB', pieces: [block.key] }], pieces: [block.key] }, pieces: [block] };
  assert.deepEqual(missing(blockOnly), ['LB']);
});

test('project bundle: pieces, files read, shared specs, overview and actors name their pieces', () => {
  const dir = fixture(1);
  const d = discoverSpecFolder(dir);
  const { bundle, unclaimed } = parseProject(d.root, d.common, d.docs, readFile);
  assert.deepEqual(unclaimed, []);
  assert.equal(bundle.complete, false); // the caller knows whether the whole folder was read
  assert.deepEqual(bundle.files.slice().sort(), [
    'docs/glossary.md',
    'docs/project-overview.md',
    'docs/screen-flow.md',
    'specs/_common/loan-rules.md',
    'specs/_common/messages.md',
  ]);
  assert.ok(bundle.pieces.every((p) => bundle.files.includes(p.path)));
  for (const shared of bundle.sharedSpecs) {
    assert.ok(shared.pieces.length, shared.key);
    assert.deepEqual(shared.pieces, keysOf(bundle, (k) => k.startsWith(`${shared.key}#`)));
  }
  assert.ok(element(bundle.sharedSpecs, '_common/loan-rules').pieces.includes('_common/loan-rules#BR-1'));
  assert.deepEqual(bundle.overview.pieces, keysOf(bundle, (k) => k.startsWith('docs/project-overview#')));
  assert.equal(bundle.overview.actors.length, 2);
  // Each actor names only the piece of its own roles row; the block keeps the heading and table header.
  assert.deepEqual(
    bundle.overview.actors.map((a) => a.pieces),
    [['docs/project-overview#role:thủ-thư-司書'], ['docs/project-overview#role:nhân-viên-quầy-受付']],
  );
  const lb = bundle.pieces.find((p) => p.key === 'docs/project-overview#role:thủ-thư-司書');
  assert.deepEqual([lb.kind, lb.path, lb.lineStart, lb.lineEnd], ['shared', 'docs/project-overview.md', 15, 15]);
  assert.equal(lb.text, 'Vai trò: Thủ thư (司書)\nMã: LB\nViệc chính: Quản lý kho sách, thêm sách, duyệt ngoại lệ');
  const block = bundle.pieces.find((p) => p.key === 'docs/project-overview#người-dùng-và-vai-trò');
  assert.ok(block.text.startsWith('## 2. Người dùng và vai trò'));
  assert.ok(!block.text.includes('Thủ thư'));
  assert.ok(!block.text.includes('Nhân viên quầy'));
  assert.deepEqual(comparePieces(bundle), []);
});

test('struck-out keys give no piece of their own; AC and question rows after a blank line do', () => {
  const { pieces, unclaimed } = extractScreenPieces({ specText: STRUCK_SPEC, specPath: 's.md', qaText: STRUCK_QA, qaPath: 'q.md' });
  assert.deepEqual(unclaimed, []);
  const lines = (key) => {
    const p = byKey(pieces, key);
    return p && [p.lineStart, p.lineEnd];
  };
  assert.deepEqual(pieces.map((p) => p.key).filter((k) => k.includes('~')), []);
  assert.deepEqual(pieces.map((p) => p.key).filter((k) => /A2|BR-2|UI-2|Q2/.test(k)), []);
  assert.deepEqual(['item:A1', 'item:A3', 'BR-1', 'UI-1'].map(lines), [[21, 21], [24, 24], [11, 11], [26, 26]]);
  assert.match(byKey(pieces, 'item:A3').text, /Tiếng Việt: Trả$/m);
  assert.deepEqual(['AC-1', 'AC-3', 'AC-4'].map(lines), [[35, 35], [38, 38], [41, 41]]);
  assert.deepEqual(['Q1', 'Q3', 'Q3#state', 'Q4'].map(lines), [[5, 5], [8, 8], [8, 8], [9, 9]]);
  // Their text stays in the surrounding piece.
  assert.match(byKey(pieces, 'text:quy-tắc-nghiệp-vụ').text, /~~\*\*BR-2[\s\S]*in phiếu trả/);
  assert.equal(byKey(pieces, 'area:A').text, '### A. Khung trả (返却)');
  assert.match(byKey(pieces, 'text:a-khung-trả-返却').text, /~~A2~~[\s\S]*~~A3~~[\s\S]*~~\*\*UI-2/);
  assert.match(byKey(pieces, 'text:khu-a-khung-trả').text, /~~AC-2~~/);
  assert.match(byKey(pieces, 'qa:top').text, /~~Q2~~/);
});

test('rows after a note line or a prose paragraph get their pieces; the prose stays in the text piece', () => {
  const specText = STRUCK_SPEC.replace(/(\| ~~AC-2~~[^\n]*\n)\n/, '$1> Ghi chú: thêm sau buổi họp.\n');
  const qaText = STRUCK_QA.replace(/(\| ~~Q2~~[^\n]*\n)\n/, '$1\nCác câu dưới đây thêm sau buổi họp.\n\n');
  const { pieces, unclaimed } = extractScreenPieces({ specText, specPath: 's.md', qaText, qaPath: 'q.md' });
  assert.deepEqual(unclaimed, []);
  const lines = (key) => {
    const p = byKey(pieces, key);
    return p && [p.lineStart, p.lineEnd];
  };
  assert.deepEqual(['AC-1', 'AC-3', 'AC-4'].map(lines), [[35, 35], [38, 38], [41, 41]]);
  assert.match(byKey(pieces, 'text:khu-a-khung-trả').text, /~~AC-2~~[\s\S]*Ghi chú: thêm sau buổi họp\.$/);
  assert.deepEqual(['Q3', 'Q4', 'Q4#state'].map(lines), [[10, 10], [11, 11], [11, 11]]);
  assert.match(byKey(pieces, 'qa:top').text, /~~Q2~~[\s\S]*Các câu dưới đây thêm sau buổi họp\.$/);
});
