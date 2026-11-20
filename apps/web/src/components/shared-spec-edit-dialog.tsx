'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { LocMap, UiLocale } from '@canonspec/shared';
import { deleteSharedSpec, getSharedSpecConsumers, unlinkAllConsumers, updateSharedSpec } from '@/lib/actions/shared-specs';
import type { SharedSpecDTO } from '@/lib/spec-write/shared-spec-core';
import type { SharedSpecLabels } from '@/components/shared-spec-picker';
import { SharedSpecFormFields } from '@/components/shared-spec-form-fields';
import { formatMessage } from '@/lib/format-message';
import { SpecBacklinks } from '@/components/spec-backlinks';
import { getIncomingRefs } from '@/lib/actions/spec-refs';
import { formatIncomingRefsWarning } from '@/lib/spec-ref-warning';

type ConsumerScreen = { id: string; name: string; status: string; nodeCount: number };

/** Only the slice of SharedSpecLabels this dialog actually reads. Narrowed so a caller that has
 * no picker -- the management screen -- does not have to invent a dozen picker strings to open
 * it; the authoring board keeps passing its full bag, which satisfies this structurally. */
export type SharedSpecEditLabels = Pick<
  SharedSpecLabels,
  | 'editDialogTitle'
  | 'editNameLabel'
  | 'editImpactSummary'
  | 'editApprovedBlockedNotice'
  | 'editSaveButton'
  | 'editSaving'
  | 'editUnlinkAllButton'
  | 'editUnlinkAllSummary'
  | 'editDeleteButton'
  | 'editDeleteBlockedHint'
  | 'editDeleteConfirmPrompt'
  | 'editDeleteConfirmButton'
  | 'editDeleteCancelButton'
  | 'editCloseButton'
  | 'editLoadError'
>;

/**
 * Own overlay (not nested inside spec-form-modal's ModalShell), stacked above it -- editing a
 * shared spec is conceptually a separate action from editing the one node's detail. Blocks
 * Save client-side the instant it learns of an approved consumer screen (a UX layer only --
 * updateSharedSpecCore keeps its own server-side lock regardless, and a rejection from the
 * actual save is shown verbatim if this preview ever goes stale between load and submit).
 *
 * Deliberately reachable from TWO places (spec-form-modal.tsx's "Edit shared spec" link on a
 * linked node, AND shared-spec-picker.tsx's per-row "Manage" link on ANY shared spec,
 * including one with zero consumers) -- and deliberately does NOT depend on the calling node
 * still being linked to stay open. Without that, "unlink all consumers" (below) would unlink
 * the very node this dialog was opened from, the caller's `spec.sharedSpec` would go null, and
 * a dialog whose mount condition was `spec?.sharedSpec` would vanish mid-flow -- taking the
 * one thing (a freshly zero-consumer SharedSpec) that made Delete reachable with it.
 */
