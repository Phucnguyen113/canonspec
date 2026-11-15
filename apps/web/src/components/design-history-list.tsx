// The versions of one design (spec §4 "Lịch sử (n)"), newest first: number, what made it, who,
// when, the replace note, and "Approved <date>" on a version an approval pinned. Each version
// links to the compare page against the newest one (the newest against the one before it).
// An HTML design's older versions the server marked restorable get "Restore this version": a dry
// run shows what it would do (the replace summary), Apply sends that run's sourceHash back.
// Rendered inside DesignManager's row; a design with no version recorded yet shows its one
// synthetic "current" entry, with nothing to compare.
'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { ReplaceSummaryView, type ReplaceLabels, type ReplaceSummary } from '@/components/html-replace-panel';
import { postDesignJson, uploadErrorText } from '@/lib/design-upload-client';
import { formatMessage } from '@/lib/format-message';
import { formatDate, formatDateTime } from '@/lib/format-date';
import type { RevisionListEntry } from '@/lib/design-history/mcp-read';

export function DesignHistoryList({
  compareHref,
  entries,
  screenId,
  designId,
  restorable,
  replaceLabels,
}: {
  compareHref: string;
  entries: RevisionListEntry[];
  screenId: string;
  designId: string;
  /** Version numbers offered "Restore this version" (decided on the server). */
  restorable: number[];
  replaceLabels: ReplaceLabels;
}) {
  const t = useTranslations('DesignHistory');
  const locale = useLocale();
  const [restoring, setRestoring] = useState<number | null>(null);
  const numbers = entries.flatMap((e) => (e.number === null ? [] : [e.number]));
  const newest = numbers[0];

  function kindLabel(entry: RevisionListEntry): string {
    if (entry.via === 'backfill') return t('kind.backfill');
    switch (entry.kind) {
      case 'created':
        return t('kind.created');
      case 'replaced':
        return t('kind.replaced');
      case 'resynced':
        return t('kind.resynced');
      case 'reverted':
        return t('kind.reverted', { from: entry.revertedFrom ?? '?' });
      default:
        return entry.kind;
    }
  }

  function pairFor(number: number): { from: number; to: number } | null {
    if (number !== newest) return { from: number, to: newest };
    const previous = numbers[1];
    return previous === undefined ? null : { from: previous, to: number };
  }

  return (
    <div className="flex flex-col gap-2 rounded border border-line bg-surface-2 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{t('historyTitle')}</p>
        {numbers.length > 1 && (
          <Link href={compareHref} className="link">
            {t('compareTwo')}
          </Link>
        )}
      </div>
      <ul className="flex flex-col gap-1.5">
        {entries.map((entry) => {
          const pair = entry.number === null ? null : pairFor(entry.number);
          const canRestore = entry.number !== null && restorable.includes(entry.number);
          const via = entry.via === 'agent' || entry.via === 'plugin' ? t(`via.${entry.via}`) : null;
          return (
            <li key={entry.number ?? 'current'} className="flex flex-col gap-0.5 border-t border-line pt-1.5 first:border-t-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-ink">{entry.number === null ? t('current') : t('version', { number: entry.number })}</span>
                {entry.number !== null && <span className="text-ink-muted">{kindLabel(entry)}</span>}
                {entry.pinnedAt && <span className="tag tag-positive">{t('approvedTag', { date: formatDate(entry.pinnedAt, locale) })}</span>}
                {canRestore && restoring !== entry.number && (
                  <button type="button" onClick={() => setRestoring(entry.number)} className="btn btn-sm btn-outline ml-auto">
                    {t('restore')}
                  </button>
                )}
                {pair && (
                  <Link href={`${compareHref}?from=${pair.from}&to=${pair.to}`} className={canRestore ? 'link' : 'link ml-auto'}>
                    {t('compare')}
                  </Link>
                )}
              </div>
              <p className="text-ink-faint">
                {formatDateTime(entry.createdAt, locale)}
                {entry.actorName && <> &middot; {t('byActor', { name: entry.actorName })}</>}
                {via && <> &middot; {via}</>}
              </p>
              {entry.note && <p className="whitespace-pre-line text-ink-muted">“{entry.note}”</p>}
              {entry.number !== null && restoring === entry.number && (
                <RestorePanel screenId={screenId} designId={designId} number={entry.number} labels={replaceLabels} onClose={() => setRestoring(null)} />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Previews the restore of one version as soon as it opens (a dry run), then applies it. */
function RestorePanel({ screenId, designId, number, labels, onClose }: { screenId: string; designId: string; number: number; labels: ReplaceLabels; onClose: () => void }) {
  const t = useTranslations('DesignHistory');
  const locale = useLocale();
  const router = useRouter();
  const [phase, setPhase] = useState<'idle' | 'previewing' | 'applying'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ReplaceSummary | null>(null);
  const [applied, setApplied] = useState(false);
  const busy = phase !== 'idle';
  const previewed = useRef(false);

  async function run(dryRun: boolean) {
    if (busy) return;
    setError(null);
    setPhase(dryRun ? 'previewing' : 'applying');
    const sourceHash = summary?.sourceHash;
    const res = await postDesignJson(`/api/screens/${screenId}/designs/${designId}/revisions/${number}/restore`, {
      locale,
      ...(dryRun ? { dryRun: true } : sourceHash ? { expectedSourceHash: sourceHash } : {}),
    });
    setPhase('idle');
    if (res.status === 200 && Array.isArray(res.body?.designs)) {
      setSummary(res.body as unknown as ReplaceSummary);
      if (!dryRun) {
        setApplied(true);
        router.refresh();
      }
    } else if (res.body?.code === 'source_changed') {
      setError(labels.errorSourceChanged);
    } else if (typeof res.body?.code === 'string' && RESTORE_REFUSALS.includes(res.body.code)) {
      setError(t(`restoreRefusal.${res.body.code}` as 'restoreRefusal.revision_not_restorable'));
    } else {
      setError(uploadErrorText(res, labels, formatMessage));
    }
  }

  // The preview starts when the panel opens; the ref keeps a StrictMode remount from sending (and
  // charging) a second dry run.
  useEffect(() => {
    if (previewed.current) return;
    previewed.current = true;
    void run(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="mt-1 flex flex-col gap-2 rounded border border-line bg-surface p-2">
      <p className="font-medium">{t('restoreTitle', { number })}</p>
      <div aria-live="polite" className="flex flex-col gap-2">
        {phase === 'previewing' && <p className="text-ink-muted">{labels.previewing}</p>}
        {error && <p className="whitespace-pre-line rounded-lg bg-danger-soft p-3 text-danger-text">{error}</p>}
        {summary && <ReplaceSummaryView summary={summary} applied={applied} labels={labels} />}
      </div>
      <div className="flex gap-2">
        {summary && !applied && (
          <button type="button" onClick={() => void run(false)} disabled={busy} className="btn btn-sm btn-primary">
            {phase === 'applying' ? labels.applying : t('restoreApply')}
          </button>
        )}
        <button type="button" onClick={onClose} className="btn btn-sm btn-ghost">
          {labels.cancel}
        </button>
      </div>
    </div>
  );
}

const RESTORE_REFUSALS = ['revision_not_restorable', 'revision_is_current', 'source_missing', 'revision_not_found', 'not_html'];
