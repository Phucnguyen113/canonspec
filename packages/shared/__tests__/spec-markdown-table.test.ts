import { describe, expect, it } from 'vitest';
import { parseSpecMarkdown, type SpecMdBlock, type SpecMdInline } from '../spec-markdown';

const text = (v: string): SpecMdInline => ({ t: 'text', v });
const br: SpecMdInline = { t: 'br' };
const SRC = '| a | b |\n|---|---|\n| 1 | **2** |';
const table = (src: string) => parseSpecMarkdown(src, { tables: true });

describe('parseSpecMarkdown — tables, opt-in', () => {
  it('reads a header row, a separator and body rows', () => {
    expect(table(SRC)).toEqual([
      { t: 'table', head: [[text('a')], [text('b')]], rows: [[[text('1')], [{ t: 'strong', c: [text('2')] }]]] },
    ]);
  });

  it('accepts alignment colons in the separator', () => {
    expect(table('| a | b |\n| :--- | ---: |').map((b) => b.t)).toEqual(['table']);
  });

  it('without the option parses as before', () => {
    const before: SpecMdBlock[] = [
      { t: 'p', c: [text('| a | b |'), br, text('|---|---|'), br, text('| 1 | '), { t: 'strong', c: [text('2')] }, text(' |')] },
    ];
    expect(parseSpecMarkdown(SRC)).toEqual(before);
    expect(parseSpecMarkdown(SRC, { tables: false })).toEqual(before);
  });

  it('keeps a pipe line with no separator row as a paragraph', () => {
    expect(table('| a | b |\n| 1 | 2 |')).toEqual([{ t: 'p', c: [text('| a | b |'), br, text('| 1 | 2 |')] }]);
  });

  it('ends the table at the first line that is not a row', () => {
    expect(table(`${SRC}\n- x`).map((b) => b.t)).toEqual(['table', 'ul']);
    expect(table(`${SRC}\nsau`).map((b) => b.t)).toEqual(['table', 'p']);
  });

  it('ends a paragraph and a list where a table starts', () => {
    expect(table(`trước\n${SRC}`).map((b) => b.t)).toEqual(['p', 'table']);
    expect(table(`- x\n${SRC}`).map((b) => b.t)).toEqual(['ul', 'table']);
  });

  it('does not split a cell on a pipe inside a code span', () => {
    expect(table('| x |\n|---|\n| `a | b` |')).toEqual([
      { t: 'table', head: [[text('x')]], rows: [[[{ t: 'code', v: 'a | b' }]]] },
    ]);
  });

  it('keeps empty cells and a row without a closing pipe', () => {
    expect(table('| a | b |\n|---|---|\n|  | 2')).toEqual([
      { t: 'table', head: [[text('a')], [text('b')]], rows: [[[], [text('2')]]] },
    ]);
  });
});

describe('parseSpecMarkdown — escaped pipes in cells', () => {
  it('reads `\\|` as a literal pipe, not a cell border', () => {
    expect(table('| a \\| b | c |\n|---|---|\n| 1 | 2 |')).toEqual([
      { t: 'table', head: [[text('a | b')], [text('c')]], rows: [[[text('1')], [text('2')]]] },
    ]);
  });

  it('keeps the backslash inside a code span', () => {
    expect(table('| x | y |\n|---|---|\n| `x \\| y` | z |')).toEqual([
      { t: 'table', head: [[text('x')], [text('y')]], rows: [[[{ t: 'code', v: 'x \\| y' }], [text('z')]]] },
    ]);
  });

  it('keeps an escaped pipe at the end of a row without a closing pipe', () => {
    expect(table('| a |\n|---|\n| x \\|')).toEqual([{ t: 'table', head: [[text('a')]], rows: [[[text('x |')]]] }]);
  });
});