export function SharedSpecEditDialog({
  sharedSpec,
  languages,
  labels,
  logicLabel,
  onClose,
  onUpdated,
  onUnlinkedAll,
  onDeleted,
  editedScreenId,
}: {
  // Only what this dialog actually needs to seed its editable state -- a caller opening it
  // from a SpecDetailDTO's `sharedSpec` field has neither `projectId` nor `updatedAt` handy
  // (Phase 7 concerns, not this dialog's); a caller opening it from a SharedSpecDTO (the
  // picker's "Manage" link) has a strict superset, which satisfies this just as well.
  sharedSpec: { id: string; code: string; name: string; logic: LocMap };
  labels: SharedSpecEditLabels;
  languages: string[];
  logicLabel: string;
  onClose: () => void;
  // `updatedNodeIds` lets the caller patch every locally-known node's SpecDetailDTO in one
  // pass -- the fan-out can touch nodes on OTHER screens too, which the caller simply has no
  // state for and skips.
  onUpdated: (result: { sharedSpec: SharedSpecDTO; updatedNodeIds: string[] }) => void;
  onUnlinkedAll: (unlinkedNodeIds: string[]) => void;
  onDeleted: (id: string) => void;
  // The screen this dialog was opened from (a spec form). Its version records the edit as the
  // person's own; the other consumer screens record it as `shared`. Unset on the shared spec list.
  editedScreenId?: string;
}) {
  const refsT = useTranslations('SpecRefs');
  const locale = useLocale() as UiLocale;
  const [name, setName] = useState(sharedSpec.name);
  const [logic, setLogic] = useState<LocMap>(sharedSpec.logic);
  const [consumers, setConsumers] = useState<{ nodeCount: number; screens: ConsumerScreen[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [unlinkingAll, setUnlinkingAll] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSharedSpecConsumers(sharedSpec.id).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setLoadError(labels.editLoadError);
        return;
      }
      setLoadError(null);
      setConsumers(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [sharedSpec.id, labels.editLoadError]);

  // Re-fetch after "unlink all" (below) -- its count may now be zero, which is what enables
  // Delete. Deliberately not reused by the mount effect above: that one needs its own
  // cancellation guard against an unmount racing the request, which this simpler call site
  // (always fired after an awaited action already completed) doesn't need.
  async function refreshConsumers() {
    const result = await getSharedSpecConsumers(sharedSpec.id);
    if (!result.success) {
      setLoadError(labels.editLoadError);
      return;
    }
    setLoadError(null);
    setConsumers(result.data);
  }

  const approvedScreens = consumers?.screens.filter((s) => s.status === 'approved') ?? [];
  const hasApprovedConsumer = approvedScreens.length > 0;
  const blockedNodeCount = approvedScreens.reduce((sum, s) => sum + s.nodeCount, 0);
  const unlinkableNodeCount = (consumers?.nodeCount ?? 0) - blockedNodeCount;

  // Only ever send the fields the user actually touched. Not an optimisation: the
  // approved-screen lock guards CONTENT, so a patch that always carried `logic` would be
  // rejected on an approved consumer even when the user had only fixed a typo in the name --
  // making the one edit the lock deliberately permits unreachable from this dialog.
  const nameChanged = name.trim() !== sharedSpec.name;
  const logicChanged = logic.vi !== sharedSpec.logic.vi || logic.en !== sharedSpec.logic.en || logic.ja !== sharedSpec.logic.ja;
  const hasChanges = nameChanged || logicChanged;
  // A rename stays available on an approved consumer; only the content half is locked. The
  // server enforces this regardless -- this just stops the button promising a rejection.
  const blockedByApproved = logicChanged && hasApprovedConsumer;

  async function handleSave() {
    setSaving(true);
    setSaveError(null);
    const result = await updateSharedSpec(
      sharedSpec.id,
      {
        ...(nameChanged ? { name: name.trim() } : {}),
        ...(logicChanged ? { logic } : {}),
      },
      editedScreenId,
    );
    setSaving(false);
    if (!result.success) {
      setSaveError(result.error);
      return;
    }
    onUpdated(result.data);
  }

  async function handleUnlinkAll() {
    setUnlinkingAll(true);
    setSaveError(null);
    const result = await unlinkAllConsumers(sharedSpec.id);
    setUnlinkingAll(false);
    if (!result.success) {
      setSaveError(result.error);
      return;
    }
    onUnlinkedAll(result.data.unlinkedNodeIds);
    await refreshConsumers(); // may now be zero, enabling Delete
  }

  async function handleDelete() {
    const incoming = await getIncomingRefs([`shared:${sharedSpec.id}`], locale);
    if (incoming.success && incoming.data.length > 0 && !window.confirm(formatIncomingRefsWarning(incoming.data, refsT))) return;
    setDeleting(true);
    setSaveError(null);
    const result = await deleteSharedSpec(sharedSpec.id);
    setDeleting(false);
    if (!result.success) {
      setSaveError(result.error);
      return;
    }
    onDeleted(sharedSpec.id);
  }

  return (
    <div className="animate-fade-in fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="animate-dialog-in w-full max-w-lg rounded-md bg-surface p-4 shadow-pop" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">
            {labels.editDialogTitle} · {sharedSpec.code}
          </h2>
          <button type="button" onClick={onClose} className="btn btn-sm btn-ghost">
            {labels.editCloseButton}
          </button>
        </div>

        <SharedSpecFormFields
          name={name}
          logic={logic}
          onNameChange={setName}
          onLogicChange={setLogic}
          languages={languages}
          labels={{ nameLabel: labels.editNameLabel, logicLabel }}
        />

        {loadError && <p className="mb-2 text-sm text-danger-text">{loadError}</p>}
        {consumers && (
          <div className="mb-3 rounded-md border border-line bg-surface-2/50 p-2 text-xs text-ink-muted">
            <p className="font-medium">
              {formatMessage(labels.editImpactSummary, { nodeCount: consumers.nodeCount, screenCount: consumers.screens.length })}
            </p>
            {consumers.screens.length > 0 && (
              <ul className="mt-1 list-inside list-disc">
                {consumers.screens.map((s) => (
                  <li key={s.id}>
                    {s.name} <span className="tabular-nums">({s.nodeCount})</span>
                    {s.status === 'approved' && <span className="tag tag-warning ml-1">{s.status}</span>}
                  </li>
                ))}
              </ul>
            )}
            {consumers.nodeCount > 0 && (
              <div className="mt-2 flex items-center gap-2">
                <button type="button" disabled={unlinkingAll || unlinkableNodeCount === 0} onClick={handleUnlinkAll} className="btn btn-xs btn-outline">
                  {labels.editUnlinkAllButton}
                </button>
                <span>{formatMessage(labels.editUnlinkAllSummary, { unlinkCount: unlinkableNodeCount, blockedCount: blockedNodeCount })}</span>
              </div>
            )}
          </div>
        )}
        <SpecBacklinks refKey={`shared:${sharedSpec.id}`} />
        {hasApprovedConsumer && (
          <p className="mb-3 text-sm text-danger-text">
            {formatMessage(labels.editApprovedBlockedNotice, { screens: approvedScreens.map((s) => s.name).join(', ') })}
          </p>
        )}
        {saveError && <p className="mb-3 text-sm text-danger-text">{saveError}</p>}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-1">
            {!confirmingDelete ? (
              <button
                type="button"
                disabled={!consumers || consumers.nodeCount > 0}
                onClick={() => setConfirmingDelete(true)}
                className="btn btn-sm btn-danger"
              >
                {labels.editDeleteButton}
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-xs text-danger-text">{labels.editDeleteConfirmPrompt}</span>
                <button type="button" disabled={deleting} onClick={handleDelete} className="btn btn-sm btn-danger">
                  {labels.editDeleteConfirmButton}
                </button>
                <button type="button" onClick={() => setConfirmingDelete(false)} className="btn btn-sm btn-ghost">
                  {labels.editDeleteCancelButton}
                </button>
              </div>
            )}
            {consumers && consumers.nodeCount > 0 && !confirmingDelete && (
              <p className="text-xs text-ink-faint">{formatMessage(labels.editDeleteBlockedHint, { count: consumers.nodeCount })}</p>
            )}
          </div>
          <button type="button" disabled={saving || !hasChanges || blockedByApproved} onClick={handleSave} className="btn btn-sm btn-primary">
            {saving ? labels.editSaving : labels.editSaveButton}
          </button>
        </div>
      </div>
    </div>
  );
}
