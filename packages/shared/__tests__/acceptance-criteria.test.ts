import { describe, expect, it } from 'vitest';
import { acCode, acCodeLabel, buildAcTsv, stripRefMarkdown, uncoveredRules, type AcTsvRow } from '../acceptance-criteria';

const headers: [string, string, string, string, string, string, string] = ['AC', 'Quy tắc', 'Điều kiện', 'Thao tác', 'Kết quả mong đợi', 'Kiểm', 'Kết quả test'];
const verifyLabels = { auto: 'Tự động', manual: 'Thủ công' };
const row = (over: Partial<AcTsvRow> = {}): AcTsvRow => ({
  code: 'AC-1',
  rules: [
    { name: 'Hạn thêm', code: 'BR-6' },
    { name: 'Quyền', code: 'BR-2' },
  ],
  given: 'g',
  when: 'w',
  then: 't',
  verify: 'auto',
  ...over,
});

describe('acCode', () => {
  it('prefixes AC- without padding', () => {
    expect(acCode(7)).toBe('AC-7');
    expect(acCode(120)).toBe('AC-120');
  });
});

describe('stripRefMarkdown', () => {
  it('turns a ref into its label', () => {
    expect(stripRefMarkdown('Xem [@Hạn ·BR-6](spec:node/r6) nhé')).toBe('Xem Hạn ·BR-6 nhé');
  });
  it('leaves code spans and other markdown untouched', () => {
    expect(stripRefMarkdown('`[@x](spec:node/r6)` **b** [a](https://x.io)')).toBe('`[@x](spec:node/r6)` **b** [a](https://x.io)');
  });
});

describe('buildAcTsv', () => {
  const opts = (showCodes: boolean) => ({ showCodes, headers, verifyLabels });
  it('emits header + row, 7 columns, empty last cell', () => {
    const lines = buildAcTsv([row()], opts(false)).split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(headers.join('\t'));
    expect(lines[1]).toBe('AC-1\tHạn thêm; Quyền\tg\tw\tt\tTự động\t');
  });
  it('shows rule codes when asked', () => {
    expect(buildAcTsv([row()], opts(true)).split('\n')[1].split('\t')[1]).toBe('Hạn thêm (BR-6); Quyền (BR-2)');
  });
  it('flattens tabs/newlines and strips refs', () => {
    const l = buildAcTsv([row({ given: 'a\tb\nc', then: 'x [@L](spec:node/r1) y', verify: 'manual' })], opts(false)).split('\n');
    expect(l).toHaveLength(2);
    expect(l[1].split('\t')).toEqual(['AC-1', 'Hạn thêm; Quyền', 'a b c', 'w', 'x L y', 'Thủ công', '']);
  });
  it.each(['=1+1', '+1', '-1', '@SUM(A1)'])('prefixes formula-like cell %s', (v) => {
    expect(buildAcTsv([row({ given: v })], opts(false)).split('\n')[1].split('\t')[2]).toBe(`'${v}`);
  });
});

describe('uncoveredRules', () => {
  const n = (id: string, specScope: string, include: boolean) => ({ id, specScope, include });
  it('keeps only included, screen-scoped, untargeted rules', () => {
    const nodes = [n('a', 'screen', true), n('b', 'screen', false), n('c', 'node', true), n('d', 'screen', true)];
    expect(uncoveredRules(nodes, new Set(['d'])).map((x) => x.id)).toEqual(['a']);
  });
});

describe('acCodeLabel', () => {
  it('shows the original ID when set, else AC-n', () => {
    expect(acCodeLabel({ number: 7, externalKey: 'AC-31' })).toBe('AC-31');
    expect(acCodeLabel({ number: 7 })).toBe(acCode(7));
    expect(acCodeLabel({ number: 7, externalKey: '' })).toBe('AC-7');
    expect(acCodeLabel({ number: 7, externalKey: null })).toBe('AC-7');
  });
});
