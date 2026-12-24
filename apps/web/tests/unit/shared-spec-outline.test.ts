import { describe, expect, it } from 'vitest';
import { sharedSpecOutline } from '@/lib/shared-spec-outline';

const DOC = `**Tóm tắt:** Mã lỗi \`M_90\` dùng chung,
xem [@Màn A](spec:screen/abc).

> Không chép lại.

## 1. Phạm vi

Chữ.

### 1.1 Chi tiết

## 2. Quy tắc

- **BR-1.** Một lỗi một mã.

| Mã | Nghĩa |
|---|---|
| M_90 | Mất mạng |`;

describe('sharedSpecOutline', () => {
  it('reads the first paragraph as the summary, without markup or its own label', () => {
    expect(sharedSpecOutline(DOC).summary).toBe('Mã lỗi M_90 dùng chung, xem Màn A.');
  });

  it('lists the top-level headings with their place among all headings', () => {
    expect(sharedSpecOutline(DOC).sections).toEqual([
      { index: 0, title: '1. Phạm vi' },
      { index: 2, title: '2. Quy tắc' },
    ]);
  });

  it('skips a lone title above the sections', () => {
    expect(sharedSpecOutline('# Tên\n\nĐầu.\n\n## A\n\n## B').sections.map((s) => s.title)).toEqual(['A', 'B']);
  });

  it('a short rule is all in its summary; a list or a long paragraph has more to open', () => {
    expect(sharedSpecOutline('Hiện giờ theo múi giờ JST.')).toEqual({ summary: 'Hiện giờ theo múi giờ JST.', sections: [], hasMore: false });
    expect(sharedSpecOutline('- Một\n- Hai')).toMatchObject({ summary: 'Một Hai', hasMore: true });
    expect(sharedSpecOutline('dài '.repeat(60)).hasMore).toBe(true);
    expect(sharedSpecOutline('')).toEqual({ summary: '', sections: [], hasMore: false });
  });

  it('takes a quote as the summary only when there is no other paragraph, and counts headings in quotes', () => {
    expect(sharedSpecOutline('> Ghi *(chú)*\n\nĐoạn chính.').summary).toBe('Đoạn chính.');
    expect(sharedSpecOutline('> Ghi *(chú)*\n\n- a').summary).toBe('Ghi (chú)');
    expect(sharedSpecOutline('> #### x\n\n## A\n\n## B').sections).toEqual([{ index: 1, title: 'A' }, { index: 2, title: 'B' }]);
  });
});
