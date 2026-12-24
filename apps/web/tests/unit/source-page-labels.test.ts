// The source page's counts are cheap ones (design 2026-12-22-spec-rewrite §5.9, final review I1):
// `stale` counts every element whose source changed (areas, the AC context and items left out of
// the spec included) and `notRewritten` counts source pieces, while the Table header counts cards,
// ACs and questions. The page says what each column counts, and notes that the header differs.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { labelsFor } from '../../../../packages/viewer/src/i18n';

const page = (locale: string) =>
  JSON.parse(readFileSync(path.join(process.cwd(), 'messages', `${locale}.json`), 'utf-8')).SourcePage as { col: Record<string, string>; countsNote?: string };

describe('source page count labels', () => {
  const expected = {
    vi: { stale: 'Phần tử có nguồn đã đổi', notRewritten: 'Đoạn nguồn chưa viết lại' },
    en: { stale: 'Elements with changed source', notRewritten: 'Source pieces not rewritten' },
    ja: { stale: 'ソースが変わった要素', notRewritten: '未書き直しのソース断片' },
  } as const;

  for (const [locale, labels] of Object.entries(expected)) {
    it(`${locale}: the columns name what they count, apart from the Table header's labels, with a note`, () => {
      const p = page(locale);
      expect(p.col.stale).toBe(labels.stale);
      expect(p.col.notRewritten).toBe(labels.notRewritten);
      const t = labelsFor(locale as 'vi' | 'en' | 'ja');
      expect(t.readCountStale(1)).not.toContain(p.col.stale);
      expect(t.readCountNotRewritten(1)).not.toContain(p.col.notRewritten);
      expect(p.countsNote).toBeTruthy();
      expect(p.countsNote).toContain(t.modeTable);
      expect(p.countsNote).not.toMatch(/Đọc|Read mode|閲覧モード/);
    });
  }
});
