import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareCounts, comparePieces, countInFile } from '../lib/import/count.mjs';
import { discoverSpecFolder } from '../lib/import/discover.mjs';
import { parseProject, parseScreen, SsotFormatError } from '../lib/import/formats/ssot.mjs';
import { STRUCK_QA, STRUCK_SPEC } from './fixtures/ssot-struck.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ssot');
const read = (p) => readFileSync(p);
const find = (xs, key) => xs.find((x) => x.key === key);
const kinds = (notes, kind) => notes.filter((n) => n.kind === kind);

function parseFixture(id) {
  const d = discoverSpecFolder(FIX);
  const files = d.screens.find((s) => s.screenId === id);
  return parseScreen(files, read);
}

test('discoverSpecFolder on the folder: screens, common, docs, skipped', () => {
  const d = discoverSpecFolder(FIX);
  assert.equal(d.root, FIX);
  assert.deepEqual(
    d.screens.map((s) => s.screenId),
    ['sc0101', 'sc0102'],
  );
  const s1 = d.screens[0];
  assert.ok(s1.spec.endsWith('sc0101_SPEC.md'));
  assert.ok(s1.qa.endsWith('sc0101_QA.md'));
  assert.ok(s1.boxes.endsWith('sc0101_annotation-boxes.json'));
  assert.deepEqual(d.common.map((p) => p.split('/').pop()).sort(), ['loan-rules.md', 'messages.md']);
  assert.deepEqual(d.docs.map((p) => p.split('/').pop()).sort(), ['glossary.md', 'project-overview.md', 'screen-flow.md']);
  assert.ok(d.skipped.some((p) => p.endsWith('sc0101_SPEC.html')));
  assert.ok(d.skipped.some((p) => p.endsWith('sc0101_source-docs.md')));
  assert.ok(!d.skipped.some((p) => p.endsWith('.md') && !p.includes('source-docs')));
});

test('discoverSpecFolder on one _SPEC.md: one screen, only its depends_on files', () => {
  const d = discoverSpecFolder(join(FIX, 'specs', 'sc0102', 'sc0102_SPEC.md'));
  assert.equal(d.root, FIX);
  assert.deepEqual(
    d.screens.map((s) => s.screenId),
    ['sc0102'],
  );
  assert.deepEqual(d.common.map((p) => p.split('/').pop()), ['loan-rules.md']);
  assert.deepEqual(d.docs, []);
});

test('discoverSpecFolder rejects a path that is neither a folder with specs/docs nor a _SPEC.md', () => {
  assert.throws(() => discoverSpecFolder(join(FIX, 'specs', 'sc0101', 'assets')), /specs|docs|_SPEC/);
});

test('sc0101: screen fields and description', () => {
  const { bundle } = parseFixture('sc0101');
  assert.equal(bundle.format, 'ssot');
  assert.equal(bundle.formatVersion, 2);
  assert.match(bundle.source.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    { ...bundle.screen, description: undefined, pieces: undefined },
    {
      screenId: 'sc0101',
      name: 'Book Search (蔵書検索) — Tìm sách trong thư viện',
      version: '0.2.0',
      designUrl: 'https://www.figma.com/design/FIXTUREKEY/Library?node-id=1-2',
      description: undefined,
      pieces: undefined,
    },
  );
  const d = bundle.screen.description;
  assert.match(d, /Nhân viên thư viện tìm sách/);
  assert.match(d, /Đặt trước sách/);
  assert.match(d, /Mở màn: hiện toàn bộ sách/);
  assert.match(d, /Thủ thư \(LB\)/);
  assert.match(d, /\[@BR-1 Ghép điều kiện tìm\]\(key:BR-1\)/);
  // The intro blockquote is part of the description (its image is not).
  assert.match(d, /^> Bản chuẩn của màn sc0101\./m);
  assert.doesNotMatch(d, /assets\/sc0101_screen\.png/);
  assert.doesNotMatch(d, /Ghép điều kiện tìm\.\*\*/); // no rule text
  assert.doesNotMatch(d, /Lịch sử|Đối chiếu|Màn hình liên quan/);
});

