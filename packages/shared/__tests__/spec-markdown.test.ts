import { describe, expect, it } from 'vitest';
import { parseSpecInline, parseSpecMarkdown } from '../spec-markdown';

const text = (v: string) => ({ t: 'text' as const, v });
const br = { t: 'br' as const };

describe('parseSpecMarkdown — legacy plain text renders as before', () => {
  // Real shape of today's data (local DB sample): `・` bullets, one per line, no Markdown.
  it('keeps every line break of ・-bulleted text inside one paragraph', () => {
    expect(parseSpecMarkdown('・Click để hiện pop-up\n・Nếu ko có data thì hiện "--"')).toEqual([
      { t: 'p', c: [text('・Click để hiện pop-up'), br, text('・Nếu ko có data thì hiện "--"')] },
    ]);
  });

  it('splits paragraphs on blank lines', () => {
    expect(parseSpecMarkdown('a\n\n\nb')).toEqual([
      { t: 'p', c: [text('a')] },
      { t: 'p', c: [text('b')] },
    ]);
  });

  it('treats CRLF and CR like LF', () => {
    expect(parseSpecMarkdown('a\r\nb\rc')).toEqual([{ t: 'p', c: [text('a'), br, text('b'), br, text('c')] }]);
  });

  it('leaves `* ` and `+ ` lines literal (legacy uses `* ` as a required marker)', () => {
    expect(parseSpecMarkdown('* bắt buộc\n+ tuỳ chọn')).toEqual([
      { t: 'p', c: [text('* bắt buộc'), br, text('+ tuỳ chọn')] },
    ]);
  });

  it('keeps leading spaces and inner space runs in the text', () => {
    expect(parseSpecMarkdown('  thụt  lề')).toEqual([{ t: 'p', c: [text('  thụt  lề')] }]);
  });

  it('keeps bracketed screen codes and `#` without a space as text', () => {
    expect(parseSpecMarkdown('[Ad_JF_004] #tag')).toEqual([{ t: 'p', c: [text('[Ad_JF_004] #tag')] }]);
  });

  it('returns no blocks for empty or whitespace-only input', () => {
    expect(parseSpecMarkdown('')).toEqual([]);
    expect(parseSpecMarkdown(' \n\t\n')).toEqual([]);
  });
});

describe('parseSpecMarkdown — blocks', () => {
  it('parses headings of every level, keeping the level', () => {
    expect(parseSpecMarkdown('#### Validation\nNội dung')).toEqual([
      { t: 'h', level: 4, c: [text('Validation')] },
      { t: 'p', c: [text('Nội dung')] },
    ]);
    expect(parseSpecMarkdown('# A')).toEqual([{ t: 'h', level: 1, c: [text('A')] }]);
  });

  it('parses a bullet list', () => {
    expect(parseSpecMarkdown('- a\n- b')).toEqual([{ t: 'ul', start: 1, items: [{ c: [text('a')] }, { c: [text('b')] }] }]);
  });

  it('keeps the first number of an ordered list', () => {
    expect(parseSpecMarkdown('3. a\n4. b')).toEqual([{ t: 'ol', start: 3, items: [{ c: [text('a')] }, { c: [text('b')] }] }]);
  });

  it('nests indented items one level under the previous item', () => {
    expect(parseSpecMarkdown('- a\n  - a1\n  - a2\n- b')).toEqual([
      {
        t: 'ul',
        start: 1,
        items: [
          { c: [text('a')], sub: { t: 'ul', start: 1, items: [{ c: [text('a1')] }, { c: [text('a2')] }] } },
          { c: [text('b')] },
        ],
      },
    ]);
  });

  it('clamps deeper indents to one level and counts a tab as two columns', () => {
    expect(parseSpecMarkdown('- a\n\t- a1\n    - a2')).toEqual([
      { t: 'ul', start: 1, items: [{ c: [text('a')], sub: { t: 'ul', start: 1, items: [{ c: [text('a1')] }, { c: [text('a2')] }] } }] },
    ]);
  });

  it('starts a new list when the marker kind changes', () => {
    expect(parseSpecMarkdown('- a\n1. b')).toEqual([
      { t: 'ul', start: 1, items: [{ c: [text('a')] }] },
      { t: 'ol', start: 1, items: [{ c: [text('b')] }] },
    ]);
  });

  it('appends an indented non-list line to the last item', () => {
    expect(parseSpecMarkdown('- a\n  tiếp')).toEqual([{ t: 'ul', start: 1, items: [{ c: [text('a'), br, text('tiếp')] }] }]);
  });

  it('ends a list on an unindented plain line', () => {
    expect(parseSpecMarkdown('- a\nsau đó')).toEqual([
      { t: 'ul', start: 1, items: [{ c: [text('a')] }] },
      { t: 'p', c: [text('sau đó')] },
    ]);
  });
});

