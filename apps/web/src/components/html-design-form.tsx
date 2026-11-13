'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Link } from '@/i18n/navigation';
import { HTML_DEVICE_SCALE, HTML_WIDTH_MAX, HTML_WIDTH_MIN } from '@/lib/design-ingest/html/limits';
import { formatMessage } from '@/lib/format-message';
import { postDesignForm, uploadErrorText, type UploadLabels } from '@/lib/design-upload-client';

type Labels = UploadLabels & {
  fileLabel: string;
  fileHint: string;
  widthLabel: string;
  widthDesktop: string;
  widthMobile: string;
  widthCustom: string;
  widthCustomLabel: string;
  widthInvalid: string;
  analyze: string;
  analyzing: string;
  foundHeading: string; // "{count}"
  wholePageNote: string;
  sectionWidth: string; // "{width}"
  sectionDefaultWidth: string; // "{width}"
  noneSelected: string;
  warningsHeading: string;
  create: string;
  creating: string;
  violationsHeading: string;
  violationLine: string; // "{line}"
  createdHeading: string;
  candidates: string; // "{count}"
  noSuggestions: string;
  goToCurate: string;
};

type Section = { index: number; label: string; width: number | null };
type Violation = { rule: string; line: number | null; detail: string };
type Created = { id: string; label: string; width: number; height: number; candidateCount: number };

// The width bounds live in html/limits.ts (a plain constants module, safe in the client bundle);
// the server checks again.
const WIDTH_MIN = HTML_WIDTH_MIN;
const WIDTH_MAX = HTML_WIDTH_MAX;