test('sc0101: sections and items', () => {
  const { bundle } = parseFixture('sc0101');
  assert.deepEqual(
    bundle.sections.map((s) => s.code),
    ['A', 'B', 'C'],
  );
  assert.equal(bundle.sections[0].name, 'Tiêu đề (蔵書検索)');
  assert.deepEqual(
    bundle.items.map((i) => i.key),
    ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2'],
  );
  const a2 = find(bundle.items, 'A2');
  assert.deepEqual(a2.name, { vi: 'Thêm sách', ja: '蔵書追加' });
  assert.equal(a2.type, 'Button');
  assert.equal(a2.section, 'A');
  assert.equal(a2.designKey, 'list');
  assert.deepEqual(a2.bbox, { x: 0.8, y: 0.05, w: 0.15, h: 0.08 });
  assert.match(a2.spec.logic, /\[@UI-1 Nút thêm sách\]\(key:UI-1\)/);
  const a3 = find(bundle.items, 'A3');
  assert.equal(a3.designKey, undefined);
  assert.equal(a3.bbox, undefined);
  assert.equal(a3.type, 'Link');
  assert.equal(find(bundle.items, 'A1').type, 'Text');
  assert.equal(find(bundle.items, 'B1').type, 'Textbox');
  assert.equal(find(bundle.items, 'B2').type, 'Dropdown');
  assert.equal(find(bundle.items, 'B4').type, 'Text');
  assert.equal(find(bundle.items, 'C2').type, 'Text');
});

test('sc0101: data-spec and display rows feed the item spec', () => {
  const { bundle } = parseFixture('sc0101');
  const b1 = find(bundle.items, 'B1');
  assert.equal(b1.spec.required, false);
  assert.equal(b1.spec.formatPlaceholder, 'キーワード');
  assert.equal(b1.spec.default, undefined);
  assert.equal(b1.spec.max, 100);
  assert.match(b1.spec.logic, /Nhập từ khoá → \[@BR-2 Tìm theo từ khoá\]\(key:BR-2\)/);
  assert.match(b1.spec.logic, /xoá nhanh bằng \[@B3 Tìm\]\(key:B3\)/);
  assert.match(b1.spec.logic, /a \| b/); // escaped pipe kept
  const b2 = find(bundle.items, 'B2');
  assert.equal(b2.spec.default, undefined); // "Chưa chọn" is no default
  const c1 = find(bundle.items, 'C1');
  assert.match(c1.spec.logic, /全N件/);
  assert.match(c1.spec.logic, /Số sách thoả điều kiện/);
});

test('sc0101: rules, messages and states', () => {
  const { bundle } = parseFixture('sc0101');
  assert.deepEqual(
    bundle.rules.map((r) => r.key),
    ['BR-1', 'BR-2', 'BR-3', 'UI-1', 'UI-2', 'MESSAGES', 'STATES'],
  );
  const br1 = find(bundle.rules, 'BR-1');
  assert.equal(br1.name, 'Ghép điều kiện tìm');
  assert.match(br1.logic, /Danh sách chỉ gồm sách/);
  assert.match(br1.logic, /- Từ khoá trống → không lọc/);
  assert.doesNotMatch(br1.logic, /<a id/);
  const br2 = find(bundle.rules, 'BR-2');
  assert.match(br2.logic, /\[@BR-1 loan-rules\]\(key:shared\/_common\/loan-rules\)/);
  assert.match(br2.logic, /\[@BR-1 Ghép điều kiện tìm\]\(key:BR-1\)/);
  assert.match(find(bundle.rules, 'UI-1').logic, /Bấm nút: mở màn thêm sách/);
  assert.match(find(bundle.rules, 'MESSAGES').logic, /該当する蔵書がありません/);
  assert.match(find(bundle.rules, 'MESSAGES').logic, /key:shared\/_common\/messages/);
  assert.match(find(bundle.rules, 'STATES').logic, /Đang tải/);
  assert.doesNotMatch(find(bundle.rules, 'STATES').logic, /AC-6/); // an area heading naming "trạng thái" is not the state table
  assert.match(find(bundle.rules, 'STATES').logic, /\[@BR-3 Số kết quả\]\(key:BR-3\)/);
});

