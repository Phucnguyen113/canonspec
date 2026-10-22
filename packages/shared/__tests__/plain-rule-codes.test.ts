import { describe, expect, it } from 'vitest';
import { findPlainRuleCodes, linkPlainRuleCodes } from '../plain-rule-codes';

const rules = [6, 9].map((n) => ({ id: `r${n}`, ruleNumber: n, name: { vi: `Quy tắc ${n}` } }));
const codes = (md: string) => findPlainRuleCodes(md, rules);

describe('findPlainRuleCodes', () => {
  it('finds each code once, in order, with matches', () => {
    const hits = codes('Xem BR-6 và BR-9. Lại BR-6.');
    expect(hits.map((h) => h.code)).toEqual(['BR-6', 'BR-9']);
    expect(hits.map((h) => h.match?.id)).toEqual(['r6', 'r9']);
    expect(hits[0].ruleNumber).toBe(6);
  });
  it.each(['BR-6の期限', '(BR-6)', 'BR-6,', 'Hạn:BR-6'])('matches next to punctuation/CJK: %s', (md) => {
    expect(codes(md)).toHaveLength(1);
    expect(codes(md)[0].match?.id).toBe('r6');
  });
  it('does not confuse BR-60 with BR-6, nor ABR-6', () => {
    expect(codes('BR-60')).toEqual([{ code: 'BR-60', ruleNumber: 60 }]);
    expect(codes('ABR-6')).toEqual([]);
    expect(codes('br-6')).toEqual([]);
  });
  it('ignores code spans and existing refs/links', () => {
    expect(codes('`BR-6`')).toEqual([]);
    expect(codes('[@Hạn ·BR-6](spec:node/r6)')).toEqual([]);
    expect(codes('[BR-6](https://x.y)')).toEqual([]);
    expect(codes('`BR-6` và BR-9')).toHaveLength(1);
  });
  it('treats links the parser flattens to plain text as scannable', () => {
    expect(codes('[BR-6](foo)')).toHaveLength(1);
    expect(codes('[BR-6](javascript:x)')).toHaveLength(1);
    expect(codes('[BR-6](mailto:a@b.c)')).toEqual([]);
  });
  it('matches at start of line and across CRLF lines', () => {
    expect(codes('BR-6')).toHaveLength(1);
    expect(codes('a\r\nBR-9\r\n`BR-6`').map((h) => h.code)).toEqual(['BR-9']);
  });
  it('unknown rule gives a hit without match', () => {
    expect(codes('BR-99')).toEqual([{ code: 'BR-99', ruleNumber: 99 }]);
  });
});

describe('linkPlainRuleCodes', () => {
  it('replaces matched codes only, in place', () => {
    const md = 'Xem BR-6 và BR-99, `BR-6`\n- BR-6の期限 [@x](spec:node/r6) BR-9';
    const out = linkPlainRuleCodes(md, codes(md), (h) => `Hạn ${h.code}`);
    expect(out).toBe(
      'Xem [@Hạn BR-6](spec:node/r6) và BR-99, `BR-6`\n- [@Hạn BR-6](spec:node/r6)の期限 [@x](spec:node/r6) [@Hạn BR-9](spec:node/r9)',
    );
    expect(findPlainRuleCodes(out, rules).map((h) => h.code)).toEqual(['BR-99']);
  });
  it('replaces a whole unsafe-href link by its label with refs', () => {
    const md = 'Xem [BR-6 ở đây](foo).';
    const out = linkPlainRuleCodes(md, codes(md), () => 'Hạn ·BR-6');
    expect(out).toBe('Xem [@Hạn ·BR-6](spec:node/r6) ở đây.');
    expect(findPlainRuleCodes(out, rules)).toEqual([]);
    const keep = '[BR-99](foo)';
    expect(linkPlainRuleCodes(keep, codes(keep), () => 'x')).toBe(keep);
    expect(codes('[x](BR-6)')).toEqual([]);
  });
  it('keeps CRLF and sanitizes a label containing ]', () => {
    const md = 'a\r\nBR-6\r\nb';
    const out = linkPlainRuleCodes(md, codes(md), () => 'x]y[');
    expect(out).toBe('a\r\n[@x)y(](spec:node/r6)\r\nb');
    expect(findPlainRuleCodes(out, rules)).toEqual([]);
  });
});
