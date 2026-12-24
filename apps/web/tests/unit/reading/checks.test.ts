// The reading checks as pure functions (design 2026-12-22-spec-rewrite §5.7, plan part 2–3 Task 8):
// each check on a hand-built model, one case with a finding and one without.
import { describe, expect, it } from 'vitest';

const { CHECKS, runChecks, japaneseWithoutMeaning, bareScreenRefs, nameParts, sentencesOf } = await import('@/lib/reading/checks/rules');

type Model = import('@/lib/reading/checks/types').ReadingModel;
type Item = import('@/lib/reading/checks/types').ModelItem;
type Ac = import('@/lib/reading/checks/types').ModelAc;
type Question = import('@/lib/reading/checks/types').ModelQuestion;
type CheckId = import('@/lib/reading/checks/types').CheckId;

const item = (key: string, o: Partial<Item> = {}): Item => ({
  key,
  owned: true,
  rewritten: [`item:${key}`],
  texts: [],
  box: true,
  noBoxReason: null,
  gaps: '',
  ...o,
});
const ac = (key: string, o: Partial<Ac> = {}): Ac => ({
  key,
  owned: true,
  rewritten: [key.replace(/\.\d+$/, '')],
  texts: [],
  section: 'A',
  targets: [{ key: 'A1', section: 'A' }],
  wait: null,
  ...o,
});
const question = (key: string, o: Partial<Question> = {}): Question => ({ key, owned: true, rewritten: [key], texts: [], sides: [], ...o });
const model = (o: Partial<Model> = {}): Model => ({
  scope: 'sc0101',
  owned: true,
  notShown: [],
  notRewritten: [],
  pieces: ['item:A1', 'AC-1', 'Q1'],
  screens: [
    { id: 'sc0101', name: 'Tìm sách' },
    { id: 'sc0102', name: 'Chi tiết sách' },
  ],
  items: [item('A1')],
  parts: [],
  acs: [ac('AC-1')],
  questions: [],
  others: [],
  ...o,
});
const run = (id: CheckId, m: Model) => CHECKS[id].run(m);
const keys = (id: CheckId, m: Model) => run(id, m).map((f) => f.key);
const withText = (text: string, field = 'logic') => model({ items: [item('A1', { texts: [{ field, text }] })] });

describe('own-pieces (error)', () => {
  it('an owned item, AC or Qn not written from its own piece', () => {
    const m = model({
      pieces: ['item:A1', 'item:B1', 'AC-1', 'AC-2', 'Q1'],
      items: [item('A1', { rewritten: ['data:A1'] }), item('B1', { owned: false, rewritten: [] }), item('C1', { rewritten: [] })],
      acs: [ac('AC-1.1', { rewritten: ['AC-2'], targets: [{ key: 'A1', section: 'A' }] }), ac('AC-2')],
      questions: [question('Q1', { rewritten: [] }), question('I-1', { rewritten: [] })],
    });
    expect(run('own-pieces', m)).toEqual([
      { check: 'own-pieces', key: 'A1', message: 'A1 is not written from its own piece item:A1: name it in sources' },
      { check: 'own-pieces', key: 'AC-1.1', message: 'AC-1.1 is not written from its own piece AC-1: name it in sources' },
      { check: 'own-pieces', key: 'Q1', message: 'Q1 is not written from its own piece Q1: name it in sources' },
    ]);
    expect(CHECKS['own-pieces'].level).toBe('error');
  });

  it('none when each owned card links its piece, or the piece is not in the file', () => {
    expect(run('own-pieces', model({ questions: [question('Q1')] }))).toEqual([]);
    expect(run('own-pieces', model({ pieces: [], items: [item('A1', { rewritten: [] })] }))).toEqual([]);
  });
});

describe('coverage', () => {
  it('one warning per piece not shown or not rewritten, once the screen is owned', () => {
    const m = model({ notShown: ['text:note'], notRewritten: ['item:B1'] });
    expect(run('coverage', m)).toEqual([
      { check: 'coverage', key: 'text:note', message: 'no element shows this piece: write it into an element or drop it' },
      { check: 'coverage', key: 'item:B1', message: 'shown only verbatim: rewrite it into an element or drop it' },
    ]);
  });
  it('none on a screen nobody rewrote', () => {
    expect(run('coverage', model({ owned: false, notShown: ['text:note'] }))).toEqual([]);
  });
});

