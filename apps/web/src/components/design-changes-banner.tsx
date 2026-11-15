// Review banner (spec §4): on a screen in review that was approved before, one line per design
// that differs from what that approval pinned -- changed (with the element counts and a link to
// the comparison), deleted (link to the approved image), new. A design whose approved version was
// never recorded (approved before design history) gets a muted line saying the comparison is not
// available; it is not counted as a change. Informational only: nothing here blocks a review.
import 'server-only';
import { getTranslations } from 'next-intl/server';
import type { DesignChangeKind } from '@screen-spec/shared';
import { Link } from '@/i18n/navigation';
import { withBasePath } from '@/lib/base-path';
import { formatDate } from '@/lib/format-date';
import { CHANGED_SINCE_APPROVAL, designChangesSinceApproval, type DesignChangeSinceApproval } from '@/lib/design-history/since-approval';

const COUNT_KEYS: [DesignChangeKind, 'countAdded' | 'countRemoved' | 'countTextChanged' | 'countTypeChanged' | 'countMoved'][] = [
  ['added', 'countAdded'],
  ['removed', 'countRemoved'],
  ['textChanged', 'countTextChanged'],
  ['typeChanged', 'countTypeChanged'],
  ['moved', 'countMoved'],
];

export async function DesignChangesBanner({ projectId, screenId, locale }: { projectId: string; screenId: string; locale: string }) {
  const result = await designChangesSinceApproval(screenId);
  if (!result || result.changes.length === 0) return null;
  const t = await getTranslations('DesignHistory.banner');
  const date = formatDate(result.approvedAt, locale);
  const anyChange = result.changes.some((c) => CHANGED_SINCE_APPROVAL.includes(c.status));

  function summary(change: DesignChangeSinceApproval): string {
    const parts = COUNT_KEYS.flatMap(([kind, key]) => ((change.counts?.[kind] ?? 0) > 0 ? [t(key, { count: change.counts![kind] })] : []));
    const uncomparable = Math.max(change.uncomparable?.from ?? 0, change.uncomparable?.to ?? 0);
    if (uncomparable > 0) parts.push(t('countUncomparable', { count: uncomparable }));
    return parts.length > 0 ? parts.join(', ') : t('imageOnly');
  }

  return (
    <ul
      className={`flex flex-col gap-1.5 rounded-md border p-3 text-sm ${anyChange ? 'border-line bg-warning-soft' : 'border-line bg-surface-2'}`}
      data-testid="design-changes-banner"
    >
      {result.changes.map((change) => {
        const key = change.designId ?? change.pinned?.revisionId ?? change.label;
        switch (change.status) {
          case 'changed':
            return (
              <li key={key}>
                <span className="text-warning-text">{t('changed', { label: change.label, date, from: change.pinned!.number, to: change.current!.number! })}</span>
                {' · '}
                <span className="text-ink-muted">{summary(change)}</span>
                {' · '}
                <Link
                  href={`/projects/${projectId}/screens/${screenId}/designs/${change.designId}/compare?from=${change.pinned!.number}&to=${change.current!.number}`}
                  className="link"
                >
                  {t('viewCompare')}
                </Link>
              </li>
            );
          case 'removed':
            return (
              <li key={key}>
                <span className="text-warning-text">{t('removed', { label: change.label, date })}</span>
                {' · '}
                <a
                  href={withBasePath(`/api/screens/${screenId}/revisions/by-id/${change.pinned!.revisionId}/image`)}
                  target="_blank"
                  rel="noreferrer"
                  className="link"
                >
                  {t('viewApprovedImage')}
                </a>
              </li>
            );
          case 'added':
            return (
              <li key={key} className="text-warning-text">
                {t('added', { label: change.label, date })}
              </li>
            );
          case 'unrecorded':
            return (
              <li key={key} className="text-ink-muted">
                {t('unrecorded', { label: change.label, date })}
              </li>
            );
        }
      })}
    </ul>
  );
}
