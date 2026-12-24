'use client';

// Per-node version history + diff + restore (Phase 6, 2026-08-13-audit-collaboration). Lives
// inside SpecFormModal's edit panel as a Comments/History toggle -- see spec-form-modal.tsx.
// Revisions are fetched on demand when this mounts (tab opened), not eagerly with the rest of
// the curate page's initial data like comments are: history has no always-visible badge to
// justify pre-loading, and unlike a comment thread, a revision list only grows (no retention
// policy, per plan.md) so pulling every node's full history on every page load doesn't scale.
import { useEffect, useMemo, useState } from 'react';
import { diffSpecRevisions, specLanguageLabel, type UiLocale, type SpecRevisionDiff, type SpecRevisionSnapshot } from '@canonspec/shared';
import { listSpecRevisions, restoreSpecRevision } from '@/lib/actions/spec-revisions';
import type { SpecRevisionDTO } from '@/lib/spec-revision-dto';
import type { NodeDTO, SectionDTO, SpecDetailDTO } from '@/lib/node-dto';
import type { Labels } from '@/components/authoring-board';
import { SpecText } from '@/components/spec-text';
import { STATUS_LABEL_KEY } from '@/components/spec-form-modal';
import { useLocale } from 'next-intl';
import { formatDateTime } from '@/lib/format-date';

export type SpecHistoryLabels = Record<
  | 'tabLabel'
  | 'empty'
  | 'selectHint'
  | 'compareWithCurrentButton'
  | 'currentLabel'
  | 'restoreButton'
  | 'restoring'
  | 'diffFieldColumn'
  | 'noChangesNotice'
  | 'sectionDegradedNotice'
  | 'restoredNotice'
  | 'noSectionValue',
  string
>;

// Maps a loc-diff.ts field path to the existing AuthoringBoard label key for that same field --
// reused rather than duplicated so field names never drift between the edit form and the diff
// table (see plan.md's DRY note on completeness, same rationale here).
const SCALAR_FIELD_LABEL_KEY: Record<string, keyof Labels> = {
  itemType: 'itemTypeLabel',
  sectionId: 'sectionLabel',
  status: 'statusLabel',
  'spec.required': 'requiredLabel',
  'spec.min': 'minLabel',
  'spec.max': 'maxLabel',
  'spec.default': 'defaultLabel',
  'spec.formatPlaceholder': 'formatPlaceholderLabel',
};

// One label per field, with the language's own name appended -- a history row has to render for
// a language this build has never heard of, because the revision it came from is a fact whatever
// the project is configured with now.
const LOC_FIELD_LABEL_KEY: Record<string, keyof Labels> = {
  itemName: 'nameLabel',
  'spec.logic': 'logicLabel',
};

function authorLabel(revision: Pick<SpecRevisionDTO, 'actorName' | 'actorGithubLogin' | 'actorId'>): string {
  return revision.actorGithubLogin ?? revision.actorName ?? revision.actorId;
}

function displayScalar(
  value: unknown,
  field: string,
  sections: SectionDTO[],
  locale: UiLocale,
  labels: Labels,
  historyLabels: SpecHistoryLabels,
): string {
  if (field === 'sectionId') {
    if (value == null) return historyLabels.noSectionValue;
    const section = sections.find((s) => s.id === value);
    return section ? section.name[locale] || section.code : String(value);
  }
  if (field === 'status' && typeof value === 'string' && value in STATUS_LABEL_KEY) {
    return labels[STATUS_LABEL_KEY[value as keyof typeof STATUS_LABEL_KEY]];
  }
  if (typeof value === 'boolean') return value ? '✓' : '—';
  if (value == null || value === '') return '—';
  return String(value);
}

