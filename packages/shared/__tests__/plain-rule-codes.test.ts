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
});
