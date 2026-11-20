'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { specLanguageLabel, type ScreenCompletenessCounts } from '@canonspec/shared';
import { Link, useRouter } from '@/i18n/navigation';
import { screenRowLinks } from '@/lib/screen-links';
import {
  DEFAULT_SORT,
  sortScreens,
  type ScreenSort,
  EMPTY_FILTER,
  availableStatuses,
  filterScreens,
  isFilterActive,
  type MissingKind,
  type ScreenFilterState,
  type ScreenListRow,
} from '@/lib/screen-list-filter';
import { Popover } from '@/components/ui/popover';
import { RowMenu } from '@/components/ui/row-menu';
import { StatusBadge } from '@/components/ui/status-badge';
import { ScreenPresence } from '@/components/realtime/screen-presence';
import { ENTRANCE_SETTLE_MS, entranceFor } from '@/lib/motion';

// scaleX rather than `width`: animating width relayouts the row every frame. The rounding
// and clipping stay on the parent, so scaling the child cannot distort the corners. Must
// stay in step with the identical bar inside project-row.tsx.
export function ProgressBar({ percent }: { percent: number }) {
  return (
    <div className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-surface-2">
      <div className="progress-fill h-full rounded-full bg-accent" style={{ '--p': percent / 100 } as React.CSSProperties} />
    </div>
  );
}

// One chip per non-zero dimension -- a screen with nothing missing renders no chips at all,
// same "quiet when clean" posture as the drift-check badge in design-manager.tsx.
function CompletenessChips({
  stats,
  openQuestions = 0,
  answeredQuestions = 0,
  failingTests = 0,
}: {
  stats: ScreenCompletenessCounts;
  openQuestions?: number;
  answeredQuestions?: number;
  failingTests?: number;
}) {
  const t = useTranslations('ScreensPage');
  const chips: React.ReactNode[] = [];
  // Not a completeness gap the author can fix alone: the client has to answer. Shown first,
  // because it is what a PM chases.
  if (openQuestions > 0) chips.push(<span key="qa" className="tag tag-warning">{t('openQuestionsChip', { count: openQuestions })}</span>);
  if (failingTests > 0) chips.push(<span key="ng" className="tag tag-danger">{t('failingTestsChip', { count: failingTests })}</span>);
  if (answeredQuestions > 0) chips.push(<span key="qa-answered" className="tag tag-accent">{t('answeredQuestionsChip', { count: answeredQuestions })}</span>);
  if (stats.notWritten > 0) chips.push(<span key="spec" className="tag tag-warning">{t('notWrittenChip', { count: stats.notWritten })}</span>);
  if (stats.unassignedSection > 0) chips.push(<span key="section" className="tag tag-warning">{t('noSectionChip', { count: stats.unassignedSection })}</span>);
  if (stats.notAnchorConfirmed > 0) chips.push(<span key="anchor" className="tag tag-warning">{t('needsAnchorChip', { count: stats.notAnchorConfirmed })}</span>);
  if (chips.length === 0) return null;
  return <div className="flex flex-wrap gap-1">{chips}</div>;
}