describe('one-target', () => {
  it('an owned AC with two targets, or in another section than its target', () => {
    const m = model({
      acs: [
        ac('AC-1', { targets: [{ key: 'A1', section: 'A' }, { key: 'B1', section: 'B' }] }),
        ac('AC-2', { rewritten: ['AC-2'], section: 'A', targets: [{ key: 'B1', section: 'B' }] }),
        ac('AC-3', { owned: false, rewritten: [], targets: [] }),
      ],
    });
    expect(run('one-target', m).map((f) => f.message)).toEqual([
      'has 2 targets: an AC tests exactly one item or part',
      'is in section A, its target B1 in section B',
    ]);
  });
  it('none for one target in the same section', () => {
    expect(run('one-target', model())).toEqual([]);
  });
});

describe('card-ac-or-gap', () => {
  it('an owned card no AC targets and with no gap', () => {
    expect(keys('card-ac-or-gap', model({ items: [item('A1'), item('B1'), item('C1', { gaps: '- Chưa rõ giới hạn' }), item('D1', { owned: false })] }))).toEqual(['B1']);
  });
  it('none when an AC targets it', () => {
    expect(run('card-ac-or-gap', model())).toEqual([]);
  });
});

describe('split-numbering', () => {
  it('an owned AC written from AC-n keyed otherwise', () => {
    const f = run('split-numbering', model({ acs: [ac('AC-3', { rewritten: ['AC-2'] }), ac('AC-21', { rewritten: ['AC-2'] })] }));
    expect(f.map((x) => [x.key, x.message])).toEqual([
      ['AC-3', 'written from AC-2: key it AC-2 or AC-2.m'],
      ['AC-21', 'written from AC-2: key it AC-2 or AC-2.m'],
    ]);
  });
  it('none for AC-n and AC-n.m', () => {
    expect(run('split-numbering', model({ acs: [ac('AC-2', { rewritten: ['AC-2'] }), ac('AC-2.1', { rewritten: ['AC-2'] })] }))).toEqual([]);
  });
});

describe('japanese meaning', () => {
  it('a Japanese run with no meaning in parentheses in its sentence', () => {
    expect(japaneseWithoutMeaning('貸出 là nút chính')).toEqual(['貸出']);
    expect(run('japanese-meaning', withText('貸出 là nút chính'))).toEqual([
      { check: 'japanese-meaning', key: 'A1', message: 'logic: 貸出 needs its meaning in Latin letters in ( … ) in the same sentence' },
    ]);
  });
  it('a meaning after the sentence ends, in a table cell or with no Latin letter does not count', () => {
    expect(japaneseWithoutMeaning('Bấm 貸出. Sau đó (cho mượn).')).toEqual(['貸出']);
    expect(japaneseWithoutMeaning('| 貸出 | (cho mượn) |')).toEqual(['貸出']);
    expect(japaneseWithoutMeaning('Bấm 貸出 (貸出)')).toEqual(['貸出', '貸出']);
  });
  it('none for a meaning in parentheses, in backticks too, and for Vietnamese-only text', () => {
    expect(run('japanese-meaning', withText('Bấm 貸出 (kashidashi – cho mượn) xong. Rồi bấm `返却` (trả).'))).toEqual([]);
    expect(run('japanese-meaning', withText('`貸出` (cho mượn) là nút chính'))).toEqual([]);
    expect(run('japanese-meaning', withText('Nút chính của màn tìm sách.'))).toEqual([]);
  });
  it('a . ! ? ends the sentence only before whitespace or the end: v.v.), 1.000 and vd. inside the meaning do not', () => {
    expect(japaneseWithoutMeaning('Phí 延滞金 tính theo 1.000 đồng (phí trễ hạn).')).toEqual([]);
    expect(japaneseWithoutMeaning('Bấm 貸出 (vd. cho mượn, gia hạn v.v.) để tiếp.')).toEqual([]);
    expect(japaneseWithoutMeaning('Bấm 貸出. (cho mượn)')).toEqual(['貸出']);
  });
  it('a full-width parenthesis holds a meaning too; a run inside a meaning with Latin letters is not checked', () => {
    expect(japaneseWithoutMeaning('Bấm 貸出（cho mượn）.')).toEqual([]);
    expect(japaneseWithoutMeaning('Bấm 貸出 (かしだし – cho mượn).')).toEqual([]);
    expect(japaneseWithoutMeaning('Bấm （貸出）.')).toEqual(['貸出']);
  });
  it('reads only owned elements', () => {
    expect(run('japanese-meaning', model({ items: [item('A1', { owned: false, texts: [{ field: 'logic', text: '検索ボタン' }] })] }))).toEqual([]);
  });
});

