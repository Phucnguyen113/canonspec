// Parses one worksheet's raw matrix (SheetJS `sheet_to_json(ws, {header:1})` output) into
// sections + items. Built against the real customer template's quirks (see phase-03 plan):
// leaf field labels are fixed text but their COLUMN INDEX shifts per sheet, so header
// detection matches by label text, never by a hardcoded column position. The 2-row merged
// header means a parent label (e.g. "Validation") and its leaf sub-labels (e.g. "Required")
// live on different rows at the same column -- SheetJS leaves the non-anchor cells of a
// vertical merge blank, so a column's effective label falls back from the leaf row to the
// parent row above it.
import { DEFAULT_IMPORT_LANGUAGE_MAP, type ImportLanguageMap } from './import-languages';
import type { LocMap } from './loc-access';

export type CellMatrix = string[][];

// Sheets that hold shared reference material, not a per-screen spec -- never offered as an
// import target in the sheet-picker.
export const REFERENCE_SHEET_NAMES = new Set([
  'Common spec',
  'Common error msg',
  'History of changes',
  'ScreenTransition',
  'Screen_List',
]);

export function isReferenceSheet(sheetName: string): boolean {
  return REFERENCE_SHEET_NAMES.has(sheetName.trim());
}

type LeafField = 'id' | 'name' | 'type' | 'required' | 'min' | 'max' | 'default' | 'formatPlaceholder' | 'logicVi' | 'logicJa';

// Exact leaf-label text -> field. "ID" and the two Logic columns have no sub-header of
// their own (their header cell spans both header rows), so they only ever match on the
// parent row; the rest are leaf-row labels.
const LEAF_LABELS: Record<string, LeafField> = {
  ID: 'id',
  Name: 'name',
  Type: 'type',
  Required: 'required',
  Min: 'min',
  Max: 'max',
  Default: 'default',
  'Format/Placeholder': 'formatPlaceholder',
  'Logic (VN)': 'logicVi',
  'Logic (JP)': 'logicJa',
};

// The header-detection anchor: the row containing both of these leaf labels is the header's
// bottom row. Both are mandatory in the real template and neither has a parent-only fallback,
// so they're a reliable, order-independent anchor regardless of column shift.
const HEADER_ANCHOR_LABELS = ['Name', 'Type'];

const HEADER_SCAN_WINDOW = 25;

const SECTION_ID_RE = /^[A-Za-z]{1,2}$/;
const ITEM_ID_RE = /^\d+$/;

const REQUIRED_FALSY = new Set(['', 'no', 'n', 'false', '0', '-']);

function cell(row: string[] | undefined, col: number): string {
  return (row?.[col] ?? '').trim();
}

// The Name cell holds one or two lines, and which language each is written in is declared per
// import. A one-line cell repeats line 1 -- that is the template's own convention. Nothing is
// copied into a third language any more: the old `vi: en` filled Vietnamese with English text
// nobody had written, which then read as an authored name everywhere downstream.
function splitBilingualName(raw: string, languages: ImportLanguageMap): LocMap {
  const lines = raw.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  const line1 = lines[0] ?? '';
  const line2 = lines[1] ?? line1;
  return { [languages.nameLine1]: line1, [languages.nameLine2]: line2 };
}

export interface ColumnMap {
  headerRow: number;
  columns: Partial<Record<LeafField, number>>;
}

export interface ParseWarning {
  row: number;
  reason: string;
}

export interface ParsedSection {
  code: string;
  name: LocMap;
}

export interface ParsedItem {
  sectionCode: string | null;
  itemName: LocMap;
  itemType: string; // raw Excel value -- caller maps to ItemType (see type-mapping.ts)
  required: boolean;
  min: string | null;
  max: string | null;
  default: string | null;
  formatPlaceholder: string | null;
  // Only the languages this file's columns actually carry -- see ImportLanguageMap.
  logic: LocMap;
}

export interface ParseResult {
  sections: ParsedSection[];
  items: ParsedItem[];
  warnings: ParseWarning[];
}

