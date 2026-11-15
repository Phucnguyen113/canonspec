// The versions of one design (spec §4 "Lịch sử (n)"), newest first: number, what made it, who,
// when, the replace note, and "Approved <date>" on a version an approval pinned. Each version
// links to the compare page against the newest one (the newest against the one before it).
// Rendered inside DesignManager's row; a design with no version recorded yet shows its one
// synthetic "current" entry, with nothing to compare.
import { useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { formatDate, formatDateTime } from '@/lib/format-date';
import type { RevisionListEntry } from '@/lib/design-history/mcp-read';

export function DesignHistoryList({ compareHref, entries }: { compareHref: string; entries: RevisionListEntry[] }) {
  const t = useTranslations('DesignHistory');
  const locale = useLocale();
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
          const via = entry.via === 'agent' || entry.via === 'plugin' ? t(`via.${entry.via}`) : null;
          return (
            <li key={entry.number ?? 'current'} className="flex flex-col gap-0.5 border-t border-line pt-1.5 first:border-t-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-ink">{entry.number === null ? t('current') : t('version', { number: entry.number })}</span>
                {entry.number !== null && <span className="text-ink-muted">{kindLabel(entry)}</span>}
                {entry.pinnedAt && <span className="tag tag-positive">{t('approvedTag', { date: formatDate(entry.pinnedAt, locale) })}</span>}
                {pair && (
                  <Link href={`${compareHref}?from=${pair.from}&to=${pair.to}`} className="link ml-auto">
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
            </li>
          );
        })}
      </ul>
    </div>
  );
}
