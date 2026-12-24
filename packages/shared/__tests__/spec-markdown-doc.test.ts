import { describe, expect, it } from 'vitest';
import { specDocToMarkdown, specMarkdownToDoc, type SpecDoc, type SpecDocNode } from '../spec-markdown-doc';

const canon = (s: string) => specDocToMarkdown(specMarkdownToDoc(s));

describe('specMarkdownToDoc', () => {
  it('maps an empty string to one empty paragraph (Tiptap needs a block)', () => {
    expect(specMarkdownToDoc('')).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  });

  it('maps line breaks to hardBreak and bold to a mark', () => {
    expect(specMarkdownToDoc('Tối đa **3**\nvòng')).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Tối đa ' },
            { type: 'text', text: '3', marks: [{ type: 'bold' }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'vòng' },
          ],
        },
      ],
    });
  });

  it('maps headings to their level, code and links to marks', () => {
    expect(specMarkdownToDoc('# A\n[**x**](https://a.b) `c`')).toEqual({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'A' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'https://a.b' } }, { type: 'bold' }] },
            { type: 'text', text: ' ' },
            { type: 'text', text: 'c', marks: [{ type: 'code' }] },
          ],
        },
      ],
    });
  });

  it('maps lists with start and one nested level', () => {
    expect(specMarkdownToDoc('3. a\n  - b')).toEqual({
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          attrs: { start: 3 },
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
                {
                  type: 'bulletList',
                  content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }] }],
                },
              ],
            },
          ],
        },
      ],
    });
  });
});

