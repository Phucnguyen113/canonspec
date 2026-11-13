'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { buildAcTsv, copyText, locTextOrAny, type CopyResult } from '@screen-spec/shared';
import {
  confirmAcceptanceCriteria,
  deleteAcceptanceCriterion,
  moveAcceptanceCriterion,
} from '@/lib/actions/acceptance-criteria';
import { AC_CONFLICT } from '@/lib/ac/ac-errors';
import { acErrorMessage, acErrorMsgs, groupAcBySection, NO_SECTION_FILTER, pinEditingRow, type AcFilter, type AcNodeOption } from '@/lib/ac/ac-view';
import { AcEditForm, type AcTargetChoice } from './ac-edit-form';
import { AcFilters } from './ac-filters';
import { AcFixture } from './ac-fixture';
import { AcRow } from './ac-row';
import { AcRuleChip } from './ac-rule-chip';
import type { AcLabels, AcRowData, AcRuleRef } from './ac-types';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { editingNodeIdFor } from '@/lib/realtime/client-logic';

const COPIED_MS = 2000;

function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}

export function AcPanel({
  screenId,
  canEdit,
  baseHref,
  filter,
  items,
  totalCount,
  existingIds,
  fixture,
  uncoveredRules,
  allRules,
  nodes,
  lastEditedAt,
  sections,
  lang,
  locale,
  labels,
}: {
  screenId: string;
  /** Editor role: shows the add/edit/confirm/reorder/delete controls. Not tied to screen approval. */
  canEdit: boolean;
  /** Curate URL with `?tab=ac` and the non-AC params already applied; filter links append to it. */
  baseHref: string;
  filter: AcFilter;
  /** Already filtered, server order. */
  items: AcRowData[];
  totalCount: number;
  /** Ids of every AC on the screen (unfiltered): tells "deleted" from "filtered out". */
  existingIds: string[];
  fixture: { body: string; updatedAt: string } | null;
  uncoveredRules: AcRuleRef[];
  allRules: AcRuleRef[];
  /** Every node of the screen (rules and items): the choices for an AC target. */
  nodes: AcNodeOption[];
  lastEditedAt: string | null;
  sections: { id: string; label: string }[];
  lang: string;
  locale: string;
  labels: AcLabels;
}) {
  // Internal page: codes on by default, like the board.
  const [showCodes, setShowCodes] = useState(true);
  const [copy, setCopy] = useState<CopyResult | null>(null);
  const [tsv, setTsv] = useState('');
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();
  // The row being edited, with the section group it was opened in: a refresh that moves, filters
  // out or deletes it must not remount its form (pinEditingRow).
  const [pinned, setPinned] = useState<{ row: AcRowData; sectionId: string | null } | null>(null);
  const editingId = pinned?.row.id ?? null;
  const [newForm, setNewForm] = useState<{ sectionId: string | null; targets: AcTargetChoice[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<{ message: string; conflict: boolean } | null>(null);
  const { sendPresence } = useRealtime();

  // On the AC tab: the rule being filtered on counts as selected; nobody is "editing" an item
  // here (AC rows have their own conflict guard).
  const selectedNodeId = filter.nodeId ?? null;
  useEffect(() => {
    sendPresence({ tab: 'ac', selectedNodeId, editingNodeId: editingNodeIdFor('ac', selectedNodeId, canEdit) });
  }, [sendPresence, selectedNodeId, canEdit]);

  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = setTimeout(() => setCopy(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);
  useEffect(() => {
    if (copy === 'failed') areaRef.current?.select();
  }, [copy]);

  async function copyForQa() {
    const text = buildAcTsv(
      items.map((r) => ({
        code: r.code,
        rules: r.targets.map((t) => ({ name: locTextOrAny(t.name, lang), code: t.code })),
        given: r.given,
        when: r.when,
        then: r.then,
        verify: r.verify === 'auto' ? ('auto' as const) : ('manual' as const),
      })),
      { showCodes, headers: labels.tsvHeaders, verifyLabels: { auto: labels.verifyAuto, manual: labels.verifyManual } },
    );
    setTsv(text);
    setCopy(await copyText(text, navigator.clipboard));
  }

  const errorMsgs = acErrorMsgs(labels);

  async function run(action: () => Promise<{ success: true } | { success: false; error: string }>) {
    setBusy(true);
    setActionError(null);
    try {
      const result = await action();
      if (result.success) router.refresh();
      else setActionError({ message: acErrorMessage(result.error, errorMsgs), conflict: result.error === AC_CONFLICT });
    } catch {
      setActionError({ message: labels.errGeneric, conflict: false });
    } finally {
      setBusy(false);
    }
  }

  // The filtered section (if a real one) and rule become the new AC's defaults.
  const filteredNode = filter.nodeId ? nodes.find((n) => n.id === filter.nodeId) : undefined;
  function openNewForm() {
    const node = filteredNode;
    setPinned(null);
    setNewForm({
      sectionId: filter.sectionId && filter.sectionId !== NO_SECTION_FILTER ? filter.sectionId : null,
      targets: node ? [{ id: node.id, label: `${node.name} ${node.code}`.trim() }] : [],
    });
  }

  // Swaps act on the whole section, so with any filter active the visible neighbours are not the real ones.
  const reorderDisabled = Object.keys(filter).length > 0;
  const suggested = items.filter((i) => i.status === 'suggested');
  const groups = groupAcBySection(pinEditingRow(items, pinned), sections, labels.noSection);
  const pinnedDeleted = pinned != null && !existingIds.includes(pinned.row.id);
  const filterHref = (nodeId: string) => `${baseHref}${baseHref.includes('?') ? '&' : '?'}nodeId=${encodeURIComponent(nodeId)}`;

  return (
    <div className="flex flex-col gap-4">
      <AcFixture screenId={screenId} canEdit={canEdit} fixture={fixture} defaultOpen={totalCount === 0} labels={labels} />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {uncoveredRules.length > 0 ? (
          <>
            <strong>{formatMessage(uncoveredRules.length === 1 ? labels.uncoveredLineOne : labels.uncoveredLine, { n: uncoveredRules.length })}</strong>
            {uncoveredRules.map((r) => (
              <AcRuleChip key={r.id} name={locTextOrAny(r.name, lang)} code={r.code} showCodes={showCodes} href={filterHref(r.id)} />
            ))}
          </>
        ) : (
          <span className="text-ink-muted">{labels.allCovered}</span>
        )}
        <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-ink-muted">
          <input type="checkbox" checked={showCodes} onChange={(e) => setShowCodes(e.target.checked)} />
          {labels.showCodes}
        </label>
      </div>

      <AcFilters filter={filter} sections={sections} rules={allRules} extraNode={filteredNode ? { id: filteredNode.id, label: `${filteredNode.name} ·${filteredNode.code}`.trim() } : null} lang={lang} labels={labels} />

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
        <span aria-live="polite">
          {formatMessage(labels.countLine, { shown: items.length, total: totalCount })}
          {lastEditedAt && (
            <>
              {' · '}
              <span suppressHydrationWarning>{formatMessage(labels.lastEdited, { time: new Date(lastEditedAt).toLocaleString(locale) })}</span>
            </>
          )}
        </span>
        <span className="inline-flex items-center gap-2">
          {canEdit && (
            <>
              <button type="button" className="btn btn-sm btn-primary" onClick={openNewForm} disabled={busy}>
                {labels.addAc}
              </button>
              {suggested.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  disabled={busy}
                  onClick={() => run(() => confirmAcceptanceCriteria(screenId, suggested.map((i) => ({ id: i.id, expectedUpdatedAt: i.updatedAt }))))}
                >
                  {formatMessage(labels.confirmAll, { n: suggested.length })}
                </button>
              )}
            </>
          )}
          <span aria-live="polite" className="inline-flex items-center gap-2">
          <button type="button" className="btn btn-sm btn-outline" onClick={copyForQa} disabled={items.length === 0}>
            {copy === 'copied' ? labels.copied : labels.copyForQa}
          </button>
          </span>
        </span>
      </div>
      {canEdit && reorderDisabled && items.length > 1 && <p className="text-xs text-ink-faint">{labels.reorderHint}</p>}
      {copy === 'failed' && (
        <label className="field text-xs text-ink-muted">
          {labels.copyFailed}
          <textarea ref={areaRef} readOnly value={tsv} rows={6} onFocus={(e) => e.currentTarget.select()} className="input font-mono text-xs" />
        </label>
      )}

      {actionError && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-text">
          {actionError.message}
          {actionError.conflict && (
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => {
                setActionError(null);
                router.refresh();
              }}
            >
              {labels.reload}
            </button>
          )}
        </p>
      )}

      {items.length === 0 && !pinned && (
        <div className="flex flex-col items-start gap-2">
          <p className="empty-state">{totalCount === 0 ? labels.empty : labels.noMatch}</p>
          {canEdit && filter.nodeId && !newForm && (
            <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={openNewForm}>
              {labels.addAcForRule}
            </button>
          )}
        </div>
      )}
      {/* One fixed place for the new-AC form: rendered inside its section's list, it moved to
          another parent (and lost the draft) when a refresh created or emptied that group. */}
      {newForm && (
        <ul className="card divide-y divide-line">
          <li>
            <AcEditForm screenId={screenId} row={null} defaults={newForm} sections={sections} nodes={nodes} lang={lang} labels={labels} onClose={() => setNewForm(null)} />
          </li>
        </ul>
      )}
      {groups.map((g) => (
        <section key={g.sectionId ?? 'none'}>
          <h2 className="mb-1 text-sm font-semibold">{g.label}</h2>
          <ul className="card divide-y divide-line">
            {g.items.map((row, index) => (
              <AcRow
                key={row.id}
                row={row}
                showCodes={showCodes}
                lang={lang}
                labels={labels}
                edit={
                  canEdit
                    ? {
                        screenId,
                        sections,
                        nodes,
                        reorderDisabled,
                        editing: editingId === row.id,
                        deleted: editingId === row.id && pinnedDeleted,
                        busy,
                        isFirst: index === 0,
                        isLast: index === g.items.length - 1,
                        onEdit: () => {
                          setNewForm(null);
                          setPinned({ row, sectionId: row.sectionId });
                        },
                        onClose: () => setPinned(null),
                        onConfirm: () => run(() => confirmAcceptanceCriteria(screenId, [{ id: row.id, expectedUpdatedAt: row.updatedAt }])),
                        onMove: (direction) => run(() => moveAcceptanceCriterion(row.id, { direction }, row.updatedAt)),
                        onDelete: () => {
                          if (window.confirm(formatMessage(labels.deleteConfirm, { code: row.code }))) run(() => deleteAcceptanceCriterion(row.id));
                        },
                      }
                    : undefined
                }
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
