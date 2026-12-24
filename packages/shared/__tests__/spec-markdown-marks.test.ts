import { describe, expect, it } from 'vitest';
import { stripMarkdown } from '../search-spec';
import { extractSpecRefs } from '../spec-graph';
import { isMermaidInfo, parseSpecInline, parseSpecMarkdown } from '../spec-markdown';
import { specDocToMarkdown, specMarkdownToDoc, type SpecDoc, type SpecDocNode } from '../spec-markdown-doc';

// Blockquote, italic, strikethrough and <br>: the four marks imported spec files use beyond the
// first subset (docs/design/2026-12-22-spec-rewrite-design.md, P12).

const text = (v: string) => ({ t: 'text' as const, v });
const em = (...c: unknown[]) => ({ t: 'em', c });
const del = (...c: unknown[]) => ({ t: 'del', c });
const strong = (...c: unknown[]) => ({ t: 'strong', c });
const code = (v: string) => ({ t: 'code', v });
const br = { t: 'br' as const };
const canon = (s: string) => specDocToMarkdown(specMarkdownToDoc(s));

describe('italic', () => {
  it.each([
    ['Lưu nháp *(bản đầu)*', [text('Lưu nháp '), em(text('(bản đầu)'))]],
    ['*(Q1, `a/b.md BR-2`)*.', [em(text('(Q1, '), code('a/b.md BR-2'), text(')')), text('.')]],
    ['*a* và *b*', [em(text('a')), text(' và '), em(text('b'))]],
    ['*a `x*` b*', [em(text('a '), code('x*'), text(' b'))]],
    ['*xem [@Tên* A](spec:screen/s1)*', [em(text('xem '), { t: 'ref', kind: 'screen', id: 's1', label: 'Tên* A' })]],
    ['*(PM Abc* JP, Q1)* Sun*', [em(text('(PM Abc* JP, Q1)')), text(' Sun*')]],
    ['（*強調*）', [text('（'), em(text('強調')), text('）')]],
    ['***x***', [em(strong(text('x')))]],
    ['***a* b**', [strong(em(text('a')), text(' b'))]],
    ['**a *b***', [strong(text('a '), em(text('b')))]],
    ['***a** b*', [em(strong(text('a')), text(' b'))]],
    ['*a **b***', [em(text('a '), strong(text('b')))]],
    ['***a* b *c***', [strong(em(text('a')), text(' b '), em(text('c')))]],
  ])('reads %s', (src, want) => {
    expect(parseSpecInline(src)).toEqual(want);
  });

  it.each([
    '* bắt buộc',
    '書籍名 *必須 / 分類 *必須',
    '名前*と分類*は必須',
    '書籍名*、分類*',
    '「名前」*、「分類」*',
    'PM Abc* JP và Sun* VN',
    '(*) bắt buộc, (*) tuỳ chọn',
    '(*1) xem dưới, (*2) xem trên',
    '2 * 3 * 4',
    '2*3*4',
    '^ $ * . [ ] ( ) # % & * +',
    '*.md và *.ts',
    '*chưa đóng',
  ])('leaves %s as written', (src) => {
    expect(parseSpecInline(src)).toEqual([text(src)]);
    expect(stripMarkdown(`x ${src}`)).toBe(`x ${src}`);
  });

  it('does not run over a line break', () => {
    expect(parseSpecMarkdown('*a\nb*')).toEqual([{ t: 'p', c: [text('*a'), br, text('b*')] }]);
  });

  it('is not read inside a code span', () => {
    expect(parseSpecInline('`*(Qn)*`')).toEqual([code('*(Qn)*')]);
  });
});

describe('strikethrough', () => {
  it.each([
    ['~~M_01~~', [del(text('M_01'))]],
    ['~~`不要な列`~~ bỏ', [del(code('不要な列')), text(' bỏ')]],
    ['旧~~仕様~~です', [text('旧'), del(text('仕様')), text('です')]],
    ['~~**a** b~~', [del(strong(text('a')), text(' b'))]],
  ])('reads %s', (src, want) => {
    expect(parseSpecInline(src)).toEqual(want);
  });

  it.each(['10 ~~ 20 ~~ 30', '9:00~18:00', '~~chưa đóng', '~~~'])('leaves %s as written', (src) => {
    expect(parseSpecInline(src)).toEqual([text(src)]);
  });
});

describe('<br>', () => {
  it('is a line break in a cell, in any spelling', () => {
    expect(parseSpecMarkdown('| a |\n| --- |\n| **x**<br>y<br/>z<BR />t |', { tables: true })).toEqual([
      { t: 'table', head: [[text('a')]], rows: [[[strong(text('x')), br, text('y'), br, text('z'), br, text('t')]]] },
    ]);
  });

  it('is a line break outside a table and saved as a new line there', () => {
    expect(parseSpecInline('a<br>b')).toEqual([text('a'), br, text('b')]);
    expect(canon('a<br>b')).toBe('a\nb');
    expect(canon('- a<br>b')).toBe('- a\n  b');
  });

  it('stays text in a code span; other tags stay text', () => {
    expect(parseSpecInline('`<br>` <b>')).toEqual([code('<br>'), text(' <b>')]);
    expect(stripMarkdown('`<br>` a<br>b')).toBe('<br> a b');
  });
});