describe('bare-screen-ref', () => {
  it('the listed phrases, word bounded and in any case', () => {
    expect(bareScreenRefs('Quay lại Màn Trước rồi mở màn chi tiết.', [])).toEqual(['"Màn Trước"', '"màn chi tiết"']);
    expect(bareScreenRefs('Ở màn hình này', [])).toEqual(['"màn hình này"']);
    expect(bareScreenRefs('màn sau cùng là màn sách', [])).toEqual(['"màn sau"']);
  });
  it('a screen id with no name after it', () => {
    expect(run('bare-screen-ref', withText('sc0102 mở ra'))).toEqual([
      { check: 'bare-screen-ref', key: 'A1', message: 'logic: sc0102 without its name "Chi tiết sách": name the screen by its id and name' },
    ]);
  });
  it('none for an id followed by its name, or an id inside a longer code', () => {
    expect(run('bare-screen-ref', withText('Mở sc0102 Chi tiết sách.'))).toEqual([]);
    expect(run('bare-screen-ref', withText('Mở sc0102 (chi tiết sách).'))).toEqual([]);
    expect(run('bare-screen-ref', withText('Mã sc01023 không phải màn hình.'))).toEqual([]);
  });
});

describe('screen references with the fixture titles', () => {
  const screens = [
    { id: 'sc0101', name: 'Book Search (蔵書検索) — Tìm sách trong thư viện' },
    { id: 'sc0102', name: 'Loan Registration (貸出登録) — Đăng ký cho mượn sách' },
  ];
  const titled = (text: string) => model({ screens, items: [item('A1', { texts: [{ field: 'logic', text }] })] });
  it('a part of the name after the id is enough', () => {
    expect(nameParts(screens[1].name)).toEqual([
      'loan registration (貸出登録) — đăng ký cho mượn sách',
      'loan registration (貸出登録)',
      'loan registration',
      '貸出登録',
      'đăng ký cho mượn sách',
    ]);
    for (const text of ['Mở sc0102 Đăng ký cho mượn sách.', 'Mở sc0102 (Loan Registration).', 'Mở sc0102 – 貸出登録.']) {
      expect(run('bare-screen-ref', titled(text))).toEqual([]);
    }
    expect(keys('bare-screen-ref', titled('Mở sc0102 Đăng ký.'))).toEqual(['A1']);
  });
  it('the whole title after the id gives neither a bare reference nor a Japanese warning', () => {
    const m = titled('Mở sc0102 Loan Registration (貸出登録) — Đăng ký cho mượn sách. Quay về sc0101 Book Search (蔵書検索) — Tìm sách trong thư viện.');
    expect(run('bare-screen-ref', m)).toEqual([]);
    expect(run('japanese-meaning', m)).toEqual([]);
    // The same Japanese without the screen id before it still needs its meaning.
    expect(keys('japanese-meaning', titled('Mở màn đăng ký (貸出登録) — Đăng ký cho mượn sách.'))).toEqual(['A1']);
  });
});

describe('duplicate-text', () => {
  const long = 'Khi người dùng bấm Tìm, hệ thống tìm sách theo từ khoá đã nhập.';
  it('the same sentence in two elements', () => {
    expect(sentencesOf(`- ${long}\n- Ngắn.`)).toEqual(['khi người dùng bấm tìm, hệ thống tìm sách theo từ khoá đã nhập']);
    const m = model({
      items: [item('A1', { texts: [{ field: 'logic', text: `${long} Thêm.` }] })],
      parts: [{ key: 'COMMON', owned: true, rewritten: [], texts: [{ field: 'logic', text: `1. ${long.toUpperCase()}` }] }],
    });
    expect(run('duplicate-text', m)).toEqual([
      { check: 'duplicate-text', key: 'COMMON', message: 'repeats a sentence of item A1: "khi người dùng bấm tìm, hệ thống tìm sách theo từ khoá đã n…": keep it in one place' },
    ]);
  });
  it('Markdown table lines are not sentences: a repeated table header in two ACs gives none', () => {
    const table = '| Trường dữ liệu nhập vào | Giá trị mẫu dùng khi kiểm thử |\n|---|---|\n| Từ khoá | sách |';
    expect(sentencesOf(table)).toEqual([]);
    const given = (key: string, row: string) => ac(key, { texts: [{ field: 'given', text: `${table.split('\n').slice(0, 2).join('\n')}\n${row}` }] });
    expect(run('duplicate-text', model({ acs: [given('AC-1', '| Từ khoá | sách |'), given('AC-2', '| Từ khoá | báo |')] }))).toEqual([]);
  });
  it('ACs are test cases that each state their own setup and result: a sentence repeated between two ACs gives none, one repeated from a card still warns', () => {
    const setup = 'Thủ thư đang ở sc0101 Tìm sách, bảng có 45 sách thoả điều kiện tìm.';
    const result = '- Bảng về trang 1 và Số kết quả (C1) hiện tổng 45 cuốn sách.';
    const steps = (key: string) =>
      ac(key, { texts: [{ field: 'given', text: setup }, { field: 'when', text: 'Thủ thư bấm Tìm (B3) ở trang 3 của bảng kết quả.' }, { field: 'then', text: result }] });
    expect(run('duplicate-text', model({ acs: [steps('AC-6.1'), steps('AC-6.2'), steps('AC-9')] }))).toEqual([]);
    const m = model({ items: [item('C1', { texts: [{ field: 'logic', text: setup }] })], acs: [steps('AC-6.1'), steps('AC-9')] });
    expect(run('duplicate-text', m)).toEqual([
      { check: 'duplicate-text', key: 'AC-6.1', message: 'repeats a sentence of item C1: "thủ thư đang ở sc0101 tìm sách, bảng có 45 sách thoả điều k…": keep it in one place' },
      { check: 'duplicate-text', key: 'AC-9', message: 'repeats a sentence of item C1: "thủ thư đang ở sc0101 tìm sách, bảng có 45 sách thoả điều k…": keep it in one place' },
    ]);
  });
  it('a sentence of an AC repeated in a question still warns', () => {
    const m = model({ acs: [ac('AC-1', { texts: [{ field: 'given', text: long }] })], questions: [question('Q1', { texts: [{ field: 'body', text: long }] })] });
    expect(run('duplicate-text', m)).toEqual([
      { check: 'duplicate-text', key: 'Q1', message: 'repeats a sentence of ac AC-1: "khi người dùng bấm tìm, hệ thống tìm sách theo từ khoá đã n…": keep it in one place' },
    ]);
  });
  it('none within one element, nor for short sentences', () => {
    expect(run('duplicate-text', model({ items: [item('A1', { texts: [{ field: 'logic', text: long }, { field: 'facts', text: long }] })] }))).toEqual([]);
    const m = model({ items: [item('A1', { texts: [{ field: 'logic', text: 'Bấm Tìm.' }] }), item('B1', { texts: [{ field: 'logic', text: 'Bấm Tìm.' }] })] });
    expect(run('duplicate-text', m)).toEqual([]);
  });
});