describe('specDocToMarkdown', () => {
  it('serializes Tiptap JSON with extra attrs (link target/rel, list type, any heading level)', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Điều kiện' }] },
        {
          type: 'orderedList',
          attrs: { start: 2, type: null },
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'xem ' },
                    { type: 'text', text: 'đây', marks: [{ type: 'link', attrs: { href: 'https://x.y', target: '_blank', rel: 'noopener noreferrer', class: null } }] },
                  ],
                },
              ],
            },
          ],
        },
        { type: 'paragraph' },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('# Điều kiện\n\n2. xem [đây](https://x.y)');
  });

  it('closes bold before a hard break so each line parses on its own', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a', marks: [{ type: 'bold' }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'b', marks: [{ type: 'bold' }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('**a**\n**b**');
  });

  it('continues a hard break inside a list item on an indented line', () => {
    const doc = specMarkdownToDoc('- a\n  - b');
    const item = doc.content![0].content![0].content![1].content![0].content![0];
    item.content!.push({ type: 'hardBreak' }, { type: 'text', text: 'tiếp' });
    expect(specDocToMarkdown(doc)).toBe('- a\n  - b\n    tiếp');
  });

  it('indents deeper nesting two spaces per level (the parser then clamps it)', () => {
    const leaf = (text: string, sub?: object) => ({
      type: 'listItem',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }, ...(sub ? [sub] : [])],
    });
    const doc = {
      type: 'doc',
      content: [{ type: 'bulletList', content: [leaf('a', { type: 'bulletList', content: [leaf('b', { type: 'bulletList', content: [leaf('c')] })] })] }],
    } as SpecDoc;
    expect(specDocToMarkdown(doc)).toBe('- a\n  - b\n    - c');
    expect(canon('- a\n  - b\n    - c')).toBe('- a\n  - b\n  - c');
  });

  describe('empty list items (Enter at the end of a list leaves one behind)', () => {
    const item = (text?: string, sub?: object) => ({
      type: 'listItem',
      content: [text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' }, ...(sub ? [sub] : [])],
    });

    it('drops a trailing empty bullet item', () => {
      const doc = { type: 'doc', content: [{ type: 'bulletList', content: [item('a'), item()] }] } as SpecDoc;
      expect(specDocToMarkdown(doc)).toBe('- a');
    });

    it('drops a trailing empty ordered item and a whitespace-only one', () => {
      const ws = { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '  ' }] }] };
      const doc = {
        type: 'doc',
        content: [{ type: 'orderedList', attrs: { start: 1 }, content: [item('a'), item('b'), ws, item()] }],
      } as SpecDoc;
      expect(specDocToMarkdown(doc)).toBe('1. a\n2. b');
    });

    it('renumbers ordered items after dropping an empty one in the middle', () => {
      const doc = {
        type: 'doc',
        content: [{ type: 'orderedList', attrs: { start: 3 }, content: [item('a'), item(), item('b')] }],
      } as SpecDoc;
      expect(specDocToMarkdown(doc)).toBe('3. a\n4. b');
    });

    it('drops an empty nested item under a parent, and the nested list with it', () => {
      const doc = {
        type: 'doc',
        content: [{ type: 'bulletList', content: [item('a', { type: 'bulletList', content: [item()] }), item('b')] }],
      } as SpecDoc;
      expect(specDocToMarkdown(doc)).toBe('- a\n- b');
    });

    it('keeps an item with no text of its own when it has a non-empty sub-list', () => {
      const doc = {
        type: 'doc',
        content: [{ type: 'bulletList', content: [item(undefined, { type: 'bulletList', content: [item('b')] })] }],
      } as SpecDoc;
      expect(specDocToMarkdown(doc)).toBe('- \n  - b');
    });

    it('drops a list whose items are all empty', () => {
      const doc = {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'x' }] },
          { type: 'bulletList', content: [item(), item(undefined, { type: 'orderedList', attrs: { start: 1 }, content: [item()] })] },
          { type: 'paragraph', content: [{ type: 'text', text: 'y' }] },
        ],
      } as SpecDoc;
      expect(specDocToMarkdown(doc)).toBe('x\n\ny');
      expect(specDocToMarkdown({ type: 'doc', content: [{ type: 'orderedList', content: [item()] }] } as SpecDoc)).toBe('');
    });

    it('never leaves a trailing marker that reparses as a stray paragraph', () => {
      const doc = { type: 'doc', content: [{ type: 'bulletList', content: [item('a'), item()] }] } as SpecDoc;
      expect(canon(specDocToMarkdown(doc).trim())).toBe('- a');
    });
  });

  it('returns an empty string for an empty document', () => {
    expect(specDocToMarkdown({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe('');
    expect(specDocToMarkdown({ type: 'doc' })).toBe('');
  });

  it('encodes link href with spaces', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'file', marks: [{ type: 'link', attrs: { href: 'https://a.b/my file.png' } }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('[file](https://a.b/my%20file.png)');
  });

  it('encodes link href with parens', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'wiki', marks: [{ type: 'link', attrs: { href: 'https://en.wikipedia.org/wiki/Foo_(bar)' } }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('[wiki](https://en.wikipedia.org/wiki/Foo_%28bar%29)');
  });

  it('canonicalizes encoded href and re-parses as link', () => {
    const markdown = '[file](https://a.b/my%20file.png)';
    const doc = specMarkdownToDoc(markdown);
    const roundTrip = specDocToMarkdown(doc);
    expect(roundTrip).toBe(markdown);
    // Re-parse and verify it's still a link
    const reparsed = specMarkdownToDoc(roundTrip);
    const linkNode = reparsed.content![0].content![0];
    expect(linkNode.marks?.some((m) => m.type === 'link')).toBe(true);
  });

  it('escapes backticks in code-marked text by wrapping segments separately: a`b → `a```b`', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a`b', marks: [{ type: 'code' }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('`a```b`');
  });

  it('escapes backticks in code-marked text: `x → ``x`', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '`x', marks: [{ type: 'code' }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('``x`');
  });

  it('escapes backticks in code-marked text: a``b → `a````b`', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a``b', marks: [{ type: 'code' }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('`a````b`');
  });

  it('escapes backticks in code-marked text: a` → `a``', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a`', marks: [{ type: 'code' }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('`a``');
  });

  it('emits backticks for code-marked text without backtick', () => {
    const doc: SpecDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'abc', marks: [{ type: 'code' }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('`abc`');
  });

  it('code text with backtick reparses without bold mark', () => {
    const markdown = specDocToMarkdown({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a`b**c**d', marks: [{ type: 'code' }] },
          ],
        },
      ],
    } as SpecDoc);
    expect(markdown).toBe('`a```b**c**d`');

    // Reparse and verify no bold mark exists
    const reparsed = specMarkdownToDoc(markdown);
    const paraContent = reparsed.content![0].content;
    expect(paraContent).toBeDefined();
    // Should be code segments and literal backticks, no bold
    const hasBoldMark = paraContent!.some((node) =>
      node.marks?.some((m) => m.type === 'bold')
    );
    expect(hasBoldMark).toBe(false);
  });

  it('code text with backtick reparses without link mark', () => {
    const markdown = specDocToMarkdown({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'x`[y](https://a.b)', marks: [{ type: 'code' }] },
          ],
        },
      ],
    } as SpecDoc);
    expect(markdown).toBe('`x```[y](https://a.b)`');

    // Reparse and verify no link mark exists
    const reparsed = specMarkdownToDoc(markdown);
    const paraContent = reparsed.content![0].content;
    expect(paraContent).toBeDefined();
    // Should be code segments and literal backticks, no link
    const hasLinkMark = paraContent!.some((node) =>
      node.marks?.some((m) => m.type === 'link')
    );
    expect(hasLinkMark).toBe(false);
  });

  it('canonical round-trip of code with backtick is idempotent', () => {
    const canon = (s: string) => specDocToMarkdown(specMarkdownToDoc(s));
    const cases = [
      '`a```b`',
      '``x`',
      '`a````b`',
      '`a``',
    ];
    for (const src of cases) {
      expect(canon(canon(src))).toBe(canon(src));
    }
  });
});

