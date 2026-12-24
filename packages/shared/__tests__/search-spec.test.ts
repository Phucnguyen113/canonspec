import { describe, expect, it } from 'vitest';
import { foldForSearch, searchSpecItems, stripMarkdown, type SearchSpecRow } from '../search-spec';
import { parseSpecMarkdown, type SpecMdBlock, type SpecMdInline, type SpecMdList } from '../spec-markdown';

const LANGS = ['vi', 'en', 'ja'] as const;
const OPTS = { language: 'vi', languages: LANGS, limit: 20 };

function row(overrides: Partial<SearchSpecRow> = {}): SearchSpecRow {
  return {
    nodeId: 'n1',
    badge: 1,
    screenId: 's1',
    screenCode: 'Ad_JF_001',
    screenName: 'Danh sách',
    screenDescription: null,
    screenStatus: 'draft',
    itemName: { vi: 'Nút lưu', en: 'Save button', ja: '保存' },
    logic: null,
    constraints: [],
    sectionName: null,
    ...overrides,
  };
}

function ok<R extends SearchSpecRow>(result: ReturnType<typeof searchSpecItems<R>>) {
  if (!result.ok) throw new Error(`expected ok, got: ${result.error}`);
  return result;
}

describe('foldForSearch', () => {
  it('folds diacritics, đ, case and full-width characters', () => {
    expect(foldForSearch('Đăng Ký ＪＦ').text).toBe('dang ky jf');
  });

  it('collapses whitespace runs to one space', () => {
    expect(foldForSearch('a  \n\t b').text).toBe('a b');
  });

  // Snippets are cut from the ORIGINAL text, so every folded char must know where it came from.
  it('maps each folded character back to its original index', () => {
    const folded = foldForSearch('Xé  ab');
    expect(folded.text).toBe('xe ab');
    expect(folded.origIndex).toEqual([0, 1, 2, 4, 5]);
  });
});

describe('stripMarkdown', () => {
  it('removes emphasis, headings, bullets and link syntax but keeps bracketed codes', () => {
    expect(stripMarkdown('# Tiêu đề\n- **Tối đa** `3` vòng\n[xem](http://x) [Ad_JF_004]')).toBe('Tiêu đề\nTối đa 3 vòng\nxem [Ad_JF_004]');
  });
});

// The viewer renders logic with parseSpecMarkdown while search_spec matches stripMarkdown's
// output. If the two ever disagree on the words in a text, a reader sees words search cannot
// find (or the reverse). Compared after foldForSearch, so line breaks vs spaces do not matter.
describe('stripMarkdown agrees with parseSpecMarkdown on the words', () => {
  function plain(blocks: SpecMdBlock[]): string {
    const inline = (nodes: SpecMdInline[]): string =>
      nodes.map((n) => (n.t === 'text' || n.t === 'code' ? n.v : n.t === 'br' ? '\n' : n.t === 'ref' ? `@${n.label}` : inline(n.c))).join('');
    const list = (l: SpecMdList): string =>
      l.items.map((item) => inline(item.c) + (item.sub ? `\n${list(item.sub)}` : '')).join('\n');
    return blocks
      .map((b) => {
        if (b.t === 'table') return [b.head, ...b.rows].map((row) => row.map(inline).join(' | ')).join('\n');
        if (b.t === 'quote') return plain(b.c);
        if (b.t === 'code') return `${b.info}\n${b.v}`;
        return b.t === 'p' || b.t === 'h' ? inline(b.c) : list(b);
      })
      .join('\n');
  }

  it.each([
    '#### Validation\n- **Tối đa** 3 vòng\n  - xem [chi tiết](https://x.y/z) và `CS-01`\n1. Bước một\n\n・Legacy dòng\n[Ad_JF_004] giữ nguyên',
    '・Click để hiện pop-up giải thích điểm.\nRefer\n・Hiện 2 số cuối năm tốt nghiệp',
    '1. Nhập email\n2. Bấm **Gửi**\n   - lỗi thì hiện `toast`',
    'Chuyển sang [@Ad_CL_002 #5 Nút](spec:node/n1) và **[@B](spec:screen/s1)**',
    '> Quy ước *(bản đầu)*, ***a* b *c***\n> - ~~M_01~~<br/>`*x*`\n>\n> 3 màn\n\n> 100 件\n書籍名 *必須 / 分類 *必須',
    'Luồng:\n```mermaid\nflowchart LR\n  A[Nhập] --> B[Lưu]\n```\nxong',
  ])('%#', (src) => {
    expect(foldForSearch(plain(parseSpecMarkdown(src))).text).toBe(foldForSearch(stripMarkdown(src)).text);
  });
});

