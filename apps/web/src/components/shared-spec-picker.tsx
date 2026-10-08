'use client';

import { useEffect, useState } from 'react';
import { locHasText, specLanguageLabel, writtenLanguages, type UiLocale, type LocMap } from '@screen-spec/shared';
import { LocPreview, type LocPreviewLabels } from '@/components/loc-preview';
import { createSharedSpec, linkSpecToShared, listSharedSpecs } from '@/lib/actions/shared-specs';
import type { SharedSpecDTO } from '@/lib/spec-write/shared-spec-core';
import type { NodeDTO, SpecDetailDTO } from '@/lib/node-dto';

// Shared between the picker and the edit dialog (Phase 5, 2026-08-29-shared-spec-reuse) --
// its own label bag, same pattern as CommentThreadLabels/SpecHistoryLabels, kept out of the
// already-large `Labels` record in authoring-board.tsx.
export type SharedSpecLabels = {
  badge: string; // "{code} · {name}"
  useButton: string;
  editButton: string;
  unlinkButton: string;
  pickerTitle: string;
  pickerSearchPlaceholder: string;
  pickerEmptyHint: string;
  pickerUseButton: string;
  linkLosesTranslationsWarning: string;
  linkLosesTranslationsConfirm: string;
  linkLosesTranslationsCancel: string;
  pickerCancelButton: string;
  pickerCreateNewLabel: string;
  pickerCreateNamePlaceholder: string;
  pickerCreateButton: string;
  pickerCreating: string;
  pickerLoadError: string;
  pickerManageButton: string;
  editDialogTitle: string;
  editNameLabel: string;
  editImpactSummary: string; // "{nodeCount} ... {screenCount} ..."
  editApprovedBlockedNotice: string; // "{screens}"
  editSaveButton: string;
  editSaving: string;
  editUnlinkAllButton: string;
  editUnlinkAllSummary: string; // "{unlinkCount} ... {blockedCount} ..."
  editDeleteButton: string;
  editDeleteBlockedHint: string; // "{count}"
  editDeleteConfirmPrompt: string;
  editDeleteConfirmButton: string;
  editDeleteCancelButton: string;
  editCloseButton: string;
  editLoadError: string;
};

/** Inline panel (not a nested modal) shown under the item's spec-logic editor while open -- same
 * dashed-border-panel convention spec-form-modal.tsx already uses for its new-section
 * affordance, so linking doesn't require stacking a second overlay on top of the edit modal. */