describe('canonical round-trip', () => {
  // Legacy data is text-only; an edit elsewhere in the field must not rewrite a single character.
  it.each([
    '・Click để hiện pop-up giải thích điểm. \nRefer\n・Nếu ko có data thì hiện "--"',
    '* bắt buộc\n  thụt  lề',
    '[Ad_JF_004] #tag',
    '#### Điều kiện\n\n- **Tối đa** 3 vòng\n  - xem [chi tiết](https://x.y/z)\n  - dùng `JST`\n- b\n  tiếp dòng\n\n3. a\n4. b',
    '[**CS-01**](https://x.y) và mailto [hỏi](mailto:a@b.c)',
    'Đoạn một\n\nĐoạn hai',
  ])('keeps canonical text unchanged: %#', (src) => {
    expect(canon(src)).toBe(src);
  });

  it.each([
    ['a\n\n\nb', 'a\n\nb'],
    ['\n\na\n\n', 'a'],
    ['a\r\nb', 'a\nb'],
    ['3. a\n5. b', '3. a\n4. b'],
    ['# A\n### B', '# A\n\n### B'],
    ['- a\nsau đó', '- a\n\nsau đó'],
    ['**[x](https://a.b)**', '[**x**](https://a.b)'],
    ['[bấm](javascript:alert)', 'bấm'],
    ['- a\n\n- b', '- a\n\n- b'],
  ])('canonicalizes %j to %j', (src, expected) => {
    expect(canon(src)).toBe(expected);
  });

  it('is idempotent', () => {
    for (const src of ['a\n\n\nb', '3. a\n5. b', '# A\n### B', '- a\n  - b\n    - c', '**[x](https://a.b)**']) {
      expect(canon(canon(src))).toBe(canon(src));
    }
  });
});