test('sc0101: acceptance criteria with targets, derived section and rule links', () => {
  const { bundle, stats } = parseFixture('sc0101');
  assert.deepEqual(
    bundle.acs.map((a) => a.key),
    ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5', 'AC-6', 'AC-7'],
  );
  const ac1 = find(bundle.acs, 'AC-1');
  assert.deepEqual(ac1.targets, ['A2']);
  assert.equal(ac1.section, 'A');
  assert.match(ac1.given, /^\[@UI-1 Nút thêm sách\]\(key:UI-1\)/);
  assert.match(ac1.given, /`Lib` ở màn$/);
  assert.equal(ac1.when, 'Bấm `蔵書追加` (A2)');
  assert.equal(ac1.then, 'Mở màn thêm sách');
  // AC-3 targets B2 (area B) but sits under "Khu A"
  const ac3 = find(bundle.acs, 'AC-3');
  assert.deepEqual(ac3.targets, ['B2']);
  assert.equal(ac3.section, 'B');
  assert.equal(stats.acHeadingMismatch, 1);
  assert.match(find(bundle.acs, 'AC-4').given, /吾輩 \| 猫/);
  // AC-5 names B99, which is no item: dropped from targets, kept as text
  const ac5 = find(bundle.acs, 'AC-5');
  assert.deepEqual(ac5.targets, ['B3']);
  assert.match(ac5.given, /B99/);
  // AC-7 has no rule link, only C2
  assert.deepEqual(find(bundle.acs, 'AC-7').targets, ['C2']);
  assert.equal(find(bundle.acs, 'AC-7').section, 'C');
});

test('sc0101: questions', () => {
  const { bundle, notes } = parseFixture('sc0101');
  assert.deepEqual(
    bundle.questions.map((q) => q.key),
    ['sc0101/Q1', 'sc0101/Q2', 'sc0101/Q3', 'sc0101/Q4', 'sc0101/Q5'],
  );
  const q1 = find(bundle.questions, 'sc0101/Q1');
  assert.equal(q1.priority, 'high');
  assert.equal(q1.status, 'closed');
  assert.equal(q1.itemKey, 'B1');
  assert.match(q1.body, /Tìm theo ISBN/);
  assert.match(q1.body, /a\) Khớp đúng/);
  assert.match(q1.answer, /a\) Khớp đúng \(PM, 2026-11-30\)/);
  const q2 = find(bundle.questions, 'sc0101/Q2');
  assert.deepEqual([q2.priority, q2.status], ['normal', 'answered']);
  const q3 = find(bundle.questions, 'sc0101/Q3');
  assert.deepEqual([q3.priority, q3.status, q3.itemKey, q3.answer], ['low', 'open', 'C2', undefined]);
  const q4 = find(bundle.questions, 'sc0101/Q4');
  assert.deepEqual([q4.priority, q4.status, q4.itemKey], ['normal', 'open', undefined]);
  assert.equal(find(bundle.questions, 'sc0101/Q5').status, 'open');
  assert.equal(kinds(notes, 'unknown-priority').length, 1);
  assert.equal(kinds(notes, 'unknown-status').length, 1);
  assert.match(kinds(notes, 'unknown-priority')[0].detail, /Gấp/);
  assert.match(kinds(notes, 'unknown-status')[0].detail, /Hold/);
});

test('sc0101: design and notes', () => {
  const { bundle, notes } = parseFixture('sc0101');
  assert.equal(bundle.designs.length, 1);
  const d = bundle.designs[0];
  assert.equal(d.key, 'list');
  assert.equal(d.label, 'list');
  assert.match(d.sha256, /^[0-9a-f]{64}$/);
  assert.ok(Buffer.from(d.imageBase64, 'base64').subarray(1, 4).toString() === 'PNG');
  assert.match(kinds(notes, 'item-without-box')[0].detail, /A3/);
  assert.match(kinds(notes, 'box-without-item')[0].detail, /Z9/);
  assert.match(kinds(notes, 'unknown-type')[0].detail, /B4.*Slider/);
  assert.ok(kinds(notes, 'unresolved-ref').some((n) => /B99/.test(n.detail)));
  const skipped = kinds(notes, 'skipped-heading').map((n) => n.detail).join('\n');
  assert.match(skipped, /Màn hình liên quan/);
  assert.match(skipped, /Đối chiếu nguồn/);
  assert.match(skipped, /Lịch sử thay đổi/);
});

