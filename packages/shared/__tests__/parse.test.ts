import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { detectColumns, isReferenceSheet, parseSheet, type CellMatrix } from '../parse';

// Fixture mirrors the real BM-2-901-51 template's quirks (column-shifted 2-row merged
// header, section/item ID reset, note-only + unfilled-placeholder rows) with fabricated
// content -- see phase-03 plan for the real-file findings this is built from.
const fixturePath = fileURLToPath(new URL('./fixtures/sample-sheet-matrix.json', import.meta.url));
const matrix: CellMatrix = JSON.parse(readFileSync(fixturePath, 'utf-8'));

describe('detectColumns', () => {
  it('finds the leaf header row and maps labels regardless of column offset', () => {
    const map = detectColumns(matrix);
    expect(map).not.toBeNull();
    expect(map!.headerRow).toBe(11);
    expect(map!.columns).toEqual({
      id: 3,
      name: 4,
      type: 5,
      required: 6,
      min: 7,
      max: 8,
      default: 9,
      formatPlaceholder: 10,
      logicVi: 11,
      logicJa: 12,
    });
  });

  it('returns null when Name/Type labels are not found', () => {
    expect(detectColumns([['foo', 'bar']])).toBeNull();
  });
});

describe('parseSheet', () => {
  const result = parseSheet(matrix);

  it('extracts sections in document order', () => {
    expect(result.sections.map((s) => s.code)).toEqual(['A', 'B']);
    expect(result.sections[0].name.en).toBe('Section Alpha');
  });

  it('extracts items and skips note-only/unfilled/blank rows', () => {
    expect(result.items).toHaveLength(3);
    expect(result.items.map((i) => i.itemName.en)).toEqual(['Field One', 'Field Three', 'Row Under B']);
  });

  it('splits the bilingual name cell into the two declared languages, and invents no third', () => {
    // The old parser copied line 1 into Vietnamese as well, so English text arrived downstream
    // looking like an authored Vietnamese name that nobody had written.
    const item = result.items[0];
    expect(item.itemName).toEqual({ en: 'Field One', ja: 'フィールドワン' });
  });

  it('files each column under the language declared for it', () => {
    const parsed = parseSheet(matrix, { nameLine1: 'ko', nameLine2: 'ja', logicVn: 'ko', logicJp: 'ja' });
    expect(parsed.items[0].itemName).toEqual({ ko: 'Field One', ja: 'フィールドワン' });
    expect(Object.keys(parsed.items[0].logic).sort()).toEqual(['ja', 'ko']);
  });

  it('assigns items to the current section by document order, numbering reset across sections', () => {
    expect(result.items[0].sectionCode).toBe('A');
    expect(result.items[1].sectionCode).toBe('A');
    expect(result.items[2].sectionCode).toBe('B');
  });

  it('parses Required/Min/Max/Default/Format-Placeholder per item', () => {
    const [field1, field3] = result.items;
    expect(field1.required).toBe(true);
    expect(field1.max).toBe('10');
    expect(field1.formatPlaceholder).toBe('Enter value');
    expect(field3.required).toBe(false);
    expect(field3.min).toBe('0');
    expect(field3.default).toBe('1');
  });

  it('carries Logic VN/JP verbatim under the languages declared for those columns', () => {
    expect(result.items[0].logic).toEqual({ vi: 'Logic VN 1', ja: 'Logic JP 1' });
  });

  it('warns on unfilled item rows (ID present, name empty) without throwing', () => {
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].reason).toMatch(/no name/);
  });
});

describe('isReferenceSheet', () => {
  it('flags the known non-screen sheets', () => {
    expect(isReferenceSheet('Common spec')).toBe(true);
    expect(isReferenceSheet('Screen_List')).toBe(true);
  });

  it('does not flag a screen sheet', () => {
    expect(isReferenceSheet('Ad_X_001')).toBe(false);
  });
});
