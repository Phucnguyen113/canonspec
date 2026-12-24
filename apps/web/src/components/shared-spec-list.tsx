'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { resolveForAuthoring, specLanguageLabel, type UiLocale } from '@canonspec/shared';
import type { LocPreviewLabels } from '@/components/loc-preview';
import { SpecMarkdownField } from '@/components/spec-markdown-field';
import { sharedSpecOutline } from '@/lib/shared-spec-outline';
import type { SharedSpecUsageDTO } from '@/lib/spec-write/shared-spec-core';
import { deleteSharedSpec } from '@/lib/actions/shared-specs';
import { getIncomingRefs } from '@/lib/actions/spec-refs';
import { formatIncomingRefsWarning } from '@/lib/spec-ref-warning';
import { SharedSpecEditDialog, type SharedSpecEditLabels } from '@/components/shared-spec-edit-dialog';
import {
  EMPTY_SHARED_SPEC_FILTER,
  filterSharedSpecs,
  isSharedSpecFilterActive,
  type SharedSpecFilterState,
} from '@/lib/shared-spec-list-filter';
import { Link } from '@/i18n/navigation';
import { formatMessage } from '@/lib/format-message';
import { SourcePlaces } from '@/components/source-places';
import type { SourceFilePlaces } from '@/lib/reading/element-places';

export type SharedSpecListLabels = {
  colUsage: string;
  colUpdated: string;
  usageSummary: string; // "{itemCount} mục · {screenCount} màn"
  lockedBadge: string; // "{count} màn đã duyệt"
  lockedTitle: string;
  emptyState: string;
  showContent: string;
  hideContent: string;
  contents: string;
  manageButton: string;
  deleteButton: string;
  deleteConfirmPrompt: string;
  deleteConfirmButton: string;
  deleteCancelButton: string;
  deleting: string;
  searchPlaceholder: string;
  unusedOnlyLabel: string;
  clearFilterButton: string;
  noMatch: string; // "{total}"
};

/** Every spec dùng chung in a project, with how far each one has spread (2026-09-03 management
 * screen). The approved-screen count is the column that earns its keep: it is the only thing
 * that answers "can I still edit this one's content?" without opening it, since the
 * approved-screen lock rejects a `logic` edit outright while letting a rename through. */
