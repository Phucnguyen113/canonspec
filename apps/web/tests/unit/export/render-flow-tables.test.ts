import { describe, expect, it } from 'vitest';
import { specMarkdownToHtml, specMarkdownToText } from '@/lib/export/render-flow-html';

const hrefFor = () => undefined;
const labelFor = (_kind: string, _id: string, label: string) => label;
const TABLE = '| a | b |\n|---|---|\n| <x> | 2 |';

describe('specMarkdownToHtml tables', () => {
  it('renders a table with escaped cells', () => {
    const html = specMarkdownToHtml(TABLE, hrefFor, labelFor);
    expect(html).toContain('<table><thead><tr><th>a</th><th>b</th></tr></thead>');
    expect(html).toContain('<td>&lt;x&gt;</td><td>2</td>');
    expect(html).not.toContain('|');
  });

  it('pads a short row and drops extra cells', () => {
    const html = specMarkdownToHtml('| a | b |\n|---|---|\n| 1 |\n| 2 | 3 | 4 |', hrefFor, labelFor);
    expect(html).toContain('<tbody><tr><td>1</td><td></td></tr><tr><td>2</td><td>3</td></tr></tbody>');
  });

  it('labels a ref inside a cell through labelFor', () => {
    const html = specMarkdownToHtml('| a |\n|---|\n| [@CS-03 Secret](spec:shared/cs) |', hrefFor, () => 'rule');
    expect(html).toContain('<td><span class="ref">rule</span></td>');
    expect(html).not.toContain('Secret');
  });
});

describe('specMarkdownToText tables', () => {
  it('gives one line per row, cells joined by a middle dot', () => {
    expect(specMarkdownToText(TABLE, labelFor)).toBe('a · b\n<x> · 2');
  });

  it('keeps the table on its own lines between paragraphs, without pipes', () => {
    expect(specMarkdownToText(`Before\ntext\n\n${TABLE}\n| c \\| d |  |\n\nAfter\n\nLast`, labelFor)).toBe('Before text\na · b\n<x> · 2\nc | d\nAfter Last');
  });
});

describe('quote, italic, strikethrough and <br>', () => {
  const MARKS = '> Dùng *(bản đầu)*\n>\n> ~~M_<1>~~\n\n| a |\n| --- |\n| x<br>y |';

  it('are elements in the page, with their text escaped', () => {
    const html = specMarkdownToHtml(MARKS, hrefFor, labelFor);
    expect(html).toContain('<blockquote><p>Dùng <em>(bản đầu)</em></p><p><del>M_&lt;1&gt;</del></p></blockquote>');
    expect(html).toContain('<td>x<br>y</td>');
  });

  it('leave only their words in plain text', () => {
    expect(specMarkdownToText(MARKS, labelFor)).toBe('Dùng (bản đầu) M_<1>\na\nx y');
  });
});
