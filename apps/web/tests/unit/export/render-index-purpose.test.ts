import { describe, expect, it } from 'vitest';
import { renderIndexHtml, type IndexLabels } from '@/lib/export/render-index-html';

describe('index flow purpose cell', () => {
  // A purpose holding a table is flattened to one line per row, which HTML would run together.
  it('keeps the line breaks of the plain-text purpose', () => {
    const html = renderIndexHtml({
      projectName: 'P',
      exportedAt: '2026-12-23',
      lang: 'en',
      screens: [],
      skipped: [],
      overview: null,
      flows: [{ slug: 'FL-01', code: 'FL-01', name: 'Order', purpose: 'a · b\n1 · 2', actors: [], status: 'draft' }],
      labels: new Proxy({}, { get: (_t, key) => String(key) }) as IndexLabels,
    });
    expect(html).toContain('<td class="purpose">a · b\n1 · 2</td>');
    expect(html).toContain('td.purpose{white-space:pre-line}');
  });
});