test('sc0102 (CRLF + BOM) parses like LF', () => {
  const { bundle, notes } = parseFixture('sc0102');
  assert.equal(bundle.screen.screenId, 'sc0102');
  assert.deepEqual(
    bundle.items.map((i) => i.key),
    ['A1', 'B1', 'B2', 'B3', 'B4'],
  );
  assert.equal(find(bundle.items, 'B3').type, 'Datepicker');
  assert.equal(find(bundle.items, 'B1').spec.required, true);
  assert.equal(find(bundle.items, 'B3').spec.default, 'Hôm nay + 14 ngày');
  assert.match(find(bundle.rules, 'BR-2').logic, /`YYYY\/MM\/DD\|aaa`/);
  assert.deepEqual(find(bundle.questions, 'sc0102/Q1').itemKey, 'B3');
  assert.equal(bundle.acs.length, 3);
  assert.ok(!bundle.rules.some((r) => r.key === 'MESSAGES' && !r.logic.includes('E_01')));
  assert.equal(kinds(notes, 'unknown-type').length, 0);
});

test('a spec with spec_format other throws SsotFormatError naming the value', () => {
  const files = { screenId: 'x1', spec: '/v/x1_SPEC.md', qa: null, boxes: null };
  const text = '---\nscreen_id: x1\ntitle: X\nspec_format: other\n---\n# X\n';
  assert.throws(
    () => parseScreen(files, () => text),
    (e) => e instanceof SsotFormatError && /other/.test(e.message),
  );
  const none = '---\nscreen_id: x1\n---\n# X\n';
  assert.throws(() => parseScreen(files, () => none), SsotFormatError);
});

test('missing boxes / QA / image files give notes, not crashes; unknown anchors stay text', () => {
  const files = { screenId: 'x1', spec: '/v/x1_SPEC.md', qa: null, boxes: '/v/assets/x1_annotation-boxes.json' };
  const spec = [
    '---',
    'screen_id: x1',
    'title: X',
    'spec_format: ssot',
    '---',
    '# x1',
    '## 4. Quy tắc',
    '- **BR-1. Rule.**<a id="br-1"></a> See [Ghost · BR-9](#br-9).',
    '## 6. Màn hình: item & hành vi',
    '### A. Area',
    '| ID | Label | Tiếng Việt | Loại | Hành vi |',
    '|---|---|---|---|---|',
    '| A1 | ラベル | Nhãn | Nút | Xem [Ghost · BR-9](#br-9) |',
  ].join('\n');
  const { bundle, notes } = parseScreen(files, (p) => {
    if (p === files.spec) return spec;
    throw new Error('ENOENT');
  });
  assert.equal(bundle.items.length, 1);
  assert.equal(bundle.designs.length, 0);
  assert.equal(bundle.questions.length, 0);
  assert.ok(kinds(notes, 'missing-file').length >= 2);
  assert.ok(kinds(notes, 'unresolved-ref').some((n) => /br-9/i.test(n.detail)));
  assert.match(bundle.items[0].spec.logic, /Xem Ghost · BR-9/);
  assert.doesNotMatch(bundle.rules[0].logic, /key:BR-9/);
});