function DiffTable({
  diff,
  beforeTitle,
  afterTitle,
  sections,
  locale,
  labels,
  historyLabels,
}: {
  diff: SpecRevisionDiff;
  beforeTitle: string;
  afterTitle: string;
  sections: SectionDTO[];
  locale: UiLocale;
  labels: Labels;
  historyLabels: SpecHistoryLabels;
}) {
  const rows: { label: string; before: React.ReactNode; after: React.ReactNode }[] = [];
  for (const change of diff.scalarChanges) {
    const key = SCALAR_FIELD_LABEL_KEY[change.field];
    rows.push({
      label: key ? labels[key] : change.field,
      before: displayScalar(change.before, change.field, sections, locale, labels, historyLabels),
      after: displayScalar(change.after, change.field, sections, locale, labels, historyLabels),
    });
  }
  for (const change of diff.locChanges) {
    const keyMap = LOC_FIELD_LABEL_KEY[change.field];
    const shown = (text: string | null | undefined) => (!text ? '—' : change.field === 'spec.logic' ? <SpecText text={text} /> : text);
    for (const localeChange of change.locales) {
      rows.push({
        label: `${keyMap ? labels[keyMap] : change.field} (${specLanguageLabel(localeChange.locale)})`,
        before: shown(localeChange.before),
        after: shown(localeChange.after),
      });
    }
  }

  if (rows.length === 0) {
    return <p className="text-sm text-ink-muted">{historyLabels.noChangesNotice}</p>;
  }

  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-line bg-surface-2/50">
            <th className="px-2 py-1.5 font-medium">{historyLabels.diffFieldColumn}</th>
            <th className="px-2 py-1.5 font-medium">{beforeTitle}</th>
            <th className="px-2 py-1.5 font-medium">{afterTitle}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-line last:border-0">
              <td className="px-2 py-1.5 align-top font-medium text-ink-muted">{row.label}</td>
              <td className="px-2 py-1.5 align-top">{row.before}</td>
              <td className="px-2 py-1.5 align-top font-medium">{row.after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SpecHistory({
  nodeId,
  canRestore,
  currentSnapshot,
  sections,
  locale,
  labels,
  historyLabels,
  onRestored,
}: {
  nodeId: string;
  // Same gate as every other mutate affordance in this modal (see spec-form-modal.tsx) --
  // the real gate is restoreSpecRevision's own requireRole + assertScreenEditable.
  canRestore: boolean;
  // The item's currently-saved values (selectedItem + specs[selectedItem.id] in
  // spec-form-modal), used for "compare with current" -- not the live in-progress form draft.
  currentSnapshot: SpecRevisionSnapshot;
  sections: SectionDTO[];
  locale: UiLocale;
  labels: Labels;
  historyLabels: SpecHistoryLabels;
  onRestored: (result: { node: NodeDTO; spec: SpecDetailDTO }) => void;
}) {
  const appLocale = useLocale();
  const [revisions, setRevisions] = useState<SpecRevisionDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [compareWithCurrent, setCompareWithCurrent] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Reset during render (not in the effect body) when the node changes -- same "adjusting
  // state during rendering" pattern authoring-board.tsx uses for formItemType, avoids the
  // extra commit a setState-in-effect would cause.
  const [loadedForNodeId, setLoadedForNodeId] = useState<string | null>(null);
  if (loadedForNodeId !== nodeId) {
    setLoadedForNodeId(nodeId);
    setRevisions(null);
    setLoadError(null);
    setSelectedIds([]);
    setCompareWithCurrent(false);
    setNotice(null);
  }

  useEffect(() => {
    let cancelled = false;
    listSpecRevisions(nodeId).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setLoadError(result.error);
        return;
      }
      setRevisions(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [nodeId]);

  const revisionById = useMemo(() => new Map((revisions ?? []).map((r) => [r.id, r])), [revisions]);

  function toggleSelect(id: string) {
    setCompareWithCurrent(false);
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  }

  async function handleRestore(revisionId: string) {
    setRestoringId(revisionId);
    setNotice(null);
    const result = await restoreSpecRevision(nodeId, revisionId);
    setRestoringId(null);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    onRestored(result.data);
    setNotice(result.data.sectionDegraded ? historyLabels.sectionDegradedNotice : historyLabels.restoredNotice);
    // Restoring itself wrote a fresh revision -- reload so it appears at the top of the list.
    const refreshed = await listSpecRevisions(nodeId);
    if (refreshed.success) setRevisions(refreshed.data);
  }

  const compareDiff: { diff: SpecRevisionDiff; beforeTitle: string; afterTitle: string } | null = useMemo(() => {
    if (selectedIds.length === 2) {
      const [a, b] = selectedIds.map((id) => revisionById.get(id));
      if (!a || !b) return null;
      const [before, after] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
      return {
        diff: diffSpecRevisions(before.data, after.data),
        beforeTitle: formatDateTime(before.createdAt, appLocale),
        afterTitle: formatDateTime(after.createdAt, appLocale),
      };
    }
    if (selectedIds.length === 1 && compareWithCurrent) {
      const rev = revisionById.get(selectedIds[0]);
      if (!rev) return null;
      return {
        diff: diffSpecRevisions(rev.data, currentSnapshot),
        beforeTitle: formatDateTime(rev.createdAt, appLocale),
        afterTitle: historyLabels.currentLabel,
      };
    }
    return null;
  }, [selectedIds, compareWithCurrent, revisionById, currentSnapshot, historyLabels.currentLabel, appLocale]);

  if (loadError) return <p className="text-sm text-danger-text">{loadError}</p>;
  if (revisions == null) return null;

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3">
      {revisions.length === 0 ? (
        <p className="text-sm text-ink-muted">{historyLabels.empty}</p>
      ) : (
        <>
          <p className="text-xs text-ink-faint">{historyLabels.selectHint}</p>
          <ul className="flex flex-col gap-2">
            {revisions.map((rev) => (
              <li key={rev.id} className="rounded-md border border-line p-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-accent"
                      checked={selectedIds.includes(rev.id)}
                      onChange={() => toggleSelect(rev.id)}
                    />
                    <span className="min-w-0 truncate">
                      <span className="font-medium">{authorLabel(rev)}</span>{' '}
                      <span className="text-xs text-ink-faint">{formatDateTime(rev.createdAt, appLocale)}</span>
                    </span>
                  </label>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedIds([rev.id]);
                        setCompareWithCurrent(true);
                      }}
                      className="link text-xs"
                    >
                      {historyLabels.compareWithCurrentButton}
                    </button>
                    {canRestore && (
                      <button type="button" disabled={restoringId === rev.id} onClick={() => handleRestore(rev.id)} className="link text-xs">
                        {restoringId === rev.id ? historyLabels.restoring : historyLabels.restoreButton}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {notice && <p className="text-sm text-warning-text">{notice}</p>}

          {compareDiff && (
            <DiffTable
              diff={compareDiff.diff}
              beforeTitle={compareDiff.beforeTitle}
              afterTitle={compareDiff.afterTitle}
              sections={sections}
              locale={locale}
              labels={labels}
              historyLabels={historyLabels}
            />
          )}
        </>
      )}
    </div>
  );
}