describe('blockquote', () => {
  it('holds paragraphs, lists and headings; an empty > line splits paragraphs', () => {
    expect(parseSpecMarkdown('> a **b**\n> c\n>\n> - d\nsau')).toEqual([
      { t: 'quote', c: [{ t: 'p', c: [text('a '), strong(text('b')), br, text('c')] }, { t: 'ul', start: 1, items: [{ c: [text('d')] }] }] },
      { t: 'p', c: [text('sau')] },
    ]);
  });

  it('interrupts a paragraph and may start with a number once open', () => {
    expect(parseSpecMarkdown('a\n> b\n> 3 màn')).toEqual([
      { t: 'p', c: [text('a')] },
      { t: 'quote', c: [{ t: 'p', c: [text('b'), br, text('3 màn')] }] },
    ]);
  });

  it.each(['>100件', '> 100 件はエラー', '>= 5', '> = 5', 'a > b', '>'])('leaves the comparison %s as written', (src) => {
    expect(parseSpecMarkdown(src)).toEqual([{ t: 'p', c: [text(src)] }]);
    expect(canon(src)).toBe(src);
  });

  it('keeps an indented line under a list item in the item', () => {
    expect(parseSpecMarkdown('- a\n  > b')).toEqual([{ t: 'ul', start: 1, items: [{ c: [text('a'), br, text('> b')] }] }]);
  });

  it('nests one level only, however deep the source goes', () => {
    expect(parseSpecMarkdown('> > a')).toEqual([{ t: 'quote', c: [{ t: 'p', c: [text('> a')] }] }]);
    expect(() => parseSpecMarkdown('> '.repeat(50_000))).not.toThrow();
  });
});

describe('a fenced block', () => {
  const mermaid = '```mermaid\nA -- "x<br/>y" --> B\n- *z*\n> q\n\n| a |\n| --- |\n```';
  const code = (info: string, v: string) => ({ t: 'code', info, v });
  it('keeps its lines as written, on load and on save', () => {
    const lines = mermaid.split('\n').slice(1, -1).join('\n');
    expect(parseSpecMarkdown(mermaid, { tables: true })).toEqual([code('mermaid', lines)]);
    expect(canon(`**a**\n\n${mermaid}\n\n*b*`)).toBe(`**a**\n\n${mermaid}\n\n*b*`);
  });

  it('stands apart from the lines around it, inside a quote too', () => {
    expect(parseSpecMarkdown('a\n```\nb\n```\nc')).toEqual([{ t: 'p', c: [text('a')] }, code('', 'b'), { t: 'p', c: [text('c')] }]);
    expect(parseSpecMarkdown('> a\n>\n> ```sql\n> x\n>\n>   y\n> ```')).toEqual([{ t: 'quote', c: [{ t: 'p', c: [text('a')] }, code('sql', 'x\n\n  y')] }]);
    expect(canon('> a\n>\n> ```sql\n> x\n>\n>   y\n> ```')).toBe('> a\n>\n> ```sql\n> x\n>\n>   y\n> ```');
  });

  it('is closed only by a fence at least as long, and saved with one that long', () => {
    const nested = '````md\n```\nx\n```\n````';
    expect(parseSpecMarkdown(nested)).toEqual([code('md', '```\nx\n```')]);
    expect(canon(nested)).toBe(nested);
    expect(parseSpecMarkdown('````\na\n\n```\nb\n```')).toEqual([{ t: 'p', c: [text('````'), br, text('a')] }, code('', 'b')]);
  });

  it('is dropped on save when it is empty', () => {
    expect(canon('a\n\n```\n```\n\nb')).toBe('a\n\nb');
  });

  it('is a diagram by its first word', () => {
    expect(['mermaid', 'Mermaid', 'mermaid title=x', 'mermaid{a}'].every(isMermaidInfo)).toBe(true);
    expect(['', 'mermaidx', 'js mermaid'].some(isMermaidInfo)).toBe(false);
  });

  it('changes nothing when it is never closed', () => {
    expect(parseSpecMarkdown('```\n**a**')).toEqual([{ t: 'p', c: [text('```'), br, strong(text('a'))] }]);
  });
});

