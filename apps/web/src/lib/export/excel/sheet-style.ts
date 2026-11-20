import type ExcelJS from 'exceljs';

export const BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF9AA5B1' } },
  left: { style: 'thin', color: { argb: 'FF9AA5B1' } },
  bottom: { style: 'thin', color: { argb: 'FF9AA5B1' } },
  right: { style: 'thin', color: { argb: 'FF9AA5B1' } },
};

export const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F1' } };
export const SECTION_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
// A4 landscape, as wide as one page, as many pages down as it takes.
export const LANDSCAPE_FIT: Partial<ExcelJS.PageSetup> = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };

export const TITLE_FONT: Partial<ExcelJS.Font> = { bold: true, size: 16 };

export function styleHeaderCell(cell: ExcelJS.Cell, value: string) {
  cell.value = value;
  cell.fill = HEADER_FILL;
  cell.font = { bold: true };
  cell.border = BORDER;
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
}

export type SheetNamer = (wanted: string) => string;

// Excel: at most 31 characters, none of []:*?/\ , not blank, unique ignoring case, and no leading
// or trailing apostrophe.
const INVALID = /[[\]:*?/\\]/g;

/** Hands out valid, unique sheet names; `reserved` are names already taken by fixed sheets. */
export function sheetNamer(reserved: string[] = []): SheetNamer {
  const used = new Set(reserved.map((n) => n.toLowerCase()));
  return (wanted: string) => {
    const base = (wanted.replace(INVALID, '_').replace(/^'+|'+$/g, '').trim() || 'Sheet').slice(0, 31);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    }
    used.add(name.toLowerCase());
    return name;
  };
}
