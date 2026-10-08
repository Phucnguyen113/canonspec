import { useTranslations } from 'next-intl';

const TONE: Record<string, string> = { draft: 'tag-neutral', review: 'tag-warning', approved: 'tag-positive' };

/** A screen's review status as a coloured label -- never the raw enum ("draft") the lists used to print. */
export function StatusBadge({ status }: { status: string }) {
  const t = useTranslations('ScreenStatus');
  const known = status === 'draft' || status === 'review' || status === 'approved';
  return <span className={`tag ${TONE[status] ?? 'tag-neutral'}`}>{known ? t(status) : status}</span>;
}