describe('specRef nodes', () => {
  const md = 'Bấm Gửi thì chuyển sang [@Ad_CL_002 #5 Nút](spec:node/n1) ngay.';

  it('loads a ref as an atom node', () => {
    expect(specMarkdownToDoc(md).content?.[0]).toEqual({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Bấm Gửi thì chuyển sang ' },
        { type: 'specRef', attrs: { kind: 'node', id: 'n1', label: 'Ad_CL_002 #5 Nút' } },
        { type: 'text', text: ' ngay.' },
      ],
    });
  });

  it('round-trips byte-for-byte without a relabel hook', () => {
    // Review Focus 3: nothing but the author's own edit may change the stored label.
    expect(specDocToMarkdown(specMarkdownToDoc(md))).toBe(md);
  });

  it('writes the live label when the editor supplies one', () => {
    const out = specDocToMarkdown(specMarkdownToDoc(md), { refLabel: () => 'Ad_CL_002 · #6 Nút mới' });
    expect(out).toBe('Bấm Gửi thì chuyển sang [@Ad_CL_002 · #6 Nút mới](spec:node/n1) ngay.');
  });

  it('keeps bold around a ref and never nests a ref inside a link', () => {
    const bold = '**xem [@A](spec:screen/s1)**';
    expect(specDocToMarkdown(specMarkdownToDoc(bold))).toBe(bold);

    const doc = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'https://a.test' } }] },
            { type: 'specRef', attrs: { kind: 'node', id: 'n1', label: 'A' }, marks: [{ type: 'link', attrs: { href: 'https://a.test' } }] },
          ],
        },
      ],
    };
    expect(specDocToMarkdown(doc)).toBe('[x](https://a.test)[@A](spec:node/n1)');
  });

  // Review Focus 1: a relabel with hostile characters still parses back to the same ref.
  it('sanitises a hostile live label so the result re-parses to the same ref', () => {
    const out = specDocToMarkdown(specMarkdownToDoc(md), { refLabel: () => 'Nút [a] **b** `c`' });
    expect(specMarkdownToDoc(out).content?.[0].content?.[1]).toEqual({
      type: 'specRef',
      attrs: { kind: 'node', id: 'n1', label: 'Nút (a) b c' },
    });
  });

  it('serialises a malformed specRef as its label text instead of an invalid token', () => {
    const doc = { type: 'doc' as const, content: [{ type: 'paragraph', content: [{ type: 'specRef', attrs: { kind: 'bogus', id: 'n1', label: 'A' } }] }] };
    expect(specDocToMarkdown(doc)).toBe('@A');
  });

  it('normalizes an odd stored label on re-serialization so the token always re-parses', () => {
    // Serialization only runs for a language the author edited; there, a label is made safe
    // rather than kept byte-for-byte (a stored `**` would reopen bold across the token).
    expect(specDocToMarkdown(specMarkdownToDoc('[@**b**  c](spec:node/x)'))).toBe('[@b c](spec:node/x)');
    expect(specDocToMarkdown(specMarkdownToDoc('[@](spec:node/x)'))).toBe('[@?](spec:node/x)');
  });
});

