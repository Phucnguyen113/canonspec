'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { HtmlWidthField, parseWidth, presetFor, type WidthLabels, type WidthPreset } from '@/components/html-width-field';
import { formatMessage } from '@/lib/format-message';
import { postDesignForm, uploadErrorText, type UploadLabels } from '@/lib/design-upload-client';
import { summarizeReplace, type ReplaceReport } from '@/lib/html-replace-summary';

export type ReplaceLabels = UploadLabels &
  WidthLabels & {
    fileLabel: string;
    preview: string;
    previewing: string;
    apply: string;
    applying: string;
    cancel: string;
    replacedLine: string; // "{labels}"
    createdLine: string; // "{labels}"
    replacedDoneLine: string; // "{labels}"
    createdDoneLine: string; // "{labels}"
    untouchedLine: string; // "{labels}"
    keptLine: string; // "{count}"
    upgradedLine: string; // "{count}"
    staleLine: string; // "{count}"
    rematchedLine: string; // "{count}"
    anchoredLine: string; // "{count}"
    demotedHeading: string; // "{count}"
    demotedLine: string; // "{name}" / "{before}" / "{after}"
    movedLine: string; // "{name}"
    demotedHint: string;
    errorSourceChanged: string;
    nothingToReview: string;
    pendingReviewLine: string; // "{count}"
    appliedHeading: string;
    warningsHeading: string;
  };

export type ReplaceSummary = ReplaceReport & {
  designs: { id: string; label: string; action: 'replaced' | 'created' }[];
  untouched: { id: string; label: string }[];
  names: Record<string, string>;
  warnings: string[];
  sourceHash?: string | null;
  /** Anchors on the touched designs still suggested or stale after the operation. */
  pendingReview?: number;
};

/** "Replace from a new HTML file" for one screen: pick a file, preview what it would do (a dry
 * run), apply. The server matches sections to designs by label, so nothing is preselected; the
 * width starts at the clicked design's own. */
export function HtmlReplacePanel({
  screenId,
  initialWidth,
  labels,
  onClose,
}: {
  screenId: string;
  /** The clicked design's width in CSS px. */
  initialWidth: number;
  labels: ReplaceLabels;
  onClose: () => void;
}) {
  const router = useRouter();
  const locale = useLocale();
  const [file, setFile] = useState<File | null>(null);
  const [preset, setPreset] = useState<WidthPreset>(presetFor(initialWidth).preset);
  const [custom, setCustom] = useState(presetFor(initialWidth).custom);
  const [phase, setPhase] = useState<'idle' | 'previewing' | 'applying'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ReplaceSummary | null>(null);
  const [applied, setApplied] = useState(false);

  const { width, valid } = parseWidth(preset, custom);
  const busy = phase !== 'idle';

  async function run(dryRun: boolean) {
    // The phase check is the double-submit guard (the buttons are disabled too).
    if (!file || busy || !valid) return;
    setError(null);
    setPhase(dryRun ? 'previewing' : 'applying');
    const form = new FormData();
    form.set('file', file);
    form.set('width', String(width));
    form.set('locale', locale);
    if (dryRun) form.set('dryRun', '1');
    else if (summary?.sourceHash) form.set('expectedSourceHash', summary.sourceHash);
    const res = await postDesignForm(`/api/screens/${screenId}/designs/html/replace`, form);
    setPhase('idle');
    if (res.status === 200 && Array.isArray(res.body?.designs)) {
      setSummary(res.body as unknown as ReplaceSummary);
      if (!dryRun) {
        setApplied(true);
        router.refresh();
      }
    } else if (res.body?.code === 'source_changed') {
      // The server's sentence tells an agent to call get_design_html; a person reloads instead.
      setError(labels.errorSourceChanged);
    } else {
      // The server re-runs every check; its own explanation (with details, one per line) says what to fix.
      const details = Array.isArray(res.body?.details) ? (res.body.details as string[]) : [];
      setError([uploadErrorText(res, labels, formatMessage), ...details].join('\n'));
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded border border-line bg-surface-2 p-3 text-xs">
      <label className="field">
        {labels.fileLabel}
        <input
          type="file"
          accept=".html,.htm,text/html"
          disabled={busy}
          className="input"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setSummary(null);
            setApplied(false);
            setError(null);
          }}
        />
      </label>
      <HtmlWidthField
        name={`html-replace-width-${screenId}`}
        preset={preset}
        custom={custom}
        onPreset={(p) => {
          setPreset(p);
          setSummary(null);
        }}
        onCustom={(c) => {
          setCustom(c);
          setSummary(null);
        }}
        disabled={busy}
        valid={valid}
        labels={labels}
      />

      <div aria-live="polite" className="flex flex-col gap-2">
        {error && <p className="whitespace-pre-line rounded-lg bg-danger-soft p-3 text-danger-text">{error}</p>}
        {summary && <ReplaceSummaryView summary={summary} applied={applied} labels={labels} />}
      </div>

      <div className="flex gap-2">
        {!applied && (
          <button type="button" onClick={() => void run(true)} disabled={!file || busy || !valid} className={summary ? 'btn btn-sm btn-outline' : 'btn btn-sm btn-primary'}>
            {phase === 'previewing' ? labels.previewing : labels.preview}
          </button>
        )}
        {summary && !applied && (
          <button type="button" onClick={() => void run(false)} disabled={busy || !valid} className="btn btn-sm btn-primary">
            {phase === 'applying' ? labels.applying : labels.apply}
          </button>
        )}
        <button type="button" onClick={onClose} className="btn btn-sm btn-ghost">
          {labels.cancel}
        </button>
      </div>
    </div>
  );
}