test('parseProject: shared specs, reference docs, overview with actors, skipped screen-flow', () => {
  const d = discoverSpecFolder(FIX);
  const { bundle, notes } = parseProject(d.root, d.common, d.docs, read);
  assert.deepEqual(bundle.sharedSpecs.map((s) => s.key).sort(), ['_common/loan-rules', '_common/messages', 'docs/glossary']);
  const lr = find(bundle.sharedSpecs, '_common/loan-rules');
  assert.equal(lr.name, 'Quy tắc mượn sách chung');
  assert.match(lr.logic, /Hạn mượn mặc định 14 ngày/);
  assert.doesNotMatch(lr.logic, /^# /m);
  assert.doesNotMatch(lr.logic, /<a id/);
  assert.equal(find(bundle.sharedSpecs, 'docs/glossary').name, 'Từ điển thuật ngữ');
  assert.match(bundle.overview.body, /Hệ thống giúp thư viện công cộng/);
  assert.deepEqual(
    bundle.overview.actors.map((a) => a.name),
    ['Thủ thư (司書)', 'Nhân viên quầy (受付)'],
  );
  assert.match(bundle.overview.actors[0].description, /Quản lý kho sách/);
  assert.ok(kinds(notes, 'skipped-file').some((n) => /screen-flow/.test(n.detail)));
});

const mini = (extra = []) =>
  [
    '---',
    'screen_id: x1',
    'title: X',
    'spec_format: ssot',
    '---',
    '# x1',
    '## 6. Màn hình: item & hành vi',
    '### A. Area',
    '| ID | Label | Tiếng Việt | Loại | Hành vi |',
    '|---|---|---|---|---|',
    '| A1 | ラベル | Nhãn | Nút | — |',
    '| A1 | ラベル | Nhãn 2 | Nút | — |',
    '## 7. Message',
    '| Mã | Câu |',
    '|---|---|',
    '| <a id="m1"></a>E_01 | Lỗi |',
    '## 8. Tiêu chí nghiệm thu',
    '#### Khu A',
    '| AC | Quy tắc | Given | When | Then |',
    '|---|---|---|---|---|',
    '| AC-1 | [Message](#messages), A1 | g | w | t |',
    ...extra,
  ].join('\n');

test('review fixes: stripTags on messages, duplicate notes, #messages anchor, relative source path', () => {
  const files = { screenId: 'x1', root: '/v', spec: '/v/specs/x1/x1_SPEC.md', qa: null, boxes: null };
  const { bundle, notes } = parseScreen(files, () => mini());
  assert.doesNotMatch(find(bundle.rules, 'MESSAGES').logic, /<a id/);
  assert.equal(bundle.items.length, 1);
  assert.ok(kinds(notes, 'duplicate-key').some((n) => /A1/.test(n.detail)));
  assert.match(bundle.acs[0].given, /^\[@MESSAGES Message\]\(key:MESSAGES\)/);
  assert.ok(!kinds(notes, 'unresolved-ref').some((n) => /messages/i.test(n.detail)));
  assert.equal(bundle.source.path, 'specs/x1/x1_SPEC.md');
});

test('review fixes: boxes — image outside screen folder, item boxed twice', () => {
  const files = { screenId: 'x1', root: '/v', spec: '/v/specs/x1/x1_SPEC.md', qa: null, boxes: '/v/specs/x1/assets/b.json' };
  const reads = [];
  const json = JSON.stringify({
    out: { image: '../../../secret.png', boxes: { A1: [0, 0, 1, 1] } },
    d1: { image: 'assets/a.png', boxes: { A1: [0, 0, 1, 1] } },
    d2: { image: 'assets/a.png', boxes: { A1: [0.5, 0.5, 0.1, 0.1] } },
  });
  const { bundle, notes } = parseScreen(files, (p) => {
    reads.push(p);
    if (p === files.boxes) return json;
    if (p === files.spec) return mini();
    return Buffer.from([0x89, 0x50]);
  });
  assert.ok(!reads.some((p) => p.includes('secret')));
  assert.ok(kinds(notes, 'missing-file').some((n) => /out/.test(n.detail)));
  assert.deepEqual(bundle.designs.map((d) => d.key), ['d1', 'd2']);
  assert.equal(bundle.items[0].designKey, 'd1');
  assert.ok(kinds(notes, 'duplicate-key').some((n) => /boxed in designs d1 and d2/.test(n.detail)));
});

test('review fixes: discovery reports a missing depends_on and skips dot-folders and node_modules', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'ssot-'));
  try {
    mkdirSync(join(dir, 'specs', 's1', 'node_modules'), { recursive: true });
    mkdirSync(join(dir, 'specs', 's1', '.hidden'), { recursive: true });
    writeFileSync(join(dir, 'specs', 's1', 's1_SPEC.md'), '---\nscreen_id: s1\nspec_format: ssot\ndepends_on:\n  - ../_common/nope.md\n---\n# s1\n');
    writeFileSync(join(dir, 'specs', 's1', 'node_modules', 'a.csv'), 'x');
    writeFileSync(join(dir, 'specs', 's1', '.hidden', 'b.csv'), 'x');
    writeFileSync(join(dir, 'specs', 's1', 'c.csv'), 'x');
    writeFileSync(join(dir, 'outside.csv'), 'x');
    const folder = discoverSpecFolder(dir);
    assert.deepEqual(folder.skipped, ['specs/s1/c.csv']);
    const single = discoverSpecFolder(join(dir, 'specs', 's1', 's1_SPEC.md'));
    assert.ok(kinds(single.notes, 'missing-file').some((n) => /nope\.md/.test(n.detail)));
    assert.equal(single.screens[0].root, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- final review fix wave ---------------------------------------------------------------------

const sc0102Text = () => readFileSync(join(FIX, 'specs', 'sc0102', 'sc0102_SPEC.md'), 'utf8');
function parseText(text) {
  const files = { screenId: 'sc0102', root: FIX, spec: join(FIX, 'specs', 'sc0102', 'sc0102_SPEC.md'), qa: null, boxes: null };
  return parseScreen(files, (p) => (p === files.spec ? text : readFileSync(p)));
}

test('I1: a drifted area heading never gives an item section null', () => {
  for (const heading of ['### Khu B: Nhập (入力)', '### B) Nhập (入力)']) {
    const { bundle } = parseText(sc0102Text().replace('### B. Nhập (入力)', heading));
    assert.deepEqual(bundle.items.filter((i) => i.key.startsWith('B')).map((i) => i.section), ['B', 'B', 'B', 'B'], heading);
    assert.ok(bundle.sections.some((s) => s.code === 'B'), heading);
  }
  // A heading with no code at all: no section key (not null), and the report says so.
  const { bundle, notes } = parseText(sc0102Text().replace('### B. Nhập (入力)', '### Nhập (入力)'));
  for (const it of bundle.items.filter((i) => i.key.startsWith('B'))) assert.ok(!('section' in it), `${it.key} has section ${it.section}`);
  assert.ok(bundle.items.every((i) => i.section === undefined || typeof i.section === 'string'));
  assert.ok(kinds(notes, 'item-without-section').some((n) => /B1/.test(n.detail) && /Nhập/.test(n.detail)));
});

test('I2: a loose-list rule keeps the text after a blank line; stray rules text is noted', () => {
  const loose = sc0102Text().replace(
    '  - Vi phạm → hiện message `E_01`.',
    '  - Vi phạm → hiện message `E_01`.\n\n  - Thẻ hết hạn → hiện message `E_01`.\n\nGhi chú lạc: dòng này không thuộc quy tắc nào.',
  );
  const { bundle, notes } = parseText(loose);
  const br1 = find(bundle.rules, 'BR-1');
  assert.match(br1.logic, /Vi phạm/);
  assert.match(br1.logic, /Thẻ hết hạn → hiện message `E_01`/);
  assert.doesNotMatch(br1.logic, /Ghi chú lạc/);
  assert.match(find(bundle.rules, 'BR-2').logic, /Hạn trả = hôm nay/);
  assert.ok(kinds(notes, 'rules-text-not-read').some((n) => /Ghi chú lạc/.test(n.detail)));
  // The unchanged fixture leaves no stray text.
  assert.equal(kinds(parseText(sc0102Text()).notes, 'rules-text-not-read').length, 0);
});

test('M4: a bracket in an item or rule name does not break the reference link', () => {
  const text = sc0102Text()
    .replace('| B1 | 会員番号 | Mã thẻ bạn đọc |', '| B1 | 会員番号 | [必須] Mã thẻ bạn đọc |')
    .replace('**BR-1. Điều kiện cho mượn.**', '**BR-1. Điều kiện [chính] cho mượn.**')
    .replace('| Nút | → [Bấm đăng ký · UI-1](#ui-1) |', '| Nút | Sau B1 → [Bấm đăng ký · UI-1](#ui-1) |');
  const { bundle } = parseText(text);
  // Every key link is readable by the server's `[label](key:…)` pattern: no `]` inside a label.
  const all = [...bundle.items.map((i) => i.spec.logic), ...bundle.rules.map((r) => r.logic), ...bundle.acs.map((a) => a.given)].join('\n');
  for (const m of all.matchAll(/\(key:[^)\s]+\)/g)) {
    const before = all.slice(0, m.index);
    assert.ok(/\[[^\]]*\]$/.test(before), `unreadable link before ${m[0]}`);
  }
  assert.match(find(bundle.acs, 'AC-1').given, /\[@BR-1 Điều kiện \(chính\) cho mượn\]\(key:BR-1\)/);
  assert.match(find(bundle.items, 'B4').spec.logic, /^Sau \[@B1 \(必須\) Mã thẻ bạn đọc\]\(key:B1\)/);
  assert.match(find(bundle.items, 'B2').spec.logic, /^Kiểm tra → \[@BR-1 Điều kiện cho mượn\]\(key:BR-1\)/);
});