describe('parseSpecInline', () => {
  it('parses strong', () => {
    expect(parseSpecInline('Tối đa **3** vòng')).toEqual([text('Tối đa '), { t: 'strong', c: [text('3')] }, text(' vòng')]);
  });

  it('leaves an unterminated ** literal', () => {
    expect(parseSpecInline('a ** b')).toEqual([text('a ** b')]);
  });

  it('parses inline code and does not parse inside it', () => {
    expect(parseSpecInline('dùng `**JST**`')).toEqual([text('dùng '), { t: 'code', v: '**JST**' }]);
  });

  it('leaves a lone or empty backtick pair literal', () => {
    expect(parseSpecInline('lone ` tick')).toEqual([text('lone ` tick')]);
    expect(parseSpecInline('a `` b')).toEqual([text('a `` b')]);
  });

  it('parses a safe link', () => {
    expect(parseSpecInline('[xem](https://a.b/c)')).toEqual([{ t: 'link', href: 'https://a.b/c', c: [text('xem')] }]);
    expect(parseSpecInline('[mail](mailto:a@b.c)')).toEqual([{ t: 'link', href: 'mailto:a@b.c', c: [text('mail')] }]);
  });

  it('turns an unsafe link into its label text', () => {
    expect(parseSpecInline('[bấm](javascript:alert)')).toEqual([text('bấm')]);
    expect(parseSpecInline('[x](data:text/html,hi)')).toEqual([text('x')]);
  });

  it('parses strong inside a link label', () => {
    expect(parseSpecInline('[**CS-01**](https://x.y)')).toEqual([
      { t: 'link', href: 'https://x.y', c: [{ t: 'strong', c: [text('CS-01')] }] },
    ]);
  });
});

describe('parseSpecInline — refs', () => {
  it('parses a ref token into its own inline node, dropping the leading @', () => {
    expect(parseSpecInline('Chuyển sang [@Ad_CL_002 #5 Nút](spec:node/n1).')).toEqual([
      text('Chuyển sang '),
      { t: 'ref', kind: 'node', id: 'n1', label: 'Ad_CL_002 #5 Nút' },
      text('.'),
    ]);
  });

  it('parses a ref inside bold and inside a list item', () => {
    expect(parseSpecMarkdown('- **xem [@A](spec:screen/s1)**')).toEqual([
      { t: 'ul', start: 1, items: [{ c: [{ t: 'strong', c: [text('xem '), { t: 'ref', kind: 'screen', id: 's1', label: 'A' }] }] }] },
    ]);
  });

  it('keeps an unknown spec: kind as its label text, like any unsafe href', () => {
    expect(parseSpecInline('[@A](spec:project/p1)')).toEqual([text('@A')]);
  });

  it('does not read a ref inside a code span', () => {
    expect(parseSpecInline('`[@A](spec:node/n1)`')).toEqual([{ t: 'code', v: '[@A](spec:node/n1)' }]);
  });
});