describe('searchSpecItems', () => {
  it('matches Vietnamese text without diacritics', () => {
    const result = ok(searchSpecItems([row({ logic: { vi: 'Tối đa 3 vòng phỏng vấn' } })], ['vong phong van'], OPTS));
    expect(result.hits.map((h) => h.row.nodeId)).toEqual(['n1']);
  });

  it('matches NFD-stored text', () => {
    const decomposed = 'phỏng vấn'.normalize('NFD');
    const result = ok(searchSpecItems([row({ logic: { vi: decomposed } })], ['phỏng vấn'], OPTS));
    expect(result.hits).toHaveLength(1);
  });

  // The whole-string quickFold fast path (matching) and the per-code-point foldForSearch (snippet
  // cutting) must still agree on NFD-stored text: the snippet is cut from the ORIGINAL (still
  // NFD-decomposed) text, so it must contain the same words the match was found on.
  it('keeps the snippet in agreement with the match on NFD-stored text', () => {
    const decomposed = 'phỏng vấn'.normalize('NFD');
    const [hit] = ok(searchSpecItems([row({ logic: { vi: `Có ${decomposed} nhé` } })], ['phỏng vấn'], OPTS)).hits;
    expect(hit.snippet).toContain(decomposed);
  });

  it('matches full-width text with a half-width term', () => {
    const result = ok(searchSpecItems([row({ itemName: { ja: 'ＪＦ一覧' } })], ['jf'], OPTS));
    expect(result.hits).toHaveLength(1);
  });

  it('searches every configured language, not just the requested one', () => {
    const result = ok(searchSpecItems([row({ logic: { vi: 'không liên quan', ja: 'ジョブフェアの面接は最大5回' } })], ['ジョブフェア'], OPTS));
    expect(result.hits[0].snippetLanguage).toBe('ja');
  });

  it('ranks an itemName match above a logic match', () => {
    const rows = [
      row({ nodeId: 'logic', badge: 1, logic: { vi: 'áp dụng cho job fair' } }),
      row({ nodeId: 'name', badge: 2, itemName: { vi: 'Job fair' } }),
    ];
    const result = ok(searchSpecItems(rows, ['job fair'], OPTS));
    expect(result.hits.map((h) => [h.row.nodeId, h.score])).toEqual([
      ['name', 3],
      ['logic', 2],
    ]);
  });

  it('scores a term once per field, so two distinct terms beat one repeated term', () => {
    const rows = [
      row({ nodeId: 'repeat', badge: 1, logic: { vi: 'JF JF JF JF JF' } }),
      row({ nodeId: 'both', badge: 2, logic: { vi: 'JF (Job Fair)' } }),
    ];
    const result = ok(searchSpecItems(rows, ['JF', 'Job Fair'], OPTS));
    expect(result.hits.map((h) => [h.row.nodeId, h.score])).toEqual([
      ['both', 4],
      ['repeat', 2],
    ]);
    expect(result.hits[0].matchedTerms).toEqual(['JF', 'Job Fair']);
  });

  it('never returns an item that only matched through its screen or section', () => {
    const result = ok(
      searchSpecItems([row({ screenName: 'Job Fair', sectionName: { vi: 'Job Fair' } })], ['job fair'], OPTS),
    );
    expect(result.hits).toEqual([]);
  });

  it('adds screen and section matches as context score', () => {
    const rows = [
      row({ nodeId: 'plain', badge: 1, logic: { vi: 'tối đa 3 vòng' } }),
      row({ nodeId: 'context', badge: 2, logic: { vi: 'tối đa 3 vòng' }, screenName: 'Tối đa', sectionName: { vi: 'tối đa' } }),
    ];
    const result = ok(searchSpecItems(rows, ['toi da'], OPTS));
    expect(result.hits.map((h) => [h.row.nodeId, h.score])).toEqual([
      ['context', 4],
      ['plain', 2],
    ]);
    expect(result.hits[0].matchedFields).toEqual(['logic', 'section', 'screenName']);
  });

  it('matches min/max/default/format constraints without a snippet language', () => {
    const result = ok(searchSpecItems([row({ constraints: ['10', '10 vòng'] })], ['10 vong'], OPTS));
    expect(result.hits[0].matchedFields).toEqual(['minMaxDefault']);
    expect(result.hits[0].snippet).toBe('10 · 10 vòng');
    expect(result.hits[0].snippetLanguage).toBeUndefined();
  });

  it('breaks ties by approved screen, then screen code, then badge', () => {
    const rows = [
      row({ nodeId: 'draft-a', screenCode: 'A', screenStatus: 'draft', badge: 1, logic: { vi: 'jf' } }),
      row({ nodeId: 'approved-b2', screenCode: 'B', screenStatus: 'approved', badge: 2, logic: { vi: 'jf' } }),
      row({ nodeId: 'approved-b1', screenCode: 'B', screenStatus: 'approved', badge: 1, logic: { vi: 'jf' } }),
      row({ nodeId: 'draft-c', screenCode: 'C', screenStatus: 'draft', badge: 1, logic: { vi: 'jf' } }),
    ];
    const result = ok(searchSpecItems(rows, ['jf'], OPTS));
    expect(result.hits.map((h) => h.row.nodeId)).toEqual(['approved-b1', 'approved-b2', 'draft-a', 'draft-c']);
  });

  it('cuts a snippet around the match with ellipses on both cut ends', () => {
    const logic = `${'a'.repeat(300)} tối đa 5 vòng ${'b'.repeat(300)}`;
    const [hit] = ok(searchSpecItems([row({ logic: { vi: logic } })], ['toi da 5'], OPTS)).hits;
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(hit.snippet.endsWith('…')).toBe(true);
    expect(hit.snippet).toContain('tối đa 5 vòng');
    expect(hit.snippet.length).toBeLessThanOrEqual(202);
    expect(hit.snippetLanguage).toBe('vi');
  });

  // `from`/`to` are UTF-16 indices; a naive cut can land inside an astral character's surrogate
  // pair. Built so a heavy run of emoji on both sides puts the natural window boundary mid-pair.
  it('never cuts a snippet inside a surrogate pair', () => {
    const logic = `${'😀'.repeat(300)}toi da${'😀'.repeat(300)}`;
    const [hit] = ok(searchSpecItems([row({ logic: { vi: logic } })], ['toi da'], OPTS)).hits;
    const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    expect(hit.snippet).not.toMatch(LONE_SURROGATE);
    expect(hit.snippet).toContain('toi da');
  });

  it('prefers the requested language for the snippet when several languages match', () => {
    const rows = [row({ logic: { vi: 'JF tiếng Việt', en: 'JF in English' } })];
    const [hit] = ok(searchSpecItems(rows, ['jf'], { ...OPTS, language: 'en' })).hits;
    expect(hit.snippet).toBe('JF in English');
    expect(hit.snippetLanguage).toBe('en');
  });

  it('strips markdown before matching and snippeting', () => {
    const [hit] = ok(searchSpecItems([row({ logic: { vi: '**Tối đa** 3 vòng' } })], ['toi da 3'], OPTS)).hits;
    expect(hit.snippet).toBe('Tối đa 3 vòng');
  });

  it('finds words inside every supported Markdown construct and snippets them without markup', () => {
    const logic = '#### Điều kiện\n- **Tối đa** 3 vòng\n  - xem [chi tiết](https://x.y/z)\n1. Dùng `JST`';
    for (const term of ['dieu kien', 'toi da 3 vong', 'xem chi tiet', 'dung jst']) {
      const [hit] = ok(searchSpecItems([row({ logic: { vi: logic } })], [term], OPTS)).hits;
      expect(hit, term).toBeDefined();
      expect(hit.snippet, term).not.toMatch(/[#*`[\]()]|(^|\s)- |\d\. /);
    }
  });

  it('applies the limit and reports truncation', () => {
    const rows = [1, 2, 3].map((badge) => row({ nodeId: `n${badge}`, badge, logic: { vi: 'jf' } }));
    const result = ok(searchSpecItems(rows, ['jf'], { ...OPTS, limit: 2 }));
    expect(result.hits.map((h) => h.row.nodeId)).toEqual(['n1', 'n2']);
    expect(result.truncated).toBe(true);
  });

  it('treats terms that fold to the same text as one term', () => {
    const [hit] = ok(searchSpecItems([row({ logic: { vi: 'JF' } })], ['JF', 'ｊｆ'], OPTS)).hits;
    expect(hit.score).toBe(2);
    expect(hit.matchedTerms).toEqual(['JF']);
  });

  it('drops terms shorter than two characters after folding, and refuses when none are left', () => {
    const result = searchSpecItems([row({ logic: { vi: 'a' } })], [' a', '・'], OPTS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('2 characters');
  });
});

describe('stripMarkdown — refs', () => {
  it('reduces a ref to its @label, so snippets never show spec: hrefs', () => {
    expect(stripMarkdown('Chuyển sang [@Ad_CL_002 #5 Nút](spec:node/n1)')).toBe('Chuyển sang @Ad_CL_002 #5 Nút');
  });
});

describe('searchSpecItems by rule code', () => {
  const rules = [
    row({ nodeId: 'r6', ruleNumber: 6, specScope: 'screen', itemName: { vi: 'Hạn thêm' } }),
    row({ nodeId: 'r60', ruleNumber: 60, specScope: 'screen', itemName: { vi: 'Khác' } }),
    row({ nodeId: 'moved', ruleNumber: 6, specScope: 'node', itemName: { vi: 'Đã chuyển' } }),
  ];
  it('BR-6 returns exactly the BR-6 rule', () => {
    const hits = ok(searchSpecItems(rules, ['BR-6'], OPTS)).hits;
    expect(hits.map((h) => h.row.nodeId)).toEqual(['r6']);
    expect(hits[0].matchedTerms).toEqual(['BR-6']);
    expect(hits[0].matchedFields).toContain('ruleCode');
    expect(hits[0].snippet).toBe('Hạn thêm');
    expect(hits[0].snippetLanguage).toBe('vi');
  });
  it('a plain text query behaves as before', () => {
    expect(ok(searchSpecItems(rules, ['hạn thêm'], OPTS)).hits.map((h) => h.row.nodeId)).toEqual(['r6']);
  });
});

describe('searchSpecItems with original IDs', () => {
  const rows = [
    row({ nodeId: 'k', specScope: 'screen', ruleNumber: 5, externalKey: 'BR-3', itemName: { vi: 'Alpha' } }),
    row({ nodeId: 'u', specScope: 'screen', ruleNumber: 6, itemName: { vi: 'Beta' } }),
  ];
  const ids = (q: string) => ok(searchSpecItems(rows, [q], OPTS)).hits.map((h) => h.row.nodeId);
  it('finds a keyed rule by its original ID, any case', () => {
    expect(ids('BR-3')).toEqual(['k']);
    expect(ids('br-3')).toEqual(['k']);
  });
  it('does not return a keyed rule for its generated number', () => {
    expect(ids('BR-5')).toEqual([]);
  });
  it('still finds unkeyed rules by number', () => {
    expect(ids('BR-6')).toEqual(['u']);
  });
});

describe('stripMarkdown table', () => {
  it('gives the cell texts without table syntax', () => {
    const out = stripMarkdown('Roles\n\n| Role | Can |\n|---|---|\n| **Admin** | all |');
    expect(out).toBe('Roles\n\nRole · Can\nAdmin · all');
    expect(out).not.toMatch(/\||---/);
  });

  it('keeps literal pipes, skips empty cells and leaves cell text that looks like a list', () => {
    expect(stripMarkdown('# T\n| 1. a | `x|y` |\n| :-- | --: |\n| a \\| b |  |\n- sau')).toBe('T\n1. a · x|y\na | b\nsau');
  });

  it('leaves a pipe line with no separator row alone', () => {
    expect(stripMarkdown('| a | b |\nplain')).toBe('| a | b |\nplain');
  });
});
