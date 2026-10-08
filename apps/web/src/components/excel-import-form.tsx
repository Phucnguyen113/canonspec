'use client';

import { useState, type ChangeEvent } from 'react';
import * as XLSX from 'xlsx';
import { Link } from '@/i18n/navigation';
import { isReferenceSheet, parseSheet, type CellMatrix, type ParseResult, DEFAULT_IMPORT_LANGUAGE_MAP, specLanguageLabel, type ImportLanguageMap } from '@screen-spec/shared';
import { importExcelMatrix } from '@/lib/actions/excel-import';
import type { ImportReport } from '@/lib/excel/import';
import { useTranslations } from 'next-intl';

export interface DesignOption {
  id: string;
  label: string;
  order: number;
}

type Labels = {
  fileLabel: string;
  sheetLabel: string;
  noSheetsHint: string;
  languageMapLegend: string;
  nameLine1Label: string;
  nameLine2Label: string;
  logicVnLabel: string;
  logicJpLabel: string;
  designLabel: string;
  noDesignOption: string;
  previewSummary: string; // "{sections} sections, {items} items parsed"
  previewWarnings: string; // "{count} warning(s)"
  previewSectionColumn: string;
  previewTypeColumn: string;
  previewNameEnColumn: string;
  previewNameJaColumn: string;
  previewEmptyHint: string;
  importButton: string;
  importing: string;
  resultCreated: string; // "{count} item(s) created"
  resultUpdated: string; // "{count} item(s) updated"
  resultAutoMatched: string; // "{count} auto-matched to the design"
  resultWarningsTitle: string;
  resultSkippedSharedTitle: string;
  resultSkippedSharedItem: string; // "{itemName} -- ... ({sharedSpecCode}) ..."
  goToCurate: string;
};

function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}

// Best-effort: Screen.screenId (an internal numbering scheme) rarely matches a real
// template's sheet-name code verbatim (confirmed against a real 41-sheet workbook during
// Phase 3's measurement) -- this is a starting suggestion, the user can always pick another
// sheet from the dropdown.
function suggestSheetIndex(sheetNames: string[], screenCode: string): number {
  const code = screenCode.trim().toLowerCase();
  if (!code) return 0;
  const idx = sheetNames.findIndex((name) => name.toLowerCase().includes(code) || code.includes(name.toLowerCase()));
  return idx === -1 ? 0 : idx;
}