describe('search text and refs', () => {
  it('drops the marks', () => {
    expect(stripMarkdown('> Spec *(bản đầu)* ~~M_01~~')).toBe('Spec (bản đầu) M_01');
    expect(stripMarkdown('***a* b *c***, **d *e***')).toBe('a b c, d e');
    expect(stripMarkdown('| a |\n| --- |\n| *x*<br>y |')).toBe('a\nx y');
    expect(stripMarkdown('> 100 件')).toBe('> 100 件');
  });

  it('finds no ref in a code block', () => {
    expect(extractSpecRefs('```\n[@A](spec:screen/a)\n```')).toEqual([]);
  });

  it('finds a ref inside each of them', () => {
    const refs = extractSpecRefs('> xem *[@A](spec:screen/a)* và ~~[@B](spec:screen/b)~~');
    expect(refs.map((r) => [r.id, r.context])).toEqual([['a', 'xem @A và @B'], ['b', 'xem @A và @B']]);
  });
});

describe('editor document', () => {
  it.each([
    '> Spec dùng chung — các màn trỏ tới file này, **không chép lại**.\n>\n> - a\n>   - b',
    'Lưu nháp *(bản đầu)*',
    '*(`a/b.md BR-2`)*',
    '*(Q1, `a` và **b** c)*',
    '~~`不要な列`~~ ~~D5~~',
    '**`JST`**',
    '[`c`](https://a.b)',
    '*xem [@A](spec:screen/a)*',
    '***a* b *c***',
    '**a *b***',
    '***x***',
    '| Then |\n| --- |\n| **Không lưu.**<br>B8 *(Q1)*<br>~~B9~~ |',
  ])('saves %s back as it was', (src) => {
    expect(canon(src)).toBe(src);
  });

  const para = (...content: SpecDocNode[]): SpecDoc => ({ type: 'doc', content: [{ type: 'paragraph', content }] });
  const t = (v: string, ...marks: string[]): SpecDocNode => ({ type: 'text', text: v, marks: marks.map((type) => ({ type })) });

  it('puts spaces outside the marks', () => {
    expect(specDocToMarkdown(para(t('a'), t(' b ', 'italic'), t('c '), t('d ', 'strike'), t('e')))).toBe('a *b* c ~~d~~ e');
    expect(specDocToMarkdown(para(t('a'), t(' ', 'italic'), t('b')))).toBe('a b');
  });

  it('drops an italic that would not be read back, never the words', () => {
    expect(specDocToMarkdown(para(t('これは'), t('強調', 'italic'), t('です')))).toBe('これは強調です');
    expect(specDocToMarkdown(para(t('Abc* JP', 'italic')))).toBe('Abc* JP');
  });

  it('ends every mark at a line break, one that carries marks included', () => {
    const hard: SpecDocNode = { type: 'hardBreak', marks: [{ type: 'italic' }, { type: 'bold' }] };
    expect(specDocToMarkdown(para(t('a', 'italic'), hard, t('b', 'italic')))).toBe('*a*\n*b*');
  });

  it('opens a quote whose text starts with a number so that it stays a quote', () => {
    const doc: SpecDoc = { type: 'doc', content: [{ type: 'blockquote', content: [{ type: 'paragraph', content: [t('3 màn')] }] }] };
    expect(specDocToMarkdown(doc)).toBe('>\n> 3 màn');
    expect(specMarkdownToDoc('>\n> 3 màn').content?.[0].type).toBe('blockquote');
  });

  it('joins the paragraphs of a cell with <br>', () => {
    const cell = (type: string, ...ps: string[]) => ({ type, content: ps.map((p) => ({ type: 'paragraph', content: [t(p)] })) });
    const doc: SpecDoc = {
      type: 'doc',
      content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'h')] }, { type: 'tableRow', content: [cell('tableCell', 'a', 'b')] }] }],
    };
    expect(specDocToMarkdown(doc)).toBe('| h |\n| --- |\n| a<br>b |');
  });

  // Whatever marks an author puts on whatever words: saving and loading again shows the same
  // words, without a stray marker. A marked space may move out of its mark on the first save and
  // change which mark is outside on the next; after that a save changes nothing.
  it('never loses or adds a character, for random marks', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const words = ['a', ' b', 'c ', '(d)', '必須', '、e', ' ', 'f.', 'g'];
    const names = ['bold', 'italic', 'strike', 'code'];
    const plainText = (d: SpecDoc) => (d.content ?? []).flatMap((b) => b.content ?? []).map((n) => n.text ?? '').join('');
    for (let k = 0; k < 20_000; k += 1) {
      const nodes = Array.from({ length: 1 + rnd(5) }, () => t(words[rnd(words.length)], ...names.filter(() => rnd(3) === 0)));
      const doc = para(t('x'), ...nodes, t('y'));
      const saved = specDocToMarkdown(doc);
      const loaded = specMarkdownToDoc(saved);
      expect(plainText(loaded), JSON.stringify(nodes)).toBe(plainText(doc));
      const again = specDocToMarkdown(loaded);
      expect(plainText(specMarkdownToDoc(again)), JSON.stringify(nodes)).toBe(plainText(doc));
      expect(canon(again), JSON.stringify(nodes)).toBe(again);
    }
  });
});