describe('item-box', () => {
  it('an owned item with no box and no reason', () => {
    expect(keys('item-box', model({ items: [item('A1', { box: false }), item('B1', { box: false, noBoxReason: 'chỉ là phím tắt' }), item('C1', { box: false, owned: false })] }))).toEqual(['A1']);
  });
  it('none with a box', () => {
    expect(run('item-box', model())).toEqual([]);
  });
});

describe('wait-question', () => {
  it('an AC waiting on a closed question', () => {
    expect(run('wait-question', model({ acs: [ac('AC-1', { wait: { key: 'Q1', status: 'closed' } })] }))).toEqual([
      { check: 'wait-question', key: 'AC-1', message: 'waits on Q1, which is closed: the wait no longer applies; remove it or rewrite the AC from the answer' },
    ]);
  });
  it('none while it is open or answered (an answered question may still be partly open)', () => {
    expect(run('wait-question', model({ acs: [ac('AC-1', { wait: { key: 'Q1', status: 'open' } })] }))).toEqual([]);
    expect(run('wait-question', model({ acs: [ac('AC-1', { wait: { key: 'Q1', status: 'answered' } })] }))).toEqual([]);
  });
});

describe('issue-quote (error)', () => {
  const side = { label: 'Spec', piece: 'BR-1', hash: 'abcdef1234', quote: 'tối đa   100 ký tự' };
  it('a quote not in the piece text at its hash, or no text stored', () => {
    const m = model({ questions: [question('I-1', { rewritten: ['BR-1'], sides: [{ ...side, text: 'tối đa 50 ký tự' }, { ...side, label: 'Màn', text: null }] })] });
    expect(run('issue-quote', m)).toEqual([
      { check: 'issue-quote', key: 'I-1', message: 'side "Spec": the quote is not in BR-1 at abcdef1 — write I-1 again with a fresh issue, or without issue' },
      { check: 'issue-quote', key: 'I-1', message: 'side "Màn": no text of BR-1 at abcdef1 is stored — write I-1 again with a fresh issue, or without issue' },
    ]);
    expect(CHECKS['issue-quote'].level).toBe('error');
  });
  it('none when the quote is there, whitespace aside', () => {
    expect(run('issue-quote', model({ questions: [question('I-1', { sides: [{ ...side, text: 'Tên: tối đa\n100 ký tự' }] })] }))).toEqual([]);
  });
});

describe('runChecks', () => {
  it('splits errors and warnings, and a project runs only the checks it is given', () => {
    const m = model({ notShown: ['text:x'], items: [item('A1', { rewritten: [] })] });
    const all = runChecks(m);
    expect(all.errors.map((f) => f.check)).toEqual(['own-pieces']);
    expect(all.warnings.map((f) => f.check)).toEqual(['coverage']);
    expect(runChecks(m, ['coverage']).errors).toEqual([]);
  });
});
