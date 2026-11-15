'use client';

import Image from 'next/image';
import { RowMenu } from '@/components/ui/row-menu';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { DesignSource, DriftReport, UiLocale } from '@screen-spec/shared';
import { getIncomingRefs } from '@/lib/actions/spec-refs';
import { formatIncomingRefsWarning } from '@/lib/spec-ref-warning';
import { deleteDesign, moveDesign, updateDesignLabel } from '@/lib/actions/designs';
import { checkDesignDrift, type DriftSummary } from '@/lib/actions/design-drift';
import { resyncDesign } from '@/lib/actions/design-resync';
import { formatMessage } from '@/lib/format-message';
import { withBasePath } from '@/lib/base-path';
import { formatDateTime } from '@/lib/format-date';
import { mergeDesignRows } from '@/lib/design-row';
import { HtmlReplacePanel, type ReplaceLabels } from '@/components/html-replace-panel';
import { DesignHistoryList } from '@/components/design-history-list';
import type { RevisionListEntry } from '@/lib/design-history/mcp-read';
import { HTML_DEVICE_SCALE } from '@/lib/design-ingest/html/limits';

export interface DesignRow {
  id: string;
  label: string;
  order: number;
  backgroundImage: string;
  source: DesignSource;
  // Stored pixels (CSS px x HTML_DEVICE_SCALE for an html design).
  width: number;
  candidateCount: number;
  anchoredCount: number;
  // False unless the design came from Figma (source figma) and has a snapshot to diff against; also hides "Update from Figma".
  canCheckDrift: boolean;
  lastCheckedAt: string | null;
  driftSummary: DriftSummary | null;
}

type Labels = {
  title: string;
  labelColumn: string;
  candidatesColumn: string;
  anchoredColumn: string;
  renameButton: string;
  saveButton: string;
  cancelButton: string;
  moveUpButton: string;
  moveDownButton: string;
  deleteButton: string;
  deleteConfirm: string; // "{label}" / "{count}" placeholders
  empty: string;
  checkButton: string;
  checkingButton: string;
  closeButton: string;
  badgeNeverChecked: string;
  badgeClean: string; // "{date}"
  badgeDrift: string; // "{count}" / "{date}"
  willGoStaleHeading: string;
  textChangedHeading: string;
  movedHeading: string;
  manualNeedsReviewHeading: string;
  unchangedLabel: string;
  newAreaLabel: string;
  movedDetail: string; // "{percent}"
  textChangedDetail: string; // "{before}" / "{after}"
  previewNote: string;
  resyncButton: string;
  resyncingButton: string;
  resyncConfirmHeading: string;
  resyncConfirmBody: string; // "{count}"
  resyncConfirmButton: string;
  resyncCancelButton: string;
  resyncResultSummary: string; // "{bboxUpdated}" / "{rematched}" / "{stale}"
  sourceHtml: string;
  sourceImage: string;
  downloadHtml: string;
  replaceHtml: string;
  replace: ReplaceLabels;
};

function driftTotal(summary: DriftSummary): number {
  return summary.willGoStale + summary.textChanged + summary.moved + summary.manualNeedsReview;
}