export function SharedSpecList({
  rows,
  locale,
  primaryLanguage,
  locPreviewLabels,
  labels,
  editLabels,
  languages,
  logicLabel,
  canWrite,
  changeRequestByRow = {},
  sourcesByRow = {},
}: {
  rows: SharedSpecUsageDTO[];
  locale: UiLocale;
  primaryLanguage: string;
  locPreviewLabels: LocPreviewLabels;
  labels: SharedSpecListLabels;
  editLabels: SharedSpecEditLabels;
  languages: string[];
  logicLabel: string;
  canWrite: boolean;
  /** Shared spec id -> the open change request holding it (a chip next to its code). */
  changeRequestByRow?: Record<string, { code: string; href: string }>;
  /** Shared spec id -> the source files it comes from (an imported project only). */
  sourcesByRow?: Record<string, SourceFilePlaces[]>;
}) {
  const router = useRouter();
  const refsT = useTranslations('SpecRefs');
  const uiLocale = useLocale() as UiLocale;
  const [managing, setManaging] = useState<SharedSpecUsageDTO | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<SharedSpecFilterState>(EMPTY_SHARED_SPEC_FILTER);

  // Delete straight from the row is offered ONLY at zero consumers -- the "I just made a typo"
  // case, and the one where nothing can be lost. A row with consumers opens the edit dialog
  // instead, which can show who is using it and why the delete is refused.
  //
  // Deliberately no combined "unlink everything, then delete": unlink-all can succeed partially
  // (a consumer on an approved screen refuses), so one button promising an atomic outcome would
  // be lying, and half-unlinked-then-failed-delete is the worst state to hand back.
  async function handleDelete(id: string) {
    setDeletingId(id);
    setError(null);
    // Warn, then allow: other specs may mention this one, and deleting turns those into dead refs.
    const incoming = await getIncomingRefs([`shared:${id}`], uiLocale);
    if (incoming.success && incoming.data.length > 0 && !window.confirm(formatIncomingRefsWarning(incoming.data, refsT))) {
      setDeletingId(null);
      return;
    }
    const result = await deleteSharedSpec(id);
    setDeletingId(null);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setConfirmingId(null);
    router.refresh();
  }

  // An empty PROJECT and an empty RESULT are different situations and get different copy: the
  // first is "nothing here yet", the second is "your filter matched none of the N that are
  // here", which has to say N or it reads as the first.
  if (rows.length === 0) {
    return <p className="text-sm text-ink-muted">{labels.emptyState}</p>;
  }

  const visible = filterSharedSpecs(rows, filter);
  const filterActive = isSharedSpecFilterActive(filter);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={filter.q}
          onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))}
          placeholder={labels.searchPlaceholder}
          className="input input-sm max-w-xs"
        />
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={filter.unusedOnly}
            onChange={(e) => setFilter((f) => ({ ...f, unusedOnly: e.target.checked }))}
          />
          {labels.unusedOnlyLabel}
        </label>
        {filterActive && (
          <button type="button" onClick={() => setFilter(EMPTY_SHARED_SPEC_FILTER)} className="link text-xs">
            {labels.clearFilterButton}
          </button>
        )}
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-ink-muted">{formatMessage(labels.noMatch, { total: rows.length })}</p>
      ) : (
        <ul className="list">
          {visible.map((row) => (
            <SharedSpecRow
              key={row.id}
              row={row}
              locale={locale}
              languages={languages}
              primaryLanguage={primaryLanguage}
              locPreviewLabels={locPreviewLabels}
              labels={labels}
              changeRequest={changeRequestByRow[row.id]}
              sources={sourcesByRow[row.id]}
              actions={
                canWrite &&
                (confirmingId === row.id ? (
                  <>
                    <span className="text-xs text-danger-text">{labels.deleteConfirmPrompt}</span>
                    <button type="button" disabled={deletingId === row.id} onClick={() => handleDelete(row.id)} className="btn btn-xs btn-danger">
                      {deletingId === row.id ? labels.deleting : labels.deleteConfirmButton}
                    </button>
                    <button type="button" onClick={() => setConfirmingId(null)} className="btn btn-xs btn-ghost">
                      {labels.deleteCancelButton}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => setManaging(row)} className="link text-xs">
                      {labels.manageButton}
                    </button>
                    {/* Present on every row, but it only deletes at zero consumers. With
                        consumers it opens the dialog instead -- the delete there is disabled
                        with a hint naming the count, which is the answer to "why can't I?"
                        that a bare disabled button in this row could not give. */}
                    <button
                      type="button"
                      onClick={() => (row.itemCount === 0 ? setConfirmingId(row.id) : setManaging(row))}
                      className="link text-xs text-danger-text"
                    >
                      {labels.deleteButton}
                    </button>
                  </>
                ))
              }
            />
          ))}
        </ul>
      )}

      {error && <p className="text-sm text-danger-text">{error}</p>}

      {/* Every write inside the dialog -- edit, unlink-all, delete -- lands in the server
          component behind this list, so all three callbacks do the same thing: close and let
          the route re-render. */}
      {managing && (
        <SharedSpecEditDialog
          sharedSpec={managing}
          labels={editLabels}
          languages={languages}
          logicLabel={logicLabel}
          onClose={() => setManaging(null)}
          onUpdated={() => {
            setManaging(null);
            router.refresh();
          }}
          onUnlinkedAll={() => router.refresh()}
          onDeleted={() => {
            setManaging(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

/** One shared spec: its name and a two-line summary, and its whole text -- formatted, with a table
 * of contents -- once opened. An imported one is a document of several pages, so the list never
 * prints the text itself. */
function SharedSpecRow({
  row,
  locale,
  languages,
  primaryLanguage,
  locPreviewLabels,
  labels,
  changeRequest,
  sources,
  actions,
}: {
  row: SharedSpecUsageDTO;
  locale: UiLocale;
  languages: string[];
  primaryLanguage: string;
  locPreviewLabels: LocPreviewLabels;
  labels: SharedSpecListLabels;
  changeRequest?: { code: string; href: string };
  sources?: SourceFilePlaces[];
  actions: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const contentId = `shared-spec-${row.id}`;
  // Through resolveForAuthoring, not `row.logic[locale]`: a spec whose text for THIS locale is
  // missing shows the primary language's, and says so.
  const resolved = resolveForAuthoring(row.logic, locale, primaryLanguage);
  const outline = resolved.kind === 'empty' ? null : sharedSpecOutline(resolved.text);
  const shownLanguage = resolved.kind === 'fallback' ? resolved.language : locale;

  function jumpTo(index: number) {
    // The visible language's text: the others are mounted too, hidden.
    const text = [...(contentRef.current?.querySelectorAll<HTMLElement>('.spec-editor') ?? [])].find((el) => el.offsetParent !== null);
    text?.querySelectorAll('h1, h2, h3, h4, h5, h6')[index]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function closeFromEnd() {
    // The row may start screens above: back to its heading first, or the reader lands somewhere
    // further down the list.
    rowRef.current?.scrollIntoView({ block: 'start' });
    setOpen(false);
  }

  return (
    <li ref={rowRef} className="scroll-mt-4 px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-1 basis-80 items-start gap-3">
          <span className="font-mono text-xs leading-5 whitespace-nowrap text-ink-muted">{row.code}</span>
          <h2 className="min-w-0 text-sm font-semibold">
            {outline?.hasMore ? (
              <button type="button" aria-expanded={open} aria-controls={open ? contentId : undefined} onClick={() => setOpen(!open)} className="text-left hover:text-accent-text">
                {row.name}
              </button>
            ) : (
              row.name
            )}
          </h2>
          {changeRequest && (
            <Link href={changeRequest.href} className="tag tag-warning">
              {changeRequest.code}
            </Link>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs whitespace-nowrap text-ink-muted">
          {/* Zero renders as "0 mục · 0 màn" rather than an "unused" label: a shared spec nobody
              has linked yet is an ordinary state on this screen, not a condition to flag.
              Filtering for them is a separate affordance. */}
          <span title={labels.colUsage}>{formatMessage(labels.usageSummary, { itemCount: row.itemCount, screenCount: row.screenCount })}</span>
          {row.approvedScreenCount > 0 && (
            <span className="tag tag-warning" title={labels.lockedTitle}>
              {formatMessage(labels.lockedBadge, { count: row.approvedScreenCount })}
            </span>
          )}
          <span title={labels.colUpdated} className="text-ink-faint tabular-nums">
            {row.updatedAt.slice(0, 10)}
          </span>
          {actions && <span className="flex items-center gap-2">{actions}</span>}
        </div>
      </div>

      {/* Opened, the text itself starts with it. */}
      {open ? null : outline ? (
        <p className="mt-1 line-clamp-2 max-w-4xl text-sm text-ink-muted">
          {resolved.kind === 'fallback' && (
            <span className="mr-1.5 tag tag-neutral">{locPreviewLabels.fallbackNote.replaceAll('{language}', specLanguageLabel(resolved.language))}</span>
          )}
          {outline.summary}
        </p>
      ) : (
        <p className="mt-1 text-sm text-ink-faint italic">{locPreviewLabels.empty}</p>
      )}

      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        {outline?.hasMore && (
          <button type="button" onClick={() => setOpen(!open)} className="link text-xs">
            {open ? labels.hideContent : labels.showContent}
          </button>
        )}
        <SourcePlaces files={sources} />
      </div>

      {open && outline && (
        <div id={contentId} ref={contentRef} className="mt-3 flex flex-col gap-3">
          {outline.sections.length > 1 && (
            <nav aria-label={labels.contents} className="flex flex-wrap gap-1.5">
              {outline.sections.map((s) => (
                <button key={s.index} type="button" onClick={() => jumpTo(s.index)} className="tag tag-neutral max-w-full font-sans text-xs hover:text-ink">
                  <span className="truncate">{s.title}</span>
                </button>
              ))}
            </nav>
          )}
          <div className="spec-reader">
            <SpecMarkdownField readOnly languages={languages} primaryLanguage={primaryLanguage} initialLanguage={shownLanguage} value={row.logic} />
          </div>
          <button type="button" onClick={closeFromEnd} className="link self-start text-xs">
            {labels.hideContent}
          </button>
        </div>
      )}
    </li>
  );
}