export function ExcelImportForm({
  projectLanguages,
  screenId,
  screenCode,
  designs,
  curateHref,
  labels,
}: {
  screenId: string;
  projectLanguages: string[];
  screenCode: string;
  designs: DesignOption[];
  curateHref: string;
  labels: Labels;
}) {
  const sortedDesigns = [...designs].sort((a, b) => a.order - b.order);
  const defaultDesignId = sortedDesigns.find((d) => d.order === 0)?.id ?? sortedDesigns[0]?.id ?? null;

  const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState<string | null>(null);
  const [matrix, setMatrix] = useState<CellMatrix | null>(null);
  const [preview, setPreview] = useState<ParseResult | null>(null);
  const [selectedDesignId, setSelectedDesignId] = useState<string | null>(defaultDesignId);
  // Defaults are what the template has always meant, so an unchanged file into an unchanged
  // project behaves exactly as it did before this was declarable.
  const [languages, setLanguages] = useState<ImportLanguageMap>(() => ({
    ...DEFAULT_IMPORT_LANGUAGE_MAP,
    ...Object.fromEntries(
      Object.entries(DEFAULT_IMPORT_LANGUAGE_MAP).map(([field, code]) => [
        field,
        projectLanguages.includes(code) ? code : projectLanguages[0],
      ]),
    ),
  }));
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);

  function resetOutcome() {
    setError(null);
    setReport(null);
  }

  function selectSheet(wb: XLSX.WorkBook, sheetName: string | null) {
    resetOutcome();
    setSelectedSheet(sheetName);
    if (!sheetName) {
      setMatrix(null);
      setPreview(null);
      return;
    }
    const ws = wb.Sheets[sheetName];
    // raw:false renders every cell as its display string -- without it, numeric-looking
    // cells (item/section IDs) come back as JS numbers, which parseSheet's CellMatrix
    // (string[][]) contract doesn't expect (found during Phase 3's real-data dry run).
    const rows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: '' });
    setMatrix(rows);
    setPreview(parseSheet(rows));
  }

  const [fileName, setFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dropT = useTranslations('ExcelImportPage');

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) await loadFile(file);
  }

  async function loadFile(file: File) {
    resetOutcome();
    setFileName(file.name);
    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'array' });
    const screenSheets = wb.SheetNames.filter((name) => !isReferenceSheet(name));
    setWorkbook(wb);
    setSheetNames(screenSheets);
    const suggested = screenSheets[suggestSheetIndex(screenSheets, screenCode)] ?? screenSheets[0] ?? null;
    selectSheet(wb, suggested);
  }

  async function handleImport() {
    if (!matrix) return;
    setImporting(true);
    resetOutcome();
    // Server re-parses the matrix itself rather than trusting this preview's ParseResult --
    // this action is the boundary that actually writes to the database.
    const result = await importExcelMatrix(screenId, selectedDesignId, matrix, languages);
    setImporting(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setReport(result.data);
  }

  return (
    <div className="flex flex-col gap-4">
      {/* A drop zone instead of the bare browser control, which printed "Choose File / No file
          chosen" in the browser's language regardless of the app's, and gave no drop target. */}
      <div className="field">
        {labels.fileLabel}
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void loadFile(file);
          }}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-8 text-center transition-colors duration-150 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent ${
            dragging ? 'border-accent bg-accent-soft' : 'border-line-strong hover:border-accent hover:bg-surface-2'
          }`}
        >
          <svg viewBox="0 0 24 24" aria-hidden className="h-6 w-6 text-ink-faint" fill="none">
            <path d="M12 15V4m0 0L8 8m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {fileName ? (
            <span className="text-sm font-medium text-ink">{fileName}</span>
          ) : (
            <span className="text-sm font-normal text-ink-muted">{dropT('dropHint')}</span>
          )}
          <span className="text-xs font-normal text-ink-faint">{fileName ? dropT('replaceHint') : '.xlsx'}</span>
          <input type="file" accept=".xlsx" onChange={handleFileChange} className="sr-only" />
        </label>
      </div>

      {workbook && (
        <label className="field">
          {labels.sheetLabel}
          {sheetNames.length === 0 ? (
            <p className="text-sm text-warning-text">{labels.noSheetsHint}</p>
          ) : (
            <select value={selectedSheet ?? ''} onChange={(e) => selectSheet(workbook, e.target.value)} className="input">
              {sheetNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </label>
      )}

      {/* Which language each of this file's columns holds. The template's own headers say VN and
          JP; what those mean is a fact about the file, so it is declared here rather than assumed
          from the project. Only languages the project writes in are offered -- the server checks
          the same thing, since a select is not a boundary. */}
      <fieldset className="flex flex-col gap-2 rounded-md border border-line p-3">
        <legend className="px-1 text-xs font-medium text-ink-muted">{labels.languageMapLegend}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              ['nameLine1', labels.nameLine1Label],
              ['nameLine2', labels.nameLine2Label],
              ['logicVn', labels.logicVnLabel],
              ['logicJp', labels.logicJpLabel],
            ] as const
          ).map(([field, label]) => (
            <label key={field} className="field">
              {label}
              <select
                value={languages[field]}
                onChange={(e) => setLanguages((prev) => ({ ...prev, [field]: e.target.value }))}
                className="input"
              >
                {projectLanguages.map((code) => (
                  <option key={code} value={code}>
                    {specLanguageLabel(code)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </fieldset>

      <label className="field">
        {labels.designLabel}
        <select value={selectedDesignId ?? ''} onChange={(e) => setSelectedDesignId(e.target.value || null)} className="input">
          {sortedDesigns.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
          <option value="">{labels.noDesignOption}</option>
        </select>
      </label>

      {preview && (
        <div className="card flex flex-col gap-3 p-4">
          <p className="text-sm text-ink-muted">
            {formatMessage(labels.previewSummary, { sections: preview.sections.length, items: preview.items.length })}
            {preview.warnings.length > 0 && (
              <>
                {' '}
                &middot; <span className="text-warning-text">{formatMessage(labels.previewWarnings, { count: preview.warnings.length })}</span>
              </>
            )}
          </p>

          {preview.items.length === 0 ? (
            <p className="empty-state">{labels.previewEmptyHint}</p>
          ) : (
            <div className="max-h-80 overflow-y-auto rounded-md border border-line">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-surface-2 text-xs text-ink-muted">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">{labels.previewSectionColumn}</th>
                    <th className="px-2 py-1.5 font-medium">{labels.previewTypeColumn}</th>
                    <th className="px-2 py-1.5 font-medium">{labels.previewNameEnColumn}</th>
                    <th className="px-2 py-1.5 font-medium">{labels.previewNameJaColumn}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {preview.items.map((item, i) => (
                    <tr key={i}>
                      <td className="px-2 py-1.5 text-ink-muted">{item.sectionCode ?? '—'}</td>
                      <td className="px-2 py-1.5">
                        <span className="tag tag-neutral">{item.itemType || '—'}</span>
                      </td>
                      <td className="px-2 py-1.5">{item.itemName.en}</td>
                      <td className="px-2 py-1.5 text-ink-muted">{item.itemName.ja}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {matrix && preview && preview.items.length > 0 && (
        <button type="button" disabled={importing} onClick={handleImport} className="btn btn-primary self-start">
          {importing ? labels.importing : labels.importButton}
        </button>
      )}

      {error && <p className="text-sm text-danger-text">{error}</p>}

      {report && (
        <div className="card flex flex-col gap-2 p-4 text-sm">
          <p>{formatMessage(labels.resultCreated, { count: report.createdCount })}</p>
          <p>{formatMessage(labels.resultUpdated, { count: report.updatedCount })}</p>
          <p>{formatMessage(labels.resultAutoMatched, { count: report.autoMatchedCount })}</p>
          {report.warnings.length > 0 && (
            <div>
              <p className="font-medium text-warning-text">{labels.resultWarningsTitle}</p>
              <ul className="list-inside list-disc text-warning-text">
                {report.warnings.slice(0, 10).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {report.skippedSharedLogic.length > 0 && (
            <div>
              <p className="font-medium text-ink-muted">{labels.resultSkippedSharedTitle}</p>
              <ul className="list-inside list-disc text-ink-muted">
                {report.skippedSharedLogic.slice(0, 10).map((s) => (
                  <li key={s.nodeId}>{formatMessage(labels.resultSkippedSharedItem, { itemName: s.itemName, sharedSpecCode: s.sharedSpecCode })}</li>
                ))}
              </ul>
            </div>
          )}
          <Link href={curateHref} className="btn btn-primary self-start">
            {labels.goToCurate}
          </Link>
        </div>
      )}
    </div>
  );
}