export function DesignManager({
  designs: initialDesigns,
  projectId,
  screenId,
  history,
  restorable,
  canMutate,
  canReplace,
  labels,
}: {
  designs: DesignRow[];
  projectId: string;
  screenId: string;
  // Versions per design id, newest first (design history). Read from the prop, not merged into
  // the row state, so a refresh after a replace shows the new version.
  history: Record<string, RevisionListEntry[]>;
  // Version numbers per design id that "Restore this version" is offered on; decided on the
  // server and empty unless the viewer may replace on this (not approved) screen.
  restorable: Record<string, number[]>;
  // Reviewer role (Phase 4): hides rename/delete/move/check/resync -- the underlying actions
  // are the real gate (requireRole), this only keeps a reviewer from being offered controls
  // that would just fail server-side.
  canMutate: boolean;
  // canMutate and the screen is not approved: the replace route refuses an approved screen.
  canReplace: boolean;
  labels: Labels;
}) {
  const appLocale = useLocale();
  const refsT = useTranslations('SpecRefs');
  const historyT = useTranslations('DesignHistory');
  const locale = useLocale() as UiLocale;
  const [designs, setDesigns] = useState(initialDesigns);
  // Adjust-state-on-prop-change: after an upload the page refreshes and passes new rows; merge
  // them in without resetting the local state (open drift reports, renames in progress) of rows
  // already shown.
  const [seenProp, setSeenProp] = useState(initialDesigns);
  if (seenProp !== initialDesigns) {
    setSeenProp(initialDesigns);
    setDesigns((current) => mergeDesignRows(current, initialDesigns));
  }
  const [editingId, setEditingId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState('');
  // A Set, not a single scalar -- checkDesignDrift is a slow, network-bound action (hits the
  // Figma API), so a shared scalar would let clicking any OTHER row's action re-enable this
  // row's button while its own request is still in flight, opening a window for a duplicate
  // concurrent submission on the same design.
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [driftReports, setDriftReports] = useState<Record<string, DriftReport>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // The row whose "replace from a new HTML file" panel is open (the replace itself targets the screen).
  const [replaceOpenId, setReplaceOpenId] = useState<string | null>(null);
  // The row whose version history is open.
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
  // Which design's expanded panel (if any) is showing the drift report as a resync
  // confirmation step rather than a plain read-only "Check for updates" preview.
  const [pendingResyncId, setPendingResyncId] = useState<string | null>(null);
  const [resyncResults, setResyncResults] = useState<Record<string, { bboxUpdated: number; rematchedToSuggested: number; stale: number }>>({});
  // Cache-busts the background image <img> src after a resync overwrites the file at the
  // same path -- the URL is otherwise unchanged, so the browser would keep showing the old
  // bytes.
  const [imageVersion, setImageVersion] = useState<Record<string, number>>({});

  if (designs.length === 0) {
    return <p className="empty-state">{labels.empty}</p>;
  }

  function setBusy(id: string, busy: boolean) {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function startEditing(design: DesignRow) {
    setEditingId(design.id);
    setLabelDraft(design.label);
  }

  async function saveLabel(id: string) {
    const trimmed = labelDraft.trim();
    if (!trimmed) return;
    setBusy(id, true);
    const result = await updateDesignLabel(id, trimmed);
    setBusy(id, false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setDesigns((prev) => prev.map((d) => (d.id === id ? { ...d, label: trimmed } : d)));
    setEditingId(null);
  }

  async function move(id: string, direction: 'up' | 'down') {
    setBusy(id, true);
    const result = await moveDesign(id, direction);
    setBusy(id, false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setDesigns((prev) => {
      const sorted = [...prev].sort((a, b) => a.order - b.order);
      const idx = sorted.findIndex((d) => d.id === id);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (idx === -1 || swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const a = sorted[idx];
      const b = sorted[swapIdx];
      return prev.map((d) => {
        if (d.id === a.id) return { ...d, order: b.order };
        if (d.id === b.id) return { ...d, order: a.order };
        return d;
      });
    });
  }

  async function remove(design: DesignRow) {
    const incoming = await getIncomingRefs([`design:${design.id}`], locale);
    const base = formatMessage(labels.deleteConfirm, { label: design.label, count: design.anchoredCount });
    const message = incoming.success && incoming.data.length > 0 ? `${base}\n\n${formatIncomingRefsWarning(incoming.data, refsT)}` : base;
    if (!window.confirm(message)) return;
    setBusy(design.id, true);
    const result = await deleteDesign(design.id);
    setBusy(design.id, false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setDesigns((prev) => prev.filter((d) => d.id !== design.id));
    setDriftReports((prev) => {
      const next = { ...prev };
      delete next[design.id];
      return next;
    });
    setResyncResults((prev) => {
      const next = { ...prev };
      delete next[design.id];
      return next;
    });
    if (pendingResyncId === design.id) setPendingResyncId(null);
  }

  async function runDriftCheck(design: DesignRow) {
    setError(null);
    setBusy(design.id, true);
    const result = await checkDesignDrift(design.id);
    setBusy(design.id, false);
    if (result.status === 'error') {
      setError(result.message);
      return;
    }
    setDesigns((prev) =>
      prev.map((d) => (d.id === design.id ? { ...d, lastCheckedAt: result.checkedAt, driftSummary: result.summary } : d)),
    );
    setDriftReports((prev) => ({ ...prev, [design.id]: result.report }));
    setPendingResyncId(null);
    setExpandedId(design.id);
  }

  // "Update from Figma" always runs a fresh check first (reusing checkDesignDrift) so the
  // confirm step shows what's about to change, then waits for the user's confirm/cancel.
  async function startResync(design: DesignRow) {
    setError(null);
    setBusy(design.id, true);
    const result = await checkDesignDrift(design.id);
    setBusy(design.id, false);
    if (result.status === 'error') {
      setError(result.message);
      return;
    }
    setDesigns((prev) =>
      prev.map((d) => (d.id === design.id ? { ...d, lastCheckedAt: result.checkedAt, driftSummary: result.summary } : d)),
    );
    setDriftReports((prev) => ({ ...prev, [design.id]: result.report }));
    setExpandedId(design.id);
    setPendingResyncId(design.id);
  }

  function cancelResync() {
    setPendingResyncId(null);
    setExpandedId(null);
  }

  async function confirmResync(design: DesignRow) {
    setBusy(design.id, true);
    setError(null);
    const result = await resyncDesign(design.id);
    setBusy(design.id, false);
    if (result.status === 'error') {
      setError(result.message);
      return;
    }
    setDesigns((prev) =>
      prev.map((d) =>
        d.id === design.id ? { ...d, candidateCount: result.candidateCount, lastCheckedAt: result.checkedAt, driftSummary: null } : d,
      ),
    );
    setResyncResults((prev) => ({
      ...prev,
      [design.id]: { bboxUpdated: result.bboxUpdated, rematchedToSuggested: result.rematchedToSuggested, stale: result.stale },
    }));
    setImageVersion((prev) => ({ ...prev, [design.id]: Date.now() }));
    setPendingResyncId(null);
    setExpandedId(null);
    setDriftReports((prev) => {
      const next = { ...prev };
      delete next[design.id];
      return next;
    });
  }

  function driftBadge(design: DesignRow): string {
    if (!design.lastCheckedAt) return labels.badgeNeverChecked;
    const date = formatDateTime(design.lastCheckedAt, appLocale);
    const total = design.driftSummary ? driftTotal(design.driftSummary) : 0;
    return total === 0 ? formatMessage(labels.badgeClean, { date }) : formatMessage(labels.badgeDrift, { count: total, date });
  }

  const sortedDesigns = [...designs].sort((a, b) => a.order - b.order);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">{labels.title}</p>
      {error && <p className="text-sm text-danger-text">{error}</p>}
      <ul className="list">
        {sortedDesigns.map((design, index) => {
          const report = driftReports[design.id];
          const expanded = expandedId === design.id && report;
          const resyncResult = resyncResults[design.id];
          const version = imageVersion[design.id];
          const backgroundImage = withBasePath(design.backgroundImage);
          const imageSrc = version ? `${backgroundImage}?v=${version}` : backgroundImage;
          return (
            <li key={design.id} className="flex flex-col gap-2.5 px-3 py-3 text-sm">
              <div className="flex min-w-0 items-center gap-3">
                <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded border border-line bg-surface-2">
                  <Image src={imageSrc} alt="" fill unoptimized className="object-cover" />
                </div>

                <div className="min-w-0 flex-1">
                  {editingId === design.id ? (
                    <div className="flex items-center gap-2">
                      <input
                        autoFocus
                        value={labelDraft}
                        onChange={(e) => setLabelDraft(e.target.value)}
                        className="input input-sm min-w-0 flex-1"
                      />
                      <button
                        type="button"
                        disabled={busyIds.has(design.id)}
                        onClick={() => saveLabel(design.id)}
                        className="btn btn-sm btn-primary shrink-0"
                      >
                        {labels.saveButton}
                      </button>
                      <button type="button" onClick={() => setEditingId(null)} className="btn btn-sm btn-ghost shrink-0">
                        {labels.cancelButton}
                      </button>
                    </div>
                  ) : canMutate ? (
                    <button
                      type="button"
                      onClick={() => startEditing(design)}
                      // `block w-full text-left`, not just `truncate`. A <button> is
                      // inline-block, so `width: auto` resolves to max-content and `truncate`
                      // has nothing to clip against -- the button simply grew to fit the
                      // label. Figma design names run to 60+ characters ("[Ad_CL_003] Candidate
                      // detail_Accept Naitei-Profile/Basic Information"), so at 390px this one
                      // element was dragging the document out to a 691px scroll width. The <p>
                      // branch below never had the bug because <p> is already a block.
                      // `text-left` restores the alignment a button would otherwise centre.
                      className="link block w-full truncate text-left font-medium text-ink hover:text-accent-text"
                    >
                      {design.label}
                    </button>
                  ) : (
                    <p className="truncate font-medium text-ink">{design.label}</p>
                  )}
                  <p className="text-xs text-ink-muted">
                    {design.source !== 'figma' && (
                      <>
                        <span className="tag tag-neutral">{design.source === 'html' ? labels.sourceHtml : labels.sourceImage}</span>{' '}
                      </>
                    )}
                    {labels.candidatesColumn}: <span className="tabular-nums">{design.candidateCount}</span> &middot;{' '}
                    {labels.anchoredColumn}: <span className="tabular-nums">{design.anchoredCount}</span>
                  </p>
                  {design.canCheckDrift && <p className="text-xs text-ink-faint">{driftBadge(design)}</p>}
                  {resyncResult && (
                    <p className="text-xs text-accent-text">
                      {formatMessage(labels.resyncResultSummary, {
                        bboxUpdated: resyncResult.bboxUpdated,
                        rematched: resyncResult.rematchedToSuggested,
                        stale: resyncResult.stale,
                      })}
                    </p>
                  )}
                </div>

                {/* One visible action -- the one this page exists for -- and the rest in the row
                    menu. Six buttons on every row (check, update, up, down, rename, delete) made
                    the list read as a toolbar. Delete keeps its own confirm dialog, which also
                    lists the spec items that link to this design. */}
                {history[design.id] && (
                  <button
                    type="button"
                    onClick={() => setHistoryOpenId(historyOpenId === design.id ? null : design.id)}
                    aria-expanded={historyOpenId === design.id}
                    className="btn btn-sm btn-ghost shrink-0"
                  >
                    {historyT('historyButton', { count: history[design.id].length })}
                  </button>
                )}
                {design.source === 'html' && (
                  // A plain link to the stored file; the route sends it as an attachment.
                  <a href={withBasePath(`/api/screens/${screenId}/designs/${design.id}/html`)} download className="btn btn-sm btn-ghost shrink-0">
                    {labels.downloadHtml}
                  </a>
                )}
                {design.source === 'html' && canReplace && (
                  <button
                    type="button"
                    onClick={() => setReplaceOpenId(replaceOpenId === design.id ? null : design.id)}
                    aria-expanded={replaceOpenId === design.id}
                    className="btn btn-sm btn-outline shrink-0"
                  >
                    {labels.replaceHtml}
                  </button>
                )}
                {canMutate && (
                  <div className="flex shrink-0 items-center gap-1">
                    {design.canCheckDrift && (
                      <button type="button" disabled={busyIds.has(design.id)} onClick={() => startResync(design)} className="btn btn-sm btn-outline">
                        {busyIds.has(design.id) ? labels.resyncingButton : labels.resyncButton}
                      </button>
                    )}
                    <RowMenu
                      disabled={busyIds.has(design.id)}
                      items={[
                        design.canCheckDrift && { label: labels.checkButton, onSelect: () => void runDriftCheck(design) },
                        editingId !== design.id && { label: labels.renameButton, onSelect: () => startEditing(design) },
                        index > 0 && { label: labels.moveUpButton, onSelect: () => void move(design.id, 'up') },
                        index < sortedDesigns.length - 1 && { label: labels.moveDownButton, onSelect: () => void move(design.id, 'down') },
                        { label: labels.deleteButton, tone: 'danger', onSelect: () => void remove(design) },
                      ]}
                    />
                  </div>
                )}
              </div>

              {historyOpenId === design.id && history[design.id] && (
                <DesignHistoryList
                  compareHref={`/projects/${projectId}/screens/${screenId}/designs/${design.id}/compare`}
                  entries={history[design.id]}
                  screenId={screenId}
                  designId={design.id}
                  restorable={restorable[design.id] ?? []}
                  replaceLabels={labels.replace}
                />
              )}

              {replaceOpenId === design.id && (
                <HtmlReplacePanel
                  screenId={screenId}
                  initialWidth={Math.round(design.width / HTML_DEVICE_SCALE)}
                  labels={labels.replace}
                  onClose={() => setReplaceOpenId(null)}
                />
              )}

              {expanded && (
                <div className="flex flex-col gap-2 rounded border border-line bg-surface-2 p-3 text-xs">
                  {pendingResyncId === design.id ? (
                    <div>
                      <p className="font-medium">{labels.resyncConfirmHeading}</p>
                      <p className="text-warning-text">
                        {formatMessage(labels.resyncConfirmBody, { count: report.willGoStale.length + report.manualNeedsReview.length })}
                      </p>
                    </div>
                  ) : (
                    <p className="font-medium text-ink-muted">{labels.previewNote}</p>
                  )}

                  {report.willGoStale.length > 0 && (
                    <div>
                      <p className="font-medium">
                        {labels.willGoStaleHeading} ({report.willGoStale.length})
                      </p>
                      <ul className="list-inside list-disc">
                        {report.willGoStale.map((f) => (
                          <li key={f.nodeId}>{f.itemLabel}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {report.textChanged.length > 0 && (
                    <div>
                      <p className="font-medium">
                        {labels.textChangedHeading} ({report.textChanged.length})
                      </p>
                      <ul className="list-inside list-disc">
                        {report.textChanged.map((f) => (
                          <li key={f.nodeId}>
                            {f.itemLabel}: {formatMessage(labels.textChangedDetail, { before: f.textBefore ?? '', after: f.textAfter ?? '' })}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {report.moved.length > 0 && (
                    <div>
                      <p className="font-medium">
                        {labels.movedHeading} ({report.moved.length})
                      </p>
                      <ul className="list-inside list-disc">
                        {report.moved.map((f) => (
                          <li key={f.nodeId}>
                            {f.itemLabel}: {formatMessage(labels.movedDetail, { percent: Math.round((f.maxDelta ?? 0) * 100) })}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {report.manualNeedsReview.length > 0 && (
                    <div>
                      <p className="font-medium">
                        {labels.manualNeedsReviewHeading} ({report.manualNeedsReview.length})
                      </p>
                      <ul className="list-inside list-disc">
                        {report.manualNeedsReview.map((f) => (
                          <li key={f.nodeId}>{f.itemLabel}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <p className="text-ink-muted">
                    {labels.unchangedLabel}: <span className="tabular-nums">{report.unchangedCount}</span> &middot;{' '}
                    {labels.newAreaLabel}: <span className="tabular-nums">{report.newAreaCount}</span>
                  </p>

                  {pendingResyncId === design.id ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyIds.has(design.id)}
                        onClick={() => confirmResync(design)}
                        className="btn btn-sm btn-primary"
                      >
                        {busyIds.has(design.id) ? labels.resyncingButton : labels.resyncConfirmButton}
                      </button>
                      <button type="button" onClick={cancelResync} className="btn btn-sm btn-ghost">
                        {labels.resyncCancelButton}
                      </button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setExpandedId(null)} className="btn btn-sm btn-ghost self-start">
                      {labels.closeButton}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