// A toggle, not a form control: these switch a view on and off rather than collecting a value
// to submit, so `aria-pressed` on a button says more than a checkbox would.
function FilterChip({ active, onToggle, children }: { active: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onToggle}
      className={`${active ? 'tag tag-warning' : 'tag tag-neutral hover:text-ink'} cursor-pointer transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
    >
      {children}
    </button>
  );
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** The screen list, split out of the page so it can hold filter state. The page keeps the Prisma
 * query and the completeness maths on the server and hands down a flat projection -- the loaded
 * `nodes` never cross the client boundary.
 *
 * Each row opens its main job with one click: Curate for someone who can edit (or the design
 * import, while the screen has no design yet), the read-only view for everyone else. The other
 * destinations -- details, designs, view -- sit in the row's `⋯` menu. The old row printed four
 * text links and a raw "Status: draft" on every line.
 *
 * Filter state is component-local rather than in the URL. That is a deliberate trade (a filtered
 * list is not shareable, and navigating away loses it) taken because filtering happens purely in
 * memory today; `filterScreens` is a pure function over a serializable shape, so moving the state
 * into searchParams later does not mean rewriting this component. */
export function ScreenList({ projectId, rows, canEdit }: { projectId: string; rows: ScreenListRow[]; canEdit: boolean }) {
  const t = useTranslations('ScreensPage');
  const ts = useTranslations('ScreenStatus');
  const tabsT = useTranslations('ScreenTabs');
  const router = useRouter();
  // The entrance belongs to the first render only (lib/motion.ts entranceFor): each row keeps the
  // index it had then, and after ENTRANCE_SETTLE_MS nothing animates, whatever search, sort or a
  // realtime refresh does to the list.
  const [firstRender] = useState(() => new Map(rows.map((row, i) => [row.id, i])));
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), ENTRANCE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  const [filter, setFilter] = useState<ScreenFilterState>(EMPTY_FILTER);
  // Union with whatever is currently selected: `rows` refreshes after any bulk action, so the
  // last `review` screen becoming `approved` would otherwise remove the `review` chip while
  // `filter.statuses` still holds it -- the list empties and the chip that caused it is gone.
  const statuses = useMemo(() => availableStatuses(rows, filter.statuses), [rows, filter.statuses]);
  const [sort, setSort] = useState<ScreenSort>(DEFAULT_SORT);
  const visible = useMemo(() => sortScreens(filterScreens(rows, filter), sort), [rows, filter, sort]);
  // One option per figure the list shows, so anything a reader can compare they can also order
  // by. The languages come from the rows -- a project that writes only its primary language
  // offers nothing extra, which is correct: there is no coverage to sort.
  const sortOptions = useMemo<{ key: string; label: string; by: ScreenSort['by'] }[]>(
    () => [
      { key: 'screenId', label: t('sortByScreenId'), by: 'screenId' },
      { key: 'authoring', label: t('sortByAuthoring'), by: 'authoring' },
      ...(rows[0]?.coverage.languages ?? []).map((language) => ({
        key: language.language,
        label: specLanguageLabel(language.language),
        by: { language: language.language } as ScreenSort['by'],
      })),
    ],
    [rows, t],
  );
  const currentSort = sortOptions.find((o) => JSON.stringify(o.by) === JSON.stringify(sort.by)) ?? sortOptions[0];
  const active = isFilterActive(filter);
  const statusLabel = (status: string) => (status === 'draft' || status === 'review' || status === 'approved' ? ts(status) : status);

  const missingChips: { kind: MissingKind; label: string }[] = [
    { kind: 'notWritten', label: t('filterNotWritten') },
    { kind: 'section', label: t('filterNoSection') },
    { kind: 'anchor', label: t('filterNeedsAnchor') },
  ];


  return (
    <>
      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            aria-label={t('screenSearchPlaceholder')}
            value={filter.q}
            onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))}
            placeholder={t('screenSearchPlaceholder')}
            className="input input-sm w-72 max-w-full"
          />
          {statuses.length > 1 && (
            <div role="group" aria-label={t('statusFilterLabel')} className="flex flex-wrap gap-1 rounded-lg bg-surface-2 p-1">
              <button
                type="button"
                aria-pressed={filter.statuses.length === 0}
                onClick={() => setFilter((f) => ({ ...f, statuses: [] }))}
                className={`rounded-md px-2.5 py-1 text-sm transition-colors duration-150 ${filter.statuses.length === 0 ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-muted hover:text-ink'}`}
              >
                {t('allStatuses')} <span className="text-ink-faint tabular-nums">{rows.length}</span>
              </button>
              {statuses.map((status) => {
                const on = filter.statuses.length === 1 && filter.statuses[0] === status;
                return (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setFilter((f) => ({ ...f, statuses: on ? [] : [status] }))}
                    className={`rounded-md px-2.5 py-1 text-sm transition-colors duration-150 ${on ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-muted hover:text-ink'}`}
                  >
                    {statusLabel(status)} <span className="text-ink-faint tabular-nums">{rows.filter((r) => r.status === status).length}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="ml-auto">
            <Popover
              panelClassName="w-52"
              trigger={(props) => (
                <button type="button" {...props} className="btn btn-sm btn-ghost">
                  <span className="text-ink-faint">{t('sortLabel')}:</span> {currentSort.label}
                  <span aria-hidden>{sort.direction === 'asc' ? '↑' : '↓'}</span>
                </button>
              )}
            >
              {(close) => (
                <ul className="flex flex-col">
                  {sortOptions.map((option) => {
                    const selected = option.key === currentSort.key;
                    return (
                      <li key={option.key}>
                        <button
                          type="button"
                          className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-surface-2 ${selected ? 'font-medium' : ''}`}
                          onClick={() => {
                            setSort((prev) => (selected ? { ...prev, direction: prev.direction === 'asc' ? 'desc' : 'asc' } : { by: option.by, direction: 'desc' }));
                            close();
                          }}
                        >
                          {option.label}
                          {selected && <span aria-hidden>{sort.direction === 'asc' ? '↑' : '↓'}</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Popover>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="mr-1 text-ink-faint">{t('missingLabel')}</span>
          {missingChips.map(({ kind, label }) => (
            <FilterChip key={kind} active={filter.missing.includes(kind)} onToggle={() => setFilter((f) => ({ ...f, missing: toggle(f.missing, kind) }))}>
              {label}
            </FilterChip>
          ))}
          {active && (
            <span className="ml-2 flex items-center gap-3 text-ink-muted">
              <span className="tabular-nums">{t('filterShowingCount', { shown: visible.length, total: rows.length })}</span>
              <button type="button" onClick={() => setFilter(EMPTY_FILTER)} className="link cursor-pointer">
                {t('filterClear')}
              </button>
            </span>
          )}
        </div>
      </div>

      {/* Kept separate from the page's own "no screens yet" state: "this project is empty" and
          "your filter matched nothing" call for different next actions. */}
      {visible.length === 0 ? (
        <p className="empty-state">{t('filterNoResults')}</p>
      ) : (
        <ul className="list">
          {visible.map((row) => {
            const base = `/projects/${projectId}/screens/${row.id}`;
            const links = screenRowLinks({ projectId, screenId: row.id, canEdit, designCount: row.designCount, nodeCount: row.nodeCount });
            const entrance = entranceFor(row.id, firstRender, settled);
            return (
              <li
                key={row.id}
                style={entrance?.style}
                className={`${entrance?.className ?? ''} group relative flex items-center gap-4 px-4 py-3 transition-colors duration-150 hover:bg-surface-2`}
              >
                <div className="hidden h-12 w-[4.5rem] shrink-0 overflow-hidden rounded-md border border-line bg-surface-2 sm:block">
                  {row.thumbnail ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={row.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover object-top" />
                  ) : (
                    <span className="grid h-full place-items-center px-1 text-center text-[10px] leading-tight text-ink-faint">{t('noDesign')}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    {/* Stretched link: the whole row is the target, while the `⋯` menu above it
                        stays its own button (a button nested in a link is invalid HTML). */}
                    <Link
                      href={links.primary}
                      className="min-w-0 font-medium break-words after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
                    >
                      {row.name}
                    </Link>
                    <span className="shrink-0 font-mono text-xs text-ink-faint">{row.screenId}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <ProgressBar percent={row.stats.percentComplete} />
                    <span className="text-xs tabular-nums text-ink-muted">
                      {t('completeFraction', { complete: row.stats.completeItems, total: row.stats.totalItems, percent: row.stats.percentComplete })}
                    </span>
                    <CompletenessChips stats={row.stats} openQuestions={row.openQuestions} answeredQuestions={row.answeredQuestions} failingTests={row.failingTests} />
                    {row.coverage.languages.map((language) => (
                      <span key={language.language} className="text-xs tabular-nums text-ink-faint">
                        {specLanguageLabel(language.language)} {language.percent}%
                      </span>
                    ))}
                  </div>
                </div>
                <ScreenPresence screenId={row.id} />
                <StatusBadge status={row.status} />
                {/* Above the stretched link like the ⋯ menu. Hidden until the row is hovered or
                    focused; always shown where there is no hover (touch). */}
                {links.view && (
                  <Link
                    href={links.view}
                    className="btn btn-sm btn-ghost relative z-10 shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    {tabsT('viewRow')}
                  </Link>
                )}
                <div className="relative z-10">
                  <RowMenu
                    items={[
                      canEdit && { label: t('curateMenu'), onSelect: () => router.push(`${base}/curate`) },
                      canEdit && {
                        label: row.designCount > 0 ? t('designsActionMenu', { count: row.designCount }) : t('importAction'),
                        onSelect: () => router.push(`${base}/import`),
                      },
                      row.nodeCount > 0 && { label: t('viewMenu'), onSelect: () => router.push(`${base}/view`) },
                      canEdit && { label: t('editInfo'), onSelect: () => router.push(`${base}/edit`) },
                    ]}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