// Task 12: keys struck out by the BrSE are not elements; AC and question rows continue after a blank line.
function parseStruck(spec = STRUCK_SPEC, qa = STRUCK_QA) {
  const dir = join(FIX, 'specs', 'sc0103');
  const files = { screenId: 'sc0103', root: FIX, spec: join(dir, 'sc0103_SPEC.md'), qa: join(dir, 'sc0103_QA.md'), boxes: null };
  const texts = { [files.spec]: spec, [files.qa]: qa };
  const parsed = parseScreen(files, (p) => texts[p]);
  return { ...parsed, counts: countInFile(spec, qa, null) };
}

test('struck-out keys are not elements; the live row reusing one wins; continued AC and question rows are read', () => {
  const { bundle, notes, counts } = parseStruck();
  const keys = [bundle.items, bundle.rules, bundle.acs, bundle.questions].flatMap((xs) => xs.map((x) => x.key));
  assert.deepEqual(keys.filter((k) => k.includes('~')), []);
  assert.deepEqual(bundle.items.map((i) => i.key), ['A1', 'A3']);
  assert.equal(find(bundle.items, 'A3').name.vi, 'Trả');
  assert.deepEqual(bundle.rules.map((r) => r.key), ['BR-1', 'UI-1']);
  assert.deepEqual(bundle.acs.map((a) => a.key), ['AC-1', 'AC-3', 'AC-4']);
  assert.deepEqual(bundle.questions.map((q) => q.key), ['sc0103/Q1', 'sc0103/Q3', 'sc0103/Q4']);
  assert.equal(find(bundle.acs, 'AC-4').then, 'Không báo phí');
  assert.equal(kinds(notes, 'duplicate-key').length, 0);
  // The struck-out rule and its sub-line are not "rules text not read": they are listed as struck out.
  assert.equal(kinds(notes, 'rules-text-not-read').length, 0);
  assert.deepEqual(kinds(notes, 'struck-out').map((n) => n.detail), ['BR-2', 'UI-2', 'A2', 'A3', 'AC-2', 'Q2']);
  // The independent counter agrees, and every element names its own piece.
  assert.deepEqual(counts, {
    items: ['A1', 'A3'],
    anchors: [],
    br: ['BR-1'],
    ui: ['UI-1'],
    acs: ['AC-1', 'AC-3', 'AC-4'],
    questions: ['Q1', 'Q3', 'Q4'],
  });
  assert.deepEqual(compareCounts(counts, bundle), []);
  assert.deepEqual(comparePieces(bundle), []);
});

