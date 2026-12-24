import { NextIntlClientProvider } from 'next-intl';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SpecText } from '@/components/spec-text';

const html = (text: string) => renderToStaticMarkup(createElement(SpecText, { text }));

describe('SpecText', () => {
  it('draws the table, code and list of an acceptance criterion', () => {
    const out = html('Ngày (B6) là 2026/12/01.\n\n| Đề xuất | Ngày |\n|---|---|\n| X | 2027/01/31 |\n| Y |');
    expect(out).toContain('<p>Ngày (B6) là 2026/12/01.</p>');
    expect(out).toContain('<thead><tr><th>Đề xuất</th><th>Ngày</th></tr></thead>');
    expect(out).toContain('<tr><td>X</td><td>2027/01/31</td></tr><tr><td>Y</td><td></td></tr>');
    expect(html('- `Ma_N` thấy X\n  - không Y')).toBe('<div class="spec-text"><ul><li><code>Ma_N</code> thấy X<ul><li>không Y</li></ul></li></ul></div>');
  });

  it('shows a ref by its label and keeps author markup as text', () => {
    expect(html('Xem [@Hạn ·BR-6](spec:node/r6) <b>x</b>')).toBe('<div class="spec-text"><p>Xem Hạn ·BR-6 &lt;b&gt;x&lt;/b&gt;</p></div>');
  });

  it('draws headings, quotes, marks and line breaks', () => {
    expect(html('## A\n\n> *b* ~~c~~<br>**d**')).toBe(
      '<div class="spec-text"><p class="font-semibold">A</p><blockquote><p><em>b</em> <del>c</del><br/><strong>d</strong></p></blockquote></div>',
    );
  });

  it('draws code as code, and sends a diagram as its source', () => {
    expect(html('```sql\na < b\n\n  c\n```')).toBe('<div class="spec-text"><pre><code>a &lt; b\n\n  c</code></pre></div>');
    const diagram = createElement(SpecText, { text: '```mermaid\nA --> B\n```' });
    const messages = { SpecMarkdown: { diagramError: 'x' } };
    const intl = createElement(NextIntlClientProvider, { locale: 'en', timeZone: 'UTC', messages } as unknown as ComponentProps<typeof NextIntlClientProvider>, diagram);
    expect(renderToStaticMarkup(intl)).toBe('<div class="spec-text"><div class="spec-diagram"><pre><code>A --&gt; B</code></pre></div></div>');
  });
});
