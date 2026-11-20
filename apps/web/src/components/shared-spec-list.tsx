'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { type UiLocale } from '@canonspec/shared';
import { LocPreview, type LocPreviewLabels } from '@/components/loc-preview';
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

export type SharedSpecListLabels = {
  colCode: string;
  colName: string;
  colLogic: string;
  colUsage: string;
  colUpdated: string;
  usageSummary: string; // "{itemCount} mục · {screenCount} màn"
  lockedBadge: string; // "{count} màn đã duyệt"
  lockedTitle: string;
  emptyState: string;
  colActions: string;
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

// Long enough to recognise a rule, short enough that a row stays one line. Narrower than MCP's
// own budget for the same content: a table cell has less room than a tool result.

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
      <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
            <th className="px-3 py-2">{labels.colCode}</th>
            <th className="px-3 py-2">{labels.colName}</th>
            <th className="px-3 py-2">{labels.colLogic}</th>
            <th className="px-3 py-2">{labels.colUsage}</th>
            <th className="px-3 py-2">{labels.colUpdated}</th>
            {canWrite && <th className="px-3 py-2">{labels.colActions}</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {visible.map((row) => (
            <tr key={row.id} className="align-top">
              <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">
                {row.code}
                {changeRequestByRow[row.id] && (
                  <Link href={changeRequestByRow[row.id].href} className="tag tag-warning ml-2">
                    {changeRequestByRow[row.id].code}
                  </Link>
                )}
              </td>
              <td className="px-3 py-2 font-medium">{row.name}</td>
              {/* Through resolveLoc, not `row.logic[locale]`: a shared spec whose text for THIS
                  locale is missing falls back to one that exists instead of rendering a blank
                  cell -- the same resolution MCP's own preview uses. */}
              <td className="px-3 py-2 text-ink-muted">
                <LocPreview loc={row.logic} language={locale} primaryLanguage={primaryLanguage} labels={locPreviewLabels} />
              </td>
              {/* Zero renders as "0 mục · 0 màn" rather than an "unused" label: a shared spec
                  nobody has linked yet is an ordinary state on this screen, not a condition to
                  flag. Filtering for them is a separate affordance. */}
              <td className="px-3 py-2 whitespace-nowrap">
                <span className="flex flex-wrap items-center gap-1.5">
                  {formatMessage(labels.usageSummary, { itemCount: row.itemCount, screenCount: row.screenCount })}
                  {row.approvedScreenCount > 0 && (
                    <span className="tag tag-warning" title={labels.lockedTitle}>
                      {formatMessage(labels.lockedBadge, { count: row.approvedScreenCount })}
                    </span>
                  )}
                </span>
              </td>
              <td className="px-3 py-2 text-xs whitespace-nowrap text-ink-faint">{row.updatedAt.slice(0, 10)}</td>
              {canWrite && (
                <td className="px-3 py-2 whitespace-nowrap">
                  {confirmingId === row.id ? (
                    <span className="flex items-center gap-1.5">
                      <span className="text-xs text-danger-text">{labels.deleteConfirmPrompt}</span>
                      <button type="button" disabled={deletingId === row.id} onClick={() => handleDelete(row.id)} className="btn btn-xs btn-danger">
                        {deletingId === row.id ? labels.deleting : labels.deleteConfirmButton}
                      </button>
                      <button type="button" onClick={() => setConfirmingId(null)} className="btn btn-xs btn-ghost">
                        {labels.deleteCancelButton}
                      </button>
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <button type="button" onClick={() => setManaging(row)} className="link text-xs">
                        {labels.manageButton}
                      </button>
                      {/* Present on every row, but it only deletes at zero consumers. With
                          consumers it opens the dialog instead -- the delete there is disabled
                          with a hint naming the count, which is the answer to "why can't I?"
                          that a bare disabled button in this cell could not give. */}
                      <button
                        type="button"
                        onClick={() => (row.itemCount === 0 ? setConfirmingId(row.id) : setManaging(row))}
                        className="link text-xs text-danger-text"
                      >
                        {labels.deleteButton}
                      </button>
                    </span>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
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