export function HtmlDesignForm({ screenId, curateHref, labels }: { screenId: string; curateHref: string; labels: Labels }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preset, setPreset] = useState<'1440' | '390' | 'custom'>('1440');
  const [custom, setCustom] = useState('1440');
  const [phase, setPhase] = useState<'idle' | 'analyzing' | 'creating'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [violations, setViolations] = useState<Violation[] | null>(null);
  const [analysis, setAnalysis] = useState<{ sections: Section[]; wholePage: boolean; warnings: string[] } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [created, setCreated] = useState<{ designs: Created[]; warnings: string[] } | null>(null);

  const width = preset === 'custom' ? Number(custom) : Number(preset);
  const widthValid = Number.isInteger(width) && width >= WIDTH_MIN && width <= WIDTH_MAX;
  const busy = phase !== 'idle';

  function resetResults() {
    setError(null);
    setViolations(null);
    setAnalysis(null);
    setCreated(null);
    setSelected(new Set());
  }

  async function analyze() {
    if (!file || busy) return;
    resetResults();
    setPhase('analyzing');
    const form = new FormData();
    form.set('file', file);
    const res = await postDesignForm(`/api/screens/${screenId}/designs/html/analyze`, form);
    setPhase('idle');
    if (res.status === 200 && Array.isArray(res.body?.sections)) {
      const sections = res.body.sections as Section[];
      setAnalysis({ sections, wholePage: res.body.wholePage === true, warnings: Array.isArray(res.body.warnings) ? (res.body.warnings as string[]) : [] });
      setSelected(new Set(sections.map((s) => s.index)));
    } else if (res.status === 422 && Array.isArray(res.body?.violations)) {
      setViolations(res.body.violations as Violation[]);
    } else {
      setError(uploadErrorText(res, labels, formatMessage));
    }
  }

  async function create() {
    // The phase check is the double-submit guard: the button is disabled too, but a fast second
    // click can land before React re-renders.
    if (!file || !analysis || busy || !widthValid || selected.size === 0) return;
    setError(null);
    setPhase('creating');
    const form = new FormData();
    form.set('file', file);
    form.set('width', String(width));
    form.set('sections', JSON.stringify([...selected].sort((a, b) => a - b)));
    const res = await postDesignForm(`/api/screens/${screenId}/designs/html`, form);
    setPhase('idle');
    if (res.status === 200 && Array.isArray(res.body?.designs)) {
      setCreated({ designs: res.body.designs as Created[], warnings: Array.isArray(res.body.warnings) ? (res.body.warnings as string[]) : [] });
      setAnalysis(null);
      router.refresh();
    } else if (res.status === 422 && Array.isArray(res.body?.details) && res.body.details.length > 0) {
      // The server re-runs every check; a file that passed analysis can still be refused (or
      // fail to render) -- show its own explanation, one line per detail.
      setError([uploadErrorText(res, labels, formatMessage), ...(res.body.details as string[])].join('\n'));
    } else {
      setError(uploadErrorText(res, labels, formatMessage));
    }
  }

  function toggle(index: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  return (
    <div className="card flex flex-col gap-4 p-5">
      <label className="field">
        {labels.fileLabel}
        <input
          type="file"
          accept=".html,.htm,text/html"
          disabled={busy}
          className="input"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            resetResults();
          }}
        />
        <span className="text-xs text-ink-faint">{labels.fileHint}</span>
      </label>

      <fieldset className="flex flex-wrap items-center gap-3">
        <legend className="mb-1 text-sm text-ink-muted">{labels.widthLabel}</legend>
        {(
          [
            ['1440', labels.widthDesktop],
            ['390', labels.widthMobile],
            ['custom', labels.widthCustom],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="flex items-center gap-1 text-sm">
            <input type="radio" name={`html-width-${screenId}`} checked={preset === value} disabled={busy} onChange={() => setPreset(value)} />
            {text}
          </label>
        ))}
        {preset === 'custom' && (
          <label className="flex items-center gap-2 text-sm">
            <span className="sr-only">{labels.widthCustomLabel}</span>
            <input
              type="number"
              min={WIDTH_MIN}
              max={WIDTH_MAX}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              disabled={busy}
              aria-label={labels.widthCustomLabel}
              aria-invalid={!widthValid}
              className="input input-sm w-28"
            />
            <span className="text-xs text-ink-faint">{labels.widthCustomLabel}</span>
          </label>
        )}
      </fieldset>
      {!widthValid && <p className="text-xs text-danger-text">{labels.widthInvalid}</p>}

      <button type="button" onClick={() => void analyze()} disabled={!file || busy} className="btn btn-outline self-start">
        {phase === 'analyzing' ? labels.analyzing : labels.analyze}
      </button>

      <div aria-live="polite" className="flex flex-col gap-3">
        {error && <p className="whitespace-pre-line rounded-lg bg-danger-soft p-3 text-sm text-danger-text">{error}</p>}

        {violations && (
          <div className="rounded-lg bg-danger-soft p-3 text-sm text-danger-text">
            <p className="font-medium">{labels.violationsHeading}</p>
            <ul className="mt-2 flex flex-col gap-2">
              {violations.map((v, i) => (
                <li key={i}>
                  {v.line !== null && <span className="tabular-nums font-medium">{formatMessage(labels.violationLine, { line: v.line })}: </span>}
                  {v.detail} <span className="font-mono text-xs opacity-70">{v.rule}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {analysis && (
          <>
            <p className="text-sm font-medium">{formatMessage(labels.foundHeading, { count: analysis.sections.length })}</p>
            {analysis.wholePage && <p className="text-xs text-ink-muted">{labels.wholePageNote}</p>}
            <ul className="flex flex-col gap-1">
              {analysis.sections.map((s) => (
                <li key={s.index}>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={selected.has(s.index)} onChange={() => toggle(s.index)} />
                    <span className="min-w-0 truncate">{s.label || '—'}</span>
                    <span className="shrink-0 text-xs tabular-nums text-ink-faint">
                      {s.width !== null ? formatMessage(labels.sectionWidth, { width: s.width }) : formatMessage(labels.sectionDefaultWidth, { width: widthValid ? width : '?' })}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {analysis.warnings.length > 0 && <WarningList heading={labels.warningsHeading} items={analysis.warnings} />}
            {selected.size === 0 && <p className="text-xs text-ink-muted">{labels.noneSelected}</p>}
            <button type="button" onClick={() => void create()} disabled={busy || !widthValid || selected.size === 0} className="btn btn-primary self-start">
              {phase === 'creating' ? labels.creating : labels.create}
            </button>
          </>
        )}

        {created && (
          <>
            <p className="text-sm font-medium text-positive-text">{labels.createdHeading}</p>
            <ul className="flex flex-col gap-2">
              {created.designs.map((d) => (
                <li key={d.id} className="text-sm">
                  <span className="font-medium">{d.label}</span>{' '}
                  <span className="text-xs tabular-nums text-ink-muted">
                    {/* Stored at HTML_DEVICE_SCALE; shown in CSS px like the widths above. */}
                    {Math.round(d.width / HTML_DEVICE_SCALE)}×{Math.round(d.height / HTML_DEVICE_SCALE)}px &middot; {formatMessage(labels.candidates, { count: d.candidateCount })}
                  </span>
                  {d.candidateCount === 0 && <p className="mt-1 rounded bg-warning-soft p-2 text-xs text-warning-text">{labels.noSuggestions}</p>}
                </li>
              ))}
            </ul>
            {created.warnings.length > 0 && <WarningList heading={labels.warningsHeading} items={created.warnings} />}
            <Link href={curateHref} className="link text-sm">
              {labels.goToCurate}
            </Link>
          </>
        )}
      </div>
    </div>
  );
}

function WarningList({ heading, items }: { heading: string; items: string[] }) {
  return (
    <div className="rounded bg-warning-soft p-2 text-xs text-warning-text">
      <p className="font-medium">{heading}</p>
      <ul className="mt-1 list-disc pl-4">
        {items.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </div>
  );
}