export function SharedSpecPicker({
  projectId,
  nodeId,
  currentLogic,
  locale,
  primaryLanguage,
  locPreviewLabels,
  labels,
  onLinked,
  onCancel,
  onManage,
}: {
  projectId: string;
  nodeId: string;
  // The node's OWN current text, offered as the starting point when creating a new shared
  // spec -- promoting an already-written rule shouldn't require retyping it.
  currentLogic: LocMap;
  locale: UiLocale;
  primaryLanguage: string;
  locPreviewLabels: LocPreviewLabels;
  labels: SharedSpecLabels;
  onLinked: (result: { node: NodeDTO; spec: SpecDetailDTO }) => void;
  onCancel: () => void;
  // Opens SharedSpecEditDialog for a listed row WITHOUT linking it to the current node -- an
  // entry point to edit/delete a SharedSpec this node isn't (or isn't yet) linked to. That
  // matters most for a zero-consumer one, which no linked node exists to open "Edit shared
  // spec" from at all. Zero consumers is a NORMAL state, not the failed-create leftover this
  // comment used to call an orphan: a shared spec is authored ahead of any spec item on the
  // management screen and stays unlinked until someone links it (docs/adr/0001).
  onManage: (sharedSpec: SharedSpecDTO) => void;
}) {
  const [items, setItems] = useState<SharedSpecDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [creatingName, setCreatingName] = useState('');
  const [creating, setCreating] = useState(false);
  // A shared spec's content replaces this item's, wholesale -- that is the invariant, not an
  // oversight (ADR 0002). So linking to one that is written in fewer languages than this item
  // deletes the difference, and the only honest thing to do is name what goes before it goes.
  const [confirmLoss, setConfirmLoss] = useState<{ sharedSpec: SharedSpecDTO; languages: string[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    listSharedSpecs(projectId).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setLoadError(labels.pickerLoadError);
        return;
      }
      setItems(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, labels.pickerLoadError]);

  const filtered = (items ?? []).filter((s) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
  });

  function languagesLostBy(sharedSpec: SharedSpecDTO): string[] {
    return writtenLanguages(currentLogic).filter((language) => !locHasText(sharedSpec.logic, language));
  }

  function requestUse(sharedSpec: SharedSpecDTO) {
    const lost = languagesLostBy(sharedSpec);
    if (lost.length > 0) {
      setConfirmLoss({ sharedSpec, languages: lost });
      return;
    }
    void handleUse(sharedSpec.id);
  }

  async function handleUse(sharedSpecId: string) {
    setConfirmLoss(null);
    setLinkingId(sharedSpecId);
    setActionError(null);
    const result = await linkSpecToShared(nodeId, sharedSpecId);
    setLinkingId(null);
    if (!result.success) {
      setActionError(result.error);
      return;
    }
    onLinked(result.data);
  }

  async function handleCreateAndLink() {
    const name = creatingName.trim();
    if (!name) return;
    setCreating(true);
    setActionError(null);
    const created = await createSharedSpec(projectId, name, currentLogic);
    if (!created.success) {
      setCreating(false);
      setActionError(created.error);
      return;
    }
    const linked = await linkSpecToShared(nodeId, created.data.id);
    setCreating(false);
    if (!linked.success) {
      setActionError(linked.error);
      return;
    }
    onLinked(linked.data);
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border border-dashed border-line-strong p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{labels.pickerTitle}</p>
        <button type="button" onClick={onCancel} className="btn btn-sm btn-ghost">
          {labels.pickerCancelButton}
        </button>
      </div>

      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={labels.pickerSearchPlaceholder}
        className="input input-sm"
      />

      {loadError && <p className="text-sm text-danger-text">{loadError}</p>}
      {actionError && <p className="text-sm text-danger-text">{actionError}</p>}

      {confirmLoss && (
        <div className="flex flex-col gap-2 rounded-md border border-line-strong bg-warning-soft p-2 text-sm text-warning-text">
          <p>
            {labels.linkLosesTranslationsWarning
              .replaceAll('{code}', confirmLoss.sharedSpec.code)
              .replaceAll('{languages}', confirmLoss.languages.map(specLanguageLabel).join(', '))}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void handleUse(confirmLoss.sharedSpec.id)} className="btn btn-sm btn-outline">
              {labels.linkLosesTranslationsConfirm}
            </button>
            <button type="button" onClick={() => setConfirmLoss(null)} className="btn btn-sm btn-ghost">
              {labels.linkLosesTranslationsCancel}
            </button>
          </div>
        </div>
      )}

      {items && filtered.length === 0 && !query.trim() && <p className="text-xs text-ink-faint">{labels.pickerEmptyHint}</p>}

      {items && filtered.length > 0 && (
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
          {filtered.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-2 rounded-md border border-line p-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {s.code} · {s.name}
                </p>
                <p className="truncate text-xs text-ink-faint">
                  <LocPreview loc={s.logic} language={locale} primaryLanguage={primaryLanguage} labels={locPreviewLabels} />
                </p>
              </div>
              <button type="button" onClick={() => onManage(s)} className="btn btn-sm btn-ghost shrink-0">
                {labels.pickerManageButton}
              </button>
              <button
                type="button"
                disabled={linkingId === s.id}
                onClick={() => requestUse(s)}
                className="btn btn-sm btn-outline shrink-0"
              >
                {labels.pickerUseButton}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-2 border-t border-line pt-2">
        <p className="text-xs font-medium text-ink-muted">{labels.pickerCreateNewLabel}</p>
        <div className="flex gap-2">
          <input
            value={creatingName}
            onChange={(e) => setCreatingName(e.target.value)}
            placeholder={labels.pickerCreateNamePlaceholder}
            className="input input-sm flex-1"
          />
          <button
            type="button"
            disabled={creating || !creatingName.trim()}
            onClick={handleCreateAndLink}
            className="btn btn-sm btn-primary shrink-0"
          >
            {creating ? labels.pickerCreating : labels.pickerCreateButton}
          </button>
        </div>
      </div>
    </div>
  );
}