describe('tables', () => {
  const para = (...content: SpecDocNode[]): SpecDocNode => (content.length ? { type: 'paragraph', content } : { type: 'paragraph' });
  const t = (value: string, mark?: string): SpecDocNode => ({ type: 'text', text: value, ...(mark ? { marks: [{ type: mark }] } : {}) });
  const row = (type: 'tableHeader' | 'tableCell', ...cells: SpecDocNode[][]): SpecDocNode => ({
    type: 'tableRow',
    content: cells.map((content) => ({ type, content })),
  });
  const doc = (...content: SpecDocNode[]): SpecDoc => ({ type: 'doc', content });

  it('loads a table as table nodes, header cells in the first row, ragged rows made rectangular', () => {
    expect(specMarkdownToDoc('| a | b |\n|---|---|\n| 1 |\n| 2 | 3 | 4 |')).toEqual(
      doc({
        type: 'table',
        content: [
          row('tableHeader', [para(t('a'))], [para(t('b'))]),
          row('tableCell', [para(t('1'))], [para()]),
          row('tableCell', [para(t('2'))], [para(t('3'))]),
        ],
      }),
    );
  });

  it('table round trip', () => {
    const src = '| **A** | `b` |\n| :-- | --- |\n| [L](https://x.y) | a \\| b |\n| only |';
    const out = '| **A** | `b` |\n| --- | --- |\n| [L](https://x.y) | a \\| b |\n| only |  |';
    expect(canon(src)).toBe(out);
    expect(canon(out)).toBe(out);
  });

  it('keeps block order around a table', () => {
    const md = '| a |\n| --- |\n| 1 |\n\nsau\n\n- x\n- y';
    expect(canon(md)).toBe(md);
  });

  it('keeps refs and pipes in a code span, a ref label and a link inside cells', () => {
    const md = '| a | b |\n| --- | --- |\n| [@B1](spec:node/n1) | `x|y` `x \\| y` |\n| [@A / B](spec:screen/s1) | [l\\|m](https://a.b/?q=1\\|2) |';
    expect(canon(md)).toBe(md);
  });

  it('writes a cell with two paragraphs and a hard break as one line, pipes escaped', () => {
    const table = {
      type: 'table',
      content: [
        row('tableHeader', [para(t('h'))]),
        row('tableCell', [para(t('a|b'), { type: 'hardBreak' }, t('c', 'bold')), para(), para(t('d'))]),
      ],
    };
    expect(specDocToMarkdown(doc(table))).toBe('| h |\n| --- |\n| a\\|b<br>**c**<br>d |');
  });

  it('writes the first row as the header and pads every row to the widest, dropping no cell', () => {
    const table = {
      type: 'table',
      content: [
        row('tableCell', [para(t('a'))], [para()]),
        row('tableCell', [para(t('1'))]),
        row('tableCell', [para(t('2'))], [para(t('3'))], [para(t('4'))]),
      ],
    };
    expect(specDocToMarkdown(doc(table))).toBe('| a |  |  |\n| --- | --- | --- |\n| 1 |  |  |\n| 2 | 3 | 4 |');
  });

  const span = (type: 'tableHeader' | 'tableCell', value: string, attrs: { colspan?: number; rowspan?: number } = {}): SpecDocNode => ({
    type,
    attrs: { colspan: 1, rowspan: 1, ...attrs },
    content: [para(t(value))],
  });
  const spanned = (...rows: SpecDocNode[][]) => specDocToMarkdown(doc({ type: 'table', content: rows.map((content) => ({ type: 'tableRow', content })) }));

  it('expands a merged header cell into empty cells', () => {
    expect(
      spanned([span('tableHeader', 'Merged', { colspan: 2 })], [span('tableCell', '1'), span('tableCell', 'LOST')]),
    ).toBe('| Merged |  |\n| --- | --- |\n| 1 | LOST |');
  });

  it('expands a merged body cell, keeping the cells after it in their columns', () => {
    expect(
      spanned(
        [span('tableHeader', 'a'), span('tableHeader', 'b'), span('tableHeader', 'c')],
        [span('tableCell', 'wide', { colspan: 2 }), span('tableCell', 'z')],
      ),
    ).toBe('| a | b | c |\n| --- | --- | --- |\n| wide |  | z |');
  });

  it('leaves an empty cell under a row-merged cell, also when it is merged both ways', () => {
    expect(
      spanned(
        [span('tableHeader', 'a'), span('tableHeader', 'b'), span('tableHeader', 'c')],
        [span('tableCell', '1'), span('tableCell', 'tall', { rowspan: 3 }), span('tableCell', '3')],
        [span('tableCell', '4'), span('tableCell', '6')],
        [span('tableCell', '7'), span('tableCell', '9')],
        [span('tableCell', 'block', { colspan: 2, rowspan: 2 }), span('tableCell', 'x')],
        [span('tableCell', 'y')],
      ),
    ).toBe('| a | b | c |\n| --- | --- | --- |\n| 1 | tall | 3 |\n| 4 |  | 6 |\n| 7 |  | 9 |\n| block |  | x |\n|  |  | y |');
  });

  it('round trips a table with a header row only', () => {
    expect(canon('| a |\n| --- |')).toBe('| a |\n| --- |');
  });

  it('never loses the words of a list in a cell or a table in a list item', () => {
    const list = (value: string): SpecDocNode => ({ type: 'bulletList', content: [{ type: 'listItem', content: [para(t(value))] }] });
    const table = { type: 'table', content: [row('tableHeader', [para(t('h'))]), row('tableCell', [list('in cell')])] };
    expect(specDocToMarkdown(doc(table))).toBe('| h |\n| --- |\n| in cell |');
    const nested = { type: 'bulletList', content: [{ type: 'listItem', content: [para(), table] }] };
    expect(specDocToMarkdown(doc(nested))).toContain('h in cell');
  });

  it('not a table: a pipe line with no separator row stays text', () => {
    expect(canon('| a | b |\nplain')).toBe('| a | b |\nplain');
    expect(canon('`a | b`\n|---|')).toBe('`a | b`\n|---|');
  });
});

describe('heading levels', () => {
  const heading = (level: number, text: string) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });

  it('keeps each heading level through the document and back', () => {
    const src = '# A\n\n## B\n\n#### C';
    const doc = specMarkdownToDoc(src);
    expect(doc.content).toEqual([heading(1, 'A'), heading(2, 'B'), heading(4, 'C')]);
    expect(specDocToMarkdown(doc)).toBe(src);
  });

  it('writes level 4 for a heading that carries no level', () => {
    expect(specDocToMarkdown({ type: 'doc', content: [{ type: 'heading', content: [{ type: 'text', text: 'T' }] }] })).toBe('#### T');
  });
});
