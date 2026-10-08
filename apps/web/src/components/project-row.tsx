import { Link } from '@/i18n/navigation';

export type ProjectRowStats = {
  /** Total screens in the project. Doubles as the progress denominator. */
  total: number;
  approved: number;
  review: number;
  draft: number;
};

type Props = {
  name: string;
  href: string;
  stats: ProjectRowStats;
  labels: {
    screenCount: string;
    approvedFraction: string;
    statusApproved: string;
    statusReview: string;
    statusDraft: string;
    noScreensYet: string;
    viewScreens: string;
  };
};

function fill(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}

/**
 * One project as a row of the home list. Rows, not a card grid: a grid of three cards left
 * two-thirds of the page empty for the common one-or-two-project install, and the screen list
 * one click deeper is already rows -- the two lists now read as the same kind of thing.
 */
export function ProjectRow({ name, href, stats, labels }: Props) {
  // A brand-new project has no screens: guard the denominator rather than rendering NaN%.
  const percent = stats.total === 0 ? 0 : Math.round((stats.approved / stats.total) * 100);

  return (
    <Link
      href={href}
      // The whole row is the link -- a trailing arrow alone was a tiny target on a wide row.
      className="group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-4 transition-colors duration-150 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:grid-cols-[auto_minmax(0,1fr)_14rem_auto] sm:px-5"
    >
      <span
        aria-hidden
        className="grid h-10 w-10 place-items-center rounded-md bg-accent-soft text-base font-semibold text-accent-text uppercase"
      >
        {name.trim().slice(0, 1) || '·'}
      </span>

      <div className="min-w-0">
        <p className="truncate text-[15px] font-semibold">{name}</p>
        {stats.total === 0 ? (
          <p className="mt-0.5 text-sm text-ink-faint">{labels.noScreensYet}</p>
        ) : (
          // Only non-zero buckets get a chip -- a project with nothing in review shouldn't spend
          // a chip saying so.
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-ink-muted">
            <span>{fill(labels.screenCount, { count: stats.total })}</span>
            {stats.approved > 0 && <span className="tag tag-positive">{fill(labels.statusApproved, { count: stats.approved })}</span>}
            {stats.review > 0 && <span className="tag tag-warning">{fill(labels.statusReview, { count: stats.review })}</span>}
            {stats.draft > 0 && <span className="tag tag-neutral">{fill(labels.statusDraft, { count: stats.draft })}</span>}
          </div>
        )}
      </div>

      {/* Progress drops to its own line on a phone rather than squeezing the name. */}
      <div className="col-span-3 col-start-2 row-start-2 flex items-center gap-2.5 sm:col-span-1 sm:col-start-3 sm:row-start-1">
        {stats.total > 0 && (
          <>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2 group-hover:bg-line">
              <div className="progress-fill h-full rounded-full bg-accent" style={{ '--p': percent / 100 } as React.CSSProperties} />
            </div>
            <span className="w-24 shrink-0 text-right text-xs tabular-nums text-ink-muted">
              {fill(labels.approvedFraction, { approved: stats.approved, total: stats.total })}
            </span>
          </>
        )}
      </div>

      <span aria-hidden className="col-start-3 row-start-1 text-ink-faint transition-[color,transform] duration-200 group-hover:translate-x-0.5 group-hover:text-accent-text sm:col-start-4">
        &rarr;
      </span>
    </Link>
  );
}