/** What a replace (or restore), previewed or done, did to the screen's designs and anchors. */
export function ReplaceSummaryView({ summary, applied, labels }: { summary: ReplaceSummary; applied: boolean; labels: ReplaceLabels }) {
  const counts = summarizeReplace(summary, summary.pendingReview ?? 0);
  const named = (action: 'replaced' | 'created') => summary.designs.filter((d) => d.action === action).map((d) => d.label).join(', ');
  return (
    <div className="flex flex-col gap-1">
      {applied && <p className="font-medium text-positive-text">{labels.appliedHeading}</p>}
      {named('replaced') && <p>{formatMessage(applied ? labels.replacedDoneLine : labels.replacedLine, { labels: named('replaced') })}</p>}
      {named('created') && <p>{formatMessage(applied ? labels.createdDoneLine : labels.createdLine, { labels: named('created') })}</p>}
      {summary.untouched.length > 0 && (
        <p className="text-ink-muted">{formatMessage(labels.untouchedLine, { labels: summary.untouched.map((d) => d.label).join(', ') })}</p>
      )}
      <p className="text-ink-muted">{formatMessage(labels.keptLine, { count: counts.kept })}</p>
      {counts.upgradedConfirmed > 0 && <p className="text-ink-muted">{formatMessage(labels.upgradedLine, { count: counts.upgradedConfirmed })}</p>}
      {counts.stale > 0 && <p className="text-warning-text">{formatMessage(labels.staleLine, { count: counts.stale })}</p>}
      {counts.rematched > 0 && <p className="text-warning-text">{formatMessage(labels.rematchedLine, { count: counts.rematched })}</p>}
      {counts.anchored > 0 && <p className="text-warning-text">{formatMessage(labels.anchoredLine, { count: counts.anchored })}</p>}
      {counts.review.length > 0 && (
        <div className="rounded bg-warning-soft p-2 text-warning-text">
          <p className="font-medium">{formatMessage(labels.demotedHeading, { count: counts.review.length })}</p>
          <ul className="mt-1 list-disc pl-4">
            {counts.review.map((d) => {
              const name = summary.names[d.nodeId] ?? d.nodeId;
              return (
                <li key={d.nodeId}>
                  {d.before !== undefined && d.after !== undefined
                    ? formatMessage(labels.demotedLine, { name, before: d.before, after: d.after })
                    : formatMessage(labels.movedLine, { name })}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {counts.needsReview ? <p className="text-ink-muted">{labels.demotedHint}</p> : counts.pendingReview === 0 && <p className="text-ink-muted">{labels.nothingToReview}</p>}
      {counts.pendingReview > 0 && <p className="text-ink-muted">{formatMessage(labels.pendingReviewLine, { count: counts.pendingReview })}</p>}
      {summary.warnings.length > 0 && (
        <div className="rounded bg-warning-soft p-2 text-warning-text">
          <p className="font-medium">{labels.warningsHeading}</p>
          <ul className="mt-1 list-disc pl-4">
            {summary.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