// Locates the header's leaf-label row within the first HEADER_SCAN_WINDOW rows, then builds
// the column map by checking the leaf row first and falling back to the row above it (the
// parent-label row) for columns whose header has no sub-label.
export function detectColumns(matrix: CellMatrix): ColumnMap | null {
  let headerRow = -1;
  for (let r = 0; r < Math.min(matrix.length, HEADER_SCAN_WINDOW); r++) {
    const row = matrix[r] ?? [];
    const hasAllAnchors = HEADER_ANCHOR_LABELS.every((label) => row.some((v) => (v ?? '').trim() === label));
    if (hasAllAnchors) {
      headerRow = r;
      break;
    }
  }
  if (headerRow === -1) return null;

  const leafRow = matrix[headerRow] ?? [];
  const parentRow = matrix[headerRow - 1] ?? [];
  const maxCols = Math.max(leafRow.length, parentRow.length);
  const columns: Partial<Record<LeafField, number>> = {};
  for (let c = 0; c < maxCols; c++) {
    const label = cell(leafRow, c) || cell(parentRow, c);
    const field = LEAF_LABELS[label];
    if (field && columns[field] === undefined) columns[field] = c;
  }
  return { headerRow, columns };
}

function parseRequired(raw: string): boolean {
  return !REQUIRED_FALSY.has(raw.trim().toLowerCase());
}

export function parseSheet(matrix: CellMatrix, languages: ImportLanguageMap = DEFAULT_IMPORT_LANGUAGE_MAP): ParseResult {
  const warnings: ParseWarning[] = [];
  const map = detectColumns(matrix);
  if (!map) {
    return { sections: [], items: [], warnings: [{ row: -1, reason: 'Header row not found (missing Name/Type labels)' }] };
  }

  const { columns } = map;
  const sections: ParsedSection[] = [];
  const items: ParsedItem[] = [];
  let currentSectionCode: string | null = null;

  for (let r = map.headerRow + 1; r < matrix.length; r++) {
    const row = matrix[r];
    const idVal = columns.id !== undefined ? cell(row, columns.id) : '';
    const nameVal = columns.name !== undefined ? cell(row, columns.name) : '';
    const typeVal = columns.type !== undefined ? cell(row, columns.type) : '';

    if (SECTION_ID_RE.test(idVal) && typeVal === '') {
      currentSectionCode = idVal;
      // A section with no name falls back to its own code, in the languages this file carries --
      // not in three fixed ones, which would have written a name into a language the project may
      // not even use.
      sections.push({
        code: idVal,
        name: nameVal ? splitBilingualName(nameVal, languages) : { [languages.nameLine1]: idVal, [languages.nameLine2]: idVal },
      });
      continue;
    }

    if (ITEM_ID_RE.test(idVal) && nameVal !== '') {
      items.push({
        sectionCode: currentSectionCode,
        itemName: splitBilingualName(nameVal, languages),
        itemType: typeVal,
        required: columns.required !== undefined ? parseRequired(cell(row, columns.required)) : false,
        min: columns.min !== undefined ? cell(row, columns.min) || null : null,
        max: columns.max !== undefined ? cell(row, columns.max) || null : null,
        default: columns.default !== undefined ? cell(row, columns.default) || null : null,
        formatPlaceholder: columns.formatPlaceholder !== undefined ? cell(row, columns.formatPlaceholder) || null : null,
        logic: {
          [languages.logicVn]: columns.logicVi !== undefined ? cell(row, columns.logicVi) : '',
          [languages.logicJp]: columns.logicJa !== undefined ? cell(row, columns.logicJa) : '',
        },
      });
      continue;
    }

    if (ITEM_ID_RE.test(idVal) && nameVal === '') {
      warnings.push({ row: r, reason: `Item #${idVal} has no name -- skipped (unfilled placeholder row)` });
      continue;
    }

    // Everything else (blank separator rows, note-only rows with just Logic text, stray
    // metadata) is silently skipped -- not a parse error, just not a section/item row.
  }

  return { sections, items, warnings };
}