test('AC and question rows after a note line or a prose paragraph continue the table; parser and counter agree', () => {
  const spec = STRUCK_SPEC.replace(/(\| ~~AC-2~~[^\n]*\n)\n/, '$1> Ghi chú: thêm sau buổi họp.\n');
  const qa = STRUCK_QA.replace(
    /(\| ~~Q2~~[^\n]*\n)\n/,
    '$1\nCác câu dưới đây thêm sau buổi họp với thủ thư: Q3 hỏi về trả hộ, Q4 về sách hỏng. Chưa ai trả lời.\n\n',
  );
  const { bundle, counts } = parseStruck(spec, qa);
  assert.deepEqual(bundle.acs.map((a) => a.key), ['AC-1', 'AC-3', 'AC-4']);
  assert.deepEqual(bundle.questions.map((q) => q.key), ['sc0103/Q1', 'sc0103/Q3', 'sc0103/Q4']);
  assert.equal(find(bundle.questions, 'sc0103/Q4').status, 'open');
  assert.deepEqual(compareCounts(counts, bundle), []);
  assert.deepEqual(comparePieces(bundle), []);
});

test('a key cell struck only in part stays a key, so the counter reports it; a wholly struck one is skipped by both', () => {
  const spec = STRUCK_SPEC.replace('| ~~A2~~ |', '| A5 ~~A2~~ |').replace('| ~~AC-2~~ |', '| AC-5 ~~(cũ)~~ |');
  const qa = STRUCK_QA.replace('| ~~Q2~~ |', '| ~~ Q2 ~~ |');
  const { bundle, notes, counts } = parseStruck(spec, qa);
  assert.deepEqual(compareCounts(counts, bundle), [
    { kind: 'items', missingInBundle: [], extraInBundle: ['A5 ~~A2~~'] },
    { kind: 'acs', missingInBundle: [], extraInBundle: ['AC-5 ~~(cũ)~~'] },
  ]);
  // The wholly struck cells (`|  ~~A3~~  |`, `~~ Q2 ~~`) are still skipped on both sides.
  assert.deepEqual(kinds(notes, 'struck-out').map((n) => n.detail), ['BR-2', 'UI-2', 'A3', 'Q2']);
  assert.ok(!counts.items.some((k) => k.includes('~')) && !counts.questions.some((k) => k.includes('~')));
  assert.deepEqual(bundle.questions.map((q) => q.key), ['sc0103/Q1', 'sc0103/Q3', 'sc0103/Q4']);
});
