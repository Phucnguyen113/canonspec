'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ITEM_TYPES, type ItemType, type Loc, type UiLocale, type SpecRevisionSnapshot, type LocMap, type PlainRuleCodeHit, isRuleNameTooLong, locTextOrAny, specLanguageLabel } from '@canonspec/shared';
import { NODE_STATUSES, type NodeDTO, type NodeStatus, type SectionDTO, type SpecDetailDTO } from '@/lib/node-dto';
import type { Labels, OpenedSpec, PendingCreate } from '@/components/authoring-board';
import { CommentThread, type CommentThreadLabels } from '@/components/comment-thread';
import { SpecHistory, type SpecHistoryLabels } from '@/components/spec-history';
import type { NodeCommentDTO } from '@/lib/review-dto';
import type { LocPreviewLabels } from '@/components/loc-preview';
import { SharedSpecPicker, type SharedSpecLabels } from '@/components/shared-spec-picker';
import { SharedSpecEditDialog } from '@/components/shared-spec-edit-dialog';
import { unlinkSpec } from '@/lib/actions/shared-specs';
import type { SharedSpecDTO } from '@/lib/spec-write/shared-spec-core';
import { AcForNode, type AcForNodeData } from '@/components/ac/ac-for-node';
import { SpecBacklinks } from '@/components/spec-backlinks';
import { SpecMarkdownField } from '@/components/spec-markdown-field';
import { CopyItemLinkButton } from '@/components/copy-item-link-button';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { draftToKeep, formSnapshot, presenceOnNode } from '@/lib/realtime/client-logic';

// Data-entry fields (required/min/max/default/formatPlaceholder) only make sense for
// item types that actually take a value -- e.g. an Icon or Button has nothing to validate.
const DATA_ENTRY_TYPES: ItemType[] = ['Textbox', 'Dropdown', 'Checkbox', 'Radio'];

// Nothing written in any language -- not three blank strings, which claimed a project
// writes in exactly those three.
const EMPTY_LOC: Loc = {};

function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}

// The submit buttons live in the modal footer, outside the <form> they submit -- the footer is
// a sibling of the scrolling body, not a descendant of the form. HTML's `form` attribute is
// what ties them back together. Create and edit never mount at once (see the `mode` ternary),
// but they get distinct ids anyway so a stray double-mount can't cross-submit.
/** One input per language the project writes spec content in, in the configured order.
 *
 * Replaces four hand-copied vi/en/ja triples. The important part is not the deduplication: it
 * is that a project adding Korean gets a Korean field with no deploy, and a project that only
 * writes Vietnamese stops being shown two boxes it will never fill. Only the primary language
 * is required -- the rest are translations, and nothing in this app blocks on them.
 *
 * The label comes from SPEC_LANGUAGES rather than from a per-language message key, because a
 * message catalogue cannot have a key for a language it has never heard of. */
function LocFields({
  languages,
  primaryLanguage,
  fieldPrefix,
  legend,
  value,
  defaultText,
  disabled,
  omitName,
  optional,
  autoFocusPrimary,
  onChange,
}: {
  languages: string[];
  primaryLanguage: string;
  fieldPrefix: 'name' | 'section_name';
  legend: string;
  value?: LocMap;
  defaultText?: string;
  disabled?: boolean;
  omitName?: boolean;
  // Set where these fields sit inside a larger <form> but are not part of submitting it -- the
  // inline "new section" block. A nameless control still takes part in constraint validation,
  // so leaving `required` on would let an abandoned sub-form block the save of the item around it.
  optional?: boolean;
  autoFocusPrimary?: boolean;
  onChange?: (next: LocMap) => void;
}) {
  return (
    <div className="grid gap-3">
      {languages.map((language) => {
        const isPrimary = language === primaryLanguage;
        const label = `${legend} (${specLanguageLabel(language)})`;
        const name = omitName ? undefined : `${fieldPrefix}_${language}`;
        const text = value?.[language] ?? defaultText ?? '';
        const shared = {
          name,
          required: isPrimary && !disabled && !optional,
          disabled,
          className: 'input',
          autoFocus: autoFocusPrimary && isPrimary,
        };
        return (
          <label className="field" key={language}>
            {label}
            <input
              {...shared}
              {...(onChange ? { value: text, onChange: (e) => onChange({ ...value, [language]: e.target.value }) } : { defaultValue: text })}
            />
          </label>
        );
      })}
    </div>
  );
}

function GroupHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-xs font-semibold tracking-wide text-ink-faint uppercase">{children}</h3>
  );
}

export type NewSectionValues = { code: string; name: LocMap };

const CREATE_FORM_ID = 'spec-create-form';
const EDIT_FORM_ID = 'spec-edit-form';

export const STATUS_LABEL_KEY: Record<NodeStatus, 'statusDraft' | 'statusReview' | 'statusApproved'> = {
  draft: 'statusDraft',
  review: 'statusReview',
  approved: 'statusApproved',
};

export function SpecFormModal({
  labels,
  locale,
  specLanguages,
  primaryLanguage,
  locPreviewLabels,
  canMutate,
  pending,
  selectedItem,
  itemDeleted,
  formSource,
  onShowLatest,
  selectedItemLinkPath,
  sections,
  specs,
  creating,
  createError,
  onCreateSubmit,
  onCancelCreate,
  savingDetail,
  detailError,
  formItemType,
  onFormItemTypeChange,
  onSaveDetail,
  plainRuleCodes,
  onLinkPlainRuleCodes,
  onCloseEdit,
  newSectionOpen,
  onToggleNewSection,
  creatingSection,
  sectionError,
  onCreateSection,
  currentUserId,
  canResolveAnyComment,
  commentsByNodeId,
  onCommentChanged,
  commentLabels,
  onRevisionRestored,
  historyLabels,
  projectId,
  screenId,
  sharedSpecLabels,
  onSharedSpecLinkChanged,
  onSharedSpecUpdated,
  onSharedSpecUnlinkedAll,
  acForNode,
}: {
  labels: Labels;
  locale: UiLocale;
  // Only this language's field is required; the rest are translations, filled in later.
  specLanguages: string[];
  primaryLanguage: string;
  locPreviewLabels: LocPreviewLabels;
  // Reviewer role (Phase 4): edit mode renders read-only (disabled fields, no save/new-section
  // affordance). Create mode never actually opens for a reviewer (authoring-board.tsx keeps
  // `pending` from ever being set), so it isn't specially handled here.
  canMutate: boolean;
  pending: PendingCreate | null;
  selectedItem: NodeDTO | null;
  // The open item is gone from the board (deleted elsewhere): `selectedItem` is then the form's
  // snapshot, shown read-only so the draft can still be copied.
  itemDeleted: boolean;
  // What the edit form shows: the item as it was when opened (or last saved by this author),
  // which can be older than `selectedItem` once someone else saves.
  formSource: OpenedSpec | null;
  onShowLatest: () => void;
  // Base-path-prefixed share path of the selected item (view or curate, per itemLinkTarget).
  selectedItemLinkPath: string | null;
  sections: SectionDTO[];
  specs: Record<string, SpecDetailDTO>;
  creating: boolean;
  createError: string | null;
  onCreateSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  onCancelCreate: () => void;
  savingDetail: boolean;
  detailError: string | null;
  formItemType: ItemType | null;
  onFormItemTypeChange: (type: ItemType) => void;
  onSaveDetail: (e: React.FormEvent<HTMLFormElement>) => void;
  plainRuleCodes: PlainRuleCodeHit[];
  onLinkPlainRuleCodes: () => Promise<string | null>;
  onCloseEdit: () => void;
  newSectionOpen: boolean;
  onToggleNewSection: () => void;
  creatingSection: boolean;
  sectionError: string | null;
  onCreateSection: (values: NewSectionValues) => Promise<SectionDTO | null>;
  // Comment thread (Phase 5): every role can read/post, so these travel unconditionally
  // (unlike canMutate, which gates spec-content edits only).
  currentUserId: string;
  canResolveAnyComment: boolean;
  commentsByNodeId: Record<string, NodeCommentDTO[]>;
  onCommentChanged: (comment: NodeCommentDTO) => void;
  commentLabels: CommentThreadLabels;
  // Version history (Phase 6): restoring re-runs saveSpecDetail server-side, so the result
  // shape matches onSaveDetail's -- the parent merges it into `items`/`specs` the same way.
  onRevisionRestored: (result: { node: NodeDTO; spec: SpecDetailDTO }) => void;
  historyLabels: SpecHistoryLabels;
  // SharedSpec link/unlink/edit (Phase 5, 2026-08-29-shared-spec-reuse).
  projectId: string;
  /** The screen this form belongs to: a shared-spec edit from here is versioned as this screen's own. */
  screenId: string;
  sharedSpecLabels: SharedSpecLabels;
  onSharedSpecLinkChanged: (result: { node: NodeDTO; spec: SpecDetailDTO }) => void;
  onSharedSpecUpdated: (result: { sharedSpec: SharedSpecDTO; updatedNodeIds: string[] }) => void;
  onSharedSpecUnlinkedAll: (unlinkedNodeIds: string[]) => void;
  acForNode: AcForNodeData;
}) {
  // Create wins if both are set, matching the ternary precedence this replaces.
  const mode = pending ? 'create' : selectedItem && formSource ? 'edit' : null;
  // A deleted item's form turns read-only, but its draft is still the author's to copy.
  const fieldsEditable = canMutate && !itemDeleted;
  if (mode == null) return null;
  const onClose = mode === 'create' ? onCancelCreate : onCloseEdit;
  const closeLabel = mode === 'create' ? labels.cancelButton : labels.closeEditorButton;

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <p className="mr-auto text-base font-semibold">
        {mode === 'create' ? labels.createFormTitle : labels.editorTitle}
      </p>
      {mode === 'edit' && selectedItemLinkPath && (
        <CopyItemLinkButton
          // Keyed so a "Copied" or failed state never carries over to the next item opened.
          key={selectedItemLinkPath}
          path={selectedItemLinkPath}
          labels={{ copy: labels.copyLinkButton, copied: labels.linkCopiedButton, failed: labels.copyLinkFailed }}
        />
      )}
      <button type="button" onClick={onClose} aria-label={closeLabel} className="btn btn-sm btn-ghost">
        &#215;
      </button>
    </div>
  );

  const footer = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {mode === 'create'
        ? createError && <p className="mr-auto text-sm text-danger-text">{createError}</p>
        : detailError && <p className="mr-auto text-sm text-danger-text">{detailError}</p>}
      <button type="button" onClick={onClose} className="btn btn-outline">
        {closeLabel}
      </button>
      {mode === 'create' ? (
        <button type="submit" form={CREATE_FORM_ID} disabled={creating} className="btn btn-primary">
          {creating ? labels.creating : labels.createButton}
        </button>
      ) : (
        // Reviewers get no save affordance at all -- same gate as the disabled fields below.
        fieldsEditable && (
          <button type="submit" form={EDIT_FORM_ID} disabled={savingDetail} className="btn btn-primary">
            {savingDetail ? labels.saving : labels.saveButton}
          </button>
        )
      )}
    </div>
  );

  return (
    // Keyed by the open target so switching targets (or reopening after a close) always
    // mounts a fresh SlidePanelShell -- that's what drives the enter animation, rather than an
    // effect branch that resets state back to closed while still mounted.
    <SlidePanelShell
      key={mode === 'create' ? (pending!.figmaNodeId ?? 'manual') : selectedItem!.id}
      onClose={onClose}
      header={header}
      footer={footer}
    >
        {mode === 'create' && pending && (
          <form
            id={CREATE_FORM_ID}
            key={pending.figmaNodeId ?? 'manual'}
            onSubmit={onCreateSubmit}
            className="flex flex-col gap-3"
          >
            <LocFields
              languages={specLanguages}
              primaryLanguage={primaryLanguage}
              fieldPrefix="name"
              legend={labels.nameLabel}
              defaultText={pending.suggestedName}
              autoFocusPrimary
            />
            <label className="field">
              {labels.itemTypeLabel}
              <select
                name="itemType"
                defaultValue={pending.suggestedType}
                className="input"
              >
                {ITEM_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </label>
          </form>
        )}

        {mode === 'edit' && selectedItem && formSource && (
          // Keyed so the controlled state inside (selected section, section draft) resets when
          // a different item is opened -- SlidePanelShell's own key can't do that from out here.
          <SpecEditForm
            key={selectedItem.id}
            formItem={formSource.item}
            formSpec={formSource.spec}
            load={formSource.load}
            logicLoad={formSource.logicLoad}
            itemDeleted={itemDeleted}
            draftable={canMutate}
            onShowLatest={onShowLatest}
            labels={labels}
            locale={locale}
            specLanguages={specLanguages}
            primaryLanguage={primaryLanguage}
            locPreviewLabels={locPreviewLabels}
            canMutate={fieldsEditable}
            selectedItem={selectedItem}
            sections={sections}
            specs={specs}
            formItemType={formItemType}
            onFormItemTypeChange={onFormItemTypeChange}
            onSaveDetail={onSaveDetail}
            plainRuleCodes={plainRuleCodes}
            onLinkPlainRuleCodes={onLinkPlainRuleCodes}
            newSectionOpen={newSectionOpen}
            onToggleNewSection={onToggleNewSection}
            creatingSection={creatingSection}
            sectionError={sectionError}
            onCreateSection={onCreateSection}
            currentUserId={currentUserId}
            canResolveAnyComment={canResolveAnyComment}
            comments={commentsByNodeId[selectedItem.id] ?? []}
            onCommentChanged={onCommentChanged}
            commentLabels={commentLabels}
            onRevisionRestored={onRevisionRestored}
            historyLabels={historyLabels}
            projectId={projectId}
            screenId={screenId}
            sharedSpecLabels={sharedSpecLabels}
            onSharedSpecLinkChanged={onSharedSpecLinkChanged}
            onSharedSpecUpdated={onSharedSpecUpdated}
            onSharedSpecUnlinkedAll={onSharedSpecUnlinkedAll}
            acForNode={acForNode}
          />
        )}
    </SlidePanelShell>
  );
}

// Split out of SpecFormModal so its controlled state (selected section, in-progress new
// section) is keyed by node id and resets on its own when a different item is opened.
function SpecEditForm({
  labels,
  locale,
  specLanguages,
  primaryLanguage,
  locPreviewLabels,
  canMutate,
  selectedItem,
  formItem,
  formSpec,
  load,
  logicLoad,
  itemDeleted,
  draftable,
  onShowLatest,
  sections,
  specs,
  formItemType,
  onFormItemTypeChange,
  onSaveDetail,
  plainRuleCodes,
  onLinkPlainRuleCodes,
  newSectionOpen,
  onToggleNewSection,
  creatingSection,
  sectionError,
  onCreateSection,
  currentUserId,
  canResolveAnyComment,
  comments,
  onCommentChanged,
  commentLabels,
  onRevisionRestored,
  historyLabels,
  projectId,
  screenId,
  sharedSpecLabels,
  onSharedSpecLinkChanged,
  onSharedSpecUpdated,
  onSharedSpecUnlinkedAll,
  acForNode,
}: {
  labels: Labels;
  locale: UiLocale;
  specLanguages: string[];
  primaryLanguage: string;
  locPreviewLabels: LocPreviewLabels;
  canMutate: boolean;
  /** Live item: comments, history and the version check read this. */
  selectedItem: NodeDTO;
  /** What the form fields were loaded from (see SpecFormModal's `formSource`). */
  formItem: NodeDTO;
  formSpec: SpecDetailDTO | null;
  /** Re-keys the whole form (see OpenedSpec). */
  load: number;
  /** Re-keys only the logic editor (see OpenedSpec). */
  logicLoad: number;
  itemDeleted: boolean;
  /** The author could edit this form (false for a reviewer): only then is there a draft to copy. */
  draftable: boolean;
  onShowLatest: () => void;
  sections: SectionDTO[];
  specs: Record<string, SpecDetailDTO>;
  formItemType: ItemType | null;
  onFormItemTypeChange: (type: ItemType) => void;
  onSaveDetail: (e: React.FormEvent<HTMLFormElement>) => void;
  plainRuleCodes: PlainRuleCodeHit[];
  onLinkPlainRuleCodes: () => Promise<string | null>;
  newSectionOpen: boolean;
  onToggleNewSection: () => void;
  creatingSection: boolean;
  sectionError: string | null;
  onCreateSection: (values: NewSectionValues) => Promise<SectionDTO | null>;
  currentUserId: string;
  canResolveAnyComment: boolean;
  comments: NodeCommentDTO[];
  onCommentChanged: (comment: NodeCommentDTO) => void;
  commentLabels: CommentThreadLabels;
  onRevisionRestored: (result: { node: NodeDTO; spec: SpecDetailDTO }) => void;
  historyLabels: SpecHistoryLabels;
  projectId: string;
  /** The screen this form belongs to: a shared-spec edit from here is versioned as this screen's own. */
  screenId: string;
  sharedSpecLabels: SharedSpecLabels;
  onSharedSpecLinkChanged: (result: { node: NodeDTO; spec: SpecDetailDTO }) => void;
  onSharedSpecUpdated: (result: { sharedSpec: SharedSpecDTO; updatedNodeIds: string[] }) => void;
  onSharedSpecUnlinkedAll: (unlinkedNodeIds: string[]) => void;
  acForNode: AcForNodeData;
}) {
  const realtimeT = useTranslations('Realtime');
  const realtime = useRealtime();
  // Keyed on the load, never on text or version: neither a refresh carrying someone else's save
  // nor the author's own write may remount the fields (that would wipe the draft); `stale` raises
  // the banner.
  const snapshot = formSnapshot(selectedItem.id, load, formItem.contentVersion, selectedItem.contentVersion);
  const formRef = useRef<HTMLFormElement>(null);
  // "Your draft": what was in the fields when the author chose to load the newer version.
  const [draftCopy, setDraftCopy] = useState<string | null>(null);
  // Controlled so a freshly created section can be selected without touching the DOM.
  const [sectionId, setSectionId] = useState(formItem.sectionId ?? '');
  // Soft warning only for business rules (specScope 'screen'): the name is what a chip shows.
  // Tracked live, but the field stays a plain named input -- saving is never blocked.
  const isRule = formItem.specScope === 'screen';
  const [liveName, setLiveName] = useState<LocMap>(formItem.itemName);
  const [sectionDraft, setSectionDraft] = useState<NewSectionValues>({ code: '', name: {} });
  // The <form> below remounts on a new snapshot key (open, "load latest", restore); the controlled
  // field state that lives out here has to follow it, during render like the board's resets.
  const [stateKey, setStateKey] = useState(snapshot.key);
  if (stateKey !== snapshot.key) {
    setStateKey(snapshot.key);
    setSectionId(formItem.sectionId ?? '');
    setLiveName(formItem.itemName);
    setSectionDraft({ code: '', name: {} });
  }

  const others = presenceOnNode(realtime.members, selectedItem.id, realtime.selfUserId);
  const savedBy = snapshot.stale ? realtime.lastSaveBy(selectedItem.id) : null;
  const nameOf = (name: string) => name || realtimeT('someone');

  // What the author typed in the logic editor, tagged with the editor instance it came from (a
  // remounted editor starts over from its defaultValue). Tracked from onChange, not read from the
  // editor's hidden inputs: those are not rendered while it is read-only, which is exactly the
  // state a deleted item's form is in when its draft gets captured.
  const logicEditorKey = `${snapshot.key}:${formSpec?.sharedSpec?.id ?? 'none'}:${logicLoad}`;
  const logicDraft = useRef<{ key: string; texts: LocMap } | null>(null);

  // Copies what is in the name/logic fields into the "your draft" box, before anything replaces
  // them. Names come from the elements, not FormData, which skips the disabled fields of a deleted item.
  function captureDraft() {
    const form = formRef.current;
    if (!draftable || !form) return;
    const read = (name: string) => {
      const el = form.elements.namedItem(name);
      return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : '';
    };
    const typedLogic = logicDraft.current?.key === logicEditorKey ? logicDraft.current.texts : null;
    // A linked item's logic is read-only shared text, never a draft.
    const loadedLogic = (language: string) => (formSpec?.sharedSpec ? '' : (formSpec?.logic[language] ?? ''));
    const draft = draftToKeep(
      specLanguages.map((language) => ({
        language: specLanguageLabel(language),
        name: read(`name_${language}`),
        logic: formSpec?.sharedSpec ? '' : (typedLogic?.[language] ?? loadedLogic(language)),
      })),
      specLanguages.map((language) => ({ language: specLanguageLabel(language), name: formItem.itemName[language] ?? '', logic: loadedLogic(language) })),
      { name: labels.nameLabel, logic: labels.logicLabel },
    );
    // A later capture with nothing typed keeps the earlier copy.
    if (draft) setDraftCopy(draft);
  }

  function handleShowLatest() {
    captureDraft();
    onShowLatest();
  }

  // Deleted under the author: keep what they typed where it can be copied.
  const onDeleted = useEffectEvent(captureDraft);
  useEffect(() => {
    if (itemDeleted) onDeleted();
  }, [itemDeleted]);
  // Code plus the primary language: the same bar createSectionCore enforces.
  const sectionDraftComplete = sectionDraft.code.trim() !== '' && (sectionDraft.name[primaryLanguage] ?? '').trim() !== '';

  async function handleCreateSectionClick() {
    const created = await onCreateSection(sectionDraft);
    if (!created) return;
    setSectionId(created.id);
    setSectionDraft({ code: '', name: {} });
  }

  // SharedSpec link/unlink/edit (Phase 5). `sharedSpecPickerOpen` gates the inline picker
  // (only ever shown when unlinked). `sharedSpecEditTarget` gates the edit dialog -- captured
  // once, at open time, into its OWN state rather than derived live from `spec?.sharedSpec`.
  // This is deliberate: the dialog's "unlink all consumers" can unlink the very node whose
  // form this is, which would null out `spec.sharedSpec` -- if the dialog's mount condition
  // read that live value, it would vanish mid-flow, taking the one thing (a freshly
  // zero-consumer SharedSpec) that makes Delete reachable with it.
  const [sharedSpecPickerOpen, setSharedSpecPickerOpen] = useState(false);
  const [sharedSpecEditTarget, setSharedSpecEditTarget] = useState<{ id: string; code: string; name: string; logic: LocMap } | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);

  async function handleUnlink() {
    setUnlinking(true);
    setUnlinkError(null);
    const result = await unlinkSpec(selectedItem.id);
    setUnlinking(false);
    if (!result.success) {
      setUnlinkError(result.error);
      return;
    }
    onSharedSpecLinkChanged(result.data);
  }

  const spec = specs[selectedItem.id];
  const currentSnapshot: SpecRevisionSnapshot = {
    itemName: selectedItem.itemName,
    itemType: selectedItem.itemType,
    sectionId: selectedItem.sectionId,
    status: selectedItem.status,
    spec: spec
      ? {
          required: spec.required,
          min: spec.min,
          max: spec.max,
          default: spec.default,
          formatPlaceholder: spec.formatPlaceholder,
          logic: spec.logic,
        }
      : { required: false, min: null, max: null, default: null, formatPlaceholder: null, logic: EMPTY_LOC },
  };

  return (
    <>
            {others.editing.length > 0 && (
              <p role="status" className="mb-3 rounded-md border border-line-strong bg-warning-soft px-3 py-2 text-sm text-warning-text">
                {realtimeT('editingBanner', { name: others.editing.map((m) => nameOf(m.name)).join(', ') })}
              </p>
            )}
            {itemDeleted && (
              <p role="alert" className="mb-3 rounded-md border border-line-strong bg-danger-soft px-3 py-2 text-sm text-danger-text">
                {realtimeT('deletedBanner')}
              </p>
            )}
            {!itemDeleted && snapshot.stale && (
              <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent bg-accent-soft px-3 py-2 text-sm text-accent-text">
                <span>{savedBy ? realtimeT('savedBanner', { name: nameOf(savedBy.name) }) : realtimeT('staleBanner')}</span>
                <button type="button" onClick={handleShowLatest} className="btn btn-sm btn-outline shrink-0">
                  {realtimeT('showLatest')}
                </button>
              </div>
            )}
            {draftCopy && (
              <div className="mb-3 flex flex-col gap-1.5 rounded-md border border-dashed border-line-strong p-3">
                <label className="field">
                  {realtimeT('yourDraft')}
                  <textarea readOnly value={draftCopy} rows={6} onFocus={(e) => e.currentTarget.select()} className="input font-mono text-xs" />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-ink-muted">{realtimeT('yourDraftHint')}</p>
                  <button type="button" onClick={() => setDraftCopy(null)} className="btn btn-sm btn-ghost">
                    {realtimeT('dismissDraft')}
                  </button>
                </div>
              </div>
            )}
            {/* Both keys are prefixed because these are siblings in one fragment: keying
                both on the bare node id makes them collide as duplicate React keys. */}
            {plainRuleCodes.length > 0 && (
              <PlainRuleCodesBanner hits={plainRuleCodes} primaryLanguage={primaryLanguage} labels={labels} canMutate={canMutate} onLink={onLinkPlainRuleCodes} />
            )}
            <form
              id={EDIT_FORM_ID}
              key={`spec-form-${snapshot.key}`}
              ref={formRef}
              onSubmit={onSaveDetail}
              className="flex flex-col gap-3"
            >
              <GroupHeading>{labels.groupBasicLabel}</GroupHeading>
              <LocFields
                languages={specLanguages}
                primaryLanguage={primaryLanguage}
                fieldPrefix="name"
                legend={labels.nameLabel}
                value={isRule ? liveName : formItem.itemName}
                disabled={!canMutate}
                autoFocusPrimary
                onChange={isRule ? setLiveName : undefined}
              />
              {isRule && isRuleNameTooLong(liveName, primaryLanguage) && (
                <p role="status" className="text-xs text-warning-text">{labels.ruleNameLongWarning}</p>
              )}

              <div className="grid gap-3">
                <label className="field">
                  {labels.itemTypeLabel}
                  <select
                    name="itemType"
                    value={formItemType ?? formItem.itemType}
                    onChange={(e) => onFormItemTypeChange(e.target.value as ItemType)}
                    disabled={!canMutate}
                    className="input"
                  >
                    {ITEM_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>

                {/* The new-section affordance sits in this cell, directly under the select it
                    affects -- the expanded inputs then open on the row below, still in view. */}
                <div className="flex flex-col gap-1.5">
                  <label className="field">
                    {labels.sectionLabel}
                    <select
                      name="sectionId"
                      value={sectionId}
                      onChange={(e) => setSectionId(e.target.value)}
                      disabled={!canMutate}
                      className="input"
                    >
                      <option value="">{labels.noSectionOption}</option>
                      {sections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name[locale] || s.code}
                        </option>
                      ))}
                    </select>
                  </label>
                  {canMutate && (
                    <button type="button" onClick={onToggleNewSection} className="link self-start text-xs">
                      {labels.newSectionButton}
                    </button>
                  )}
                </div>

                <label className="field">
                  {labels.statusLabel}
                  <select
                    name="status"
                    defaultValue={formItem.status}
                    disabled={!canMutate}
                    className="input"
                  >
                    {NODE_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {labels[STATUS_LABEL_KEY[s]]}
                      </option>
                    ))}
                  </select>
                </label>

                {canMutate && newSectionOpen && (
                  // Lives inside the spec <form>, so it cannot be a <form> itself (HTML forbids
                  // nesting) -- the create button is a plain button that calls the action.
                  <div className="flex flex-col gap-3 rounded-md border border-dashed border-line-strong p-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="field">
                        {labels.sectionCodeLabel}
                        <input
                          value={sectionDraft.code}
                          onChange={(e) => setSectionDraft((d) => ({ ...d, code: e.target.value }))}
                          autoFocus
                          className="input"
                        />
                      </label>
                    <LocFields
                      languages={specLanguages}
                      primaryLanguage={primaryLanguage}
                      fieldPrefix="section_name"
                      legend={labels.sectionNameLabel}
                      value={sectionDraft.name}
                      omitName
                      optional
                      onChange={(name) => setSectionDraft((d) => ({ ...d, name }))}
                    />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleCreateSectionClick}
                        disabled={creatingSection || !sectionDraftComplete}
                        className="btn btn-primary"
                      >
                        {creatingSection ? labels.creating : labels.createSectionButton}
                      </button>
                      <button type="button" onClick={onToggleNewSection} className="btn btn-outline">
                        {labels.cancelSectionButton}
                      </button>
                      {sectionError && <p className="text-sm text-danger-text">{sectionError}</p>}
                    </div>
                  </div>
                )}
              </div>

              {/* Not shown for a business-logic item: required/min/max/default/format describe
                  an input field, and a screen-scoped rule has none. The values are CARRIED as
                  hidden inputs rather than simply dropped -- saveSpecDetail treats a missing
                  form field as "clear it" (see actions/spec-detail.ts's note on blank meaning
                  clear, not leave-alone), so an unmounted input would silently NULL a converted
                  item's stored constraints on the next save of its logic text. Keeping them in
                  the form is also what lets a conversion back to design scope return the item
                  intact. */}
              {formItem.specScope === 'screen' && (
                <>
                  {formSpec?.required && <input type="hidden" name="required" value="on" />}
                  <input type="hidden" name="min" value={formSpec?.min ?? ''} />
                  <input type="hidden" name="max" value={formSpec?.max ?? ''} />
                  <input type="hidden" name="defaultValue" value={formSpec?.default ?? ''} />
                  <input type="hidden" name="formatPlaceholder" value={formSpec?.formatPlaceholder ?? ''} />
                </>
              )}
              {formItem.specScope !== 'screen' &&
                DATA_ENTRY_TYPES.includes(formItemType ?? (formItem.itemType as ItemType)) && (
                <div className="flex flex-col gap-3 rounded-md border border-line bg-surface-2/50 p-3">
                  <GroupHeading>{labels.groupConstraintsLabel}</GroupHeading>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="required"
                      className="accent-accent"
                      defaultChecked={formSpec?.required ?? false}
                      disabled={!canMutate}
                    />
                    {labels.requiredLabel}
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="field">
                      {labels.minLabel}
                      <input
                        name="min"
                        defaultValue={formSpec?.min ?? ''}
                        disabled={!canMutate}
                        className="input"
                      />
                    </label>
                    <label className="field">
                      {labels.maxLabel}
                      <input
                        name="max"
                        defaultValue={formSpec?.max ?? ''}
                        disabled={!canMutate}
                        className="input"
                      />
                    </label>
                    <label className="field">
                      {labels.defaultLabel}
                      <input
                        name="defaultValue"
                        defaultValue={formSpec?.default ?? ''}
                        disabled={!canMutate}
                        className="input"
                      />
                    </label>
                    <label className="field">
                      {labels.formatPlaceholderLabel}
                      <input
                        name="formatPlaceholder"
                        defaultValue={formSpec?.formatPlaceholder ?? ''}
                        disabled={!canMutate}
                        className="input"
                      />
                    </label>
                  </div>
                </div>
              )}

              <GroupHeading>{labels.groupLogicLabel}</GroupHeading>
              {/* The logic editor (SpecMarkdownField) is UNCONTROLLED (it reads defaultValue once
                  into its own state), so whatever changes what it should show needs a remount.
                  The author's own writes that replace the logic (link, unlink, an edit-shared-spec
                  fan-out, rule-code conversion) bump `logicLoad`; the shared-spec identity is keyed
                  too. Never the text itself: a refresh carrying someone else's save would then
                  remount the editor and wipe the author's draft. */}
              <div
                key={`logic-${formSpec?.sharedSpec?.id ?? 'none'}-${logicLoad}`}
                className="flex flex-col gap-2"
              >
                {formSpec?.sharedSpec && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="tag tag-accent">{formatMessage(sharedSpecLabels.badge, { code: formSpec.sharedSpec.code, name: formSpec.sharedSpec.name })}</span>
                    {canMutate && (
                      <>
                        <button
                          type="button"
                          // Captured into a local const, not read off `spec` inside the closure --
                          // narrowing from the outer `formSpec?.sharedSpec &&` doesn't survive into a
                          // callback body, only into code that runs synchronously in this render.
                          onClick={() => {
                            const currentSharedSpec = formSpec.sharedSpec;
                            if (currentSharedSpec) setSharedSpecEditTarget({ ...currentSharedSpec, logic: formSpec.logic });
                          }}
                          className="link"
                        >
                          {sharedSpecLabels.editButton}
                        </button>
                        <button type="button" disabled={unlinking} onClick={handleUnlink} className="link">
                          {sharedSpecLabels.unlinkButton}
                        </button>
                      </>
                    )}
                  </div>
                )}
                {unlinkError && <p className="text-sm text-danger-text">{unlinkError}</p>}

                <SpecMarkdownField
                  key={selectedItem.id}
                  languages={specLanguages}
                  primaryLanguage={primaryLanguage}
                  namePrefix={formSpec?.sharedSpec ? undefined : 'logic'}
                  defaultValue={formSpec?.logic}
                  readOnly={!canMutate || Boolean(formSpec?.sharedSpec)}
                  // Stays uncontrolled (no `value`); this only records the draft for captureDraft.
                  onChange={(texts) => {
                    logicDraft.current = { key: logicEditorKey, texts };
                  }}
                  required
                />

                {!formSpec?.sharedSpec && canMutate && !sharedSpecPickerOpen && (
                  <button type="button" onClick={() => setSharedSpecPickerOpen(true)} className="link self-start text-xs">
                    {sharedSpecLabels.useButton}
                  </button>
                )}
                {!formSpec?.sharedSpec && sharedSpecPickerOpen && (
                  <SharedSpecPicker
                    projectId={projectId}
                    nodeId={selectedItem.id}
                    currentLogic={formSpec?.logic ?? EMPTY_LOC}
                    locale={locale}
                    primaryLanguage={primaryLanguage}
                    locPreviewLabels={locPreviewLabels}
                    labels={sharedSpecLabels}
                    onLinked={(result) => {
                      setSharedSpecPickerOpen(false);
                      onSharedSpecLinkChanged(result);
                    }}
                    onCancel={() => setSharedSpecPickerOpen(false)}
                    onManage={(picked) => {
                      setSharedSpecPickerOpen(false);
                      setSharedSpecEditTarget(picked);
                    }}
                  />
                )}
              </div>

            </form>

            {/* A deleted item has no backlinks, ACs, comments or history left to show. */}
            {!itemDeleted && (
              <>
            <SpecBacklinks key={`backlinks-${selectedItem.id}`} refKey={`node:${selectedItem.id}`} />

            <AcForNode data={acForNode} nodeId={selectedItem.id} isRule={selectedItem.specScope === 'screen'} />

            <ThreadTabs
              key={`thread-tabs-${selectedItem.id}`}
              nodeId={selectedItem.id}
              currentUserId={currentUserId}
              canResolveAnyComment={canResolveAnyComment}
              comments={comments}
              onCommentChanged={onCommentChanged}
              commentLabels={commentLabels}
              canMutate={canMutate}
              currentSnapshot={currentSnapshot}
              sections={sections}
              locale={locale}
              labels={labels}
              historyLabels={historyLabels}
              // A restore replaces every field: copy the draft out first, as "load latest" does.
              onRevisionRestored={(result) => {
                captureDraft();
                onRevisionRestored(result);
              }}
            />
              </>
            )}

            {sharedSpecEditTarget && (
              <SharedSpecEditDialog
                sharedSpec={sharedSpecEditTarget}
                labels={sharedSpecLabels}
                languages={specLanguages}
                logicLabel={labels.logicLabel}
                onClose={() => setSharedSpecEditTarget(null)}
                onUpdated={(result) => {
                  setSharedSpecEditTarget(null);
                  onSharedSpecUpdated(result);
                }}
                onUnlinkedAll={onSharedSpecUnlinkedAll}
                onDeleted={() => setSharedSpecEditTarget(null)}
                editedScreenId={screenId}
              />
            )}
    </>
  );
}

// Comments/History toggle (Phase 6) -- no tab primitive exists elsewhere in this codebase to
// justify building one, so this is a plain two-button switch over which panel renders.
function ThreadTabs({
  nodeId,
  currentUserId,
  canResolveAnyComment,
  comments,
  onCommentChanged,
  commentLabels,
  canMutate,
  currentSnapshot,
  sections,
  locale,
  labels,
  historyLabels,
  onRevisionRestored,
}: {
  nodeId: string;
  currentUserId: string;
  canResolveAnyComment: boolean;
  comments: NodeCommentDTO[];
  onCommentChanged: (comment: NodeCommentDTO) => void;
  commentLabels: CommentThreadLabels;
  canMutate: boolean;
  currentSnapshot: SpecRevisionSnapshot;
  sections: SectionDTO[];
  locale: UiLocale;
  labels: Labels;
  historyLabels: SpecHistoryLabels;
  onRevisionRestored: (result: { node: NodeDTO; spec: SpecDetailDTO }) => void;
}) {
  const [activeTab, setActiveTab] = useState<'comments' | 'history'>('comments');

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1 border-b border-line">
        <button
          type="button"
          onClick={() => setActiveTab('comments')}
          className={`px-2 py-1 text-sm font-medium ${activeTab === 'comments' ? 'border-b-2 border-accent text-accent-text' : 'text-ink-muted'}`}
        >
          {commentLabels.title}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`px-2 py-1 text-sm font-medium ${activeTab === 'history' ? 'border-b-2 border-accent text-accent-text' : 'text-ink-muted'}`}
        >
          {historyLabels.tabLabel}
        </button>
      </div>
      {activeTab === 'comments' ? (
        <CommentThread
          nodeId={nodeId}
          currentUserId={currentUserId}
          canResolveAnyComment={canResolveAnyComment}
          comments={comments}
          onCommentChanged={onCommentChanged}
          labels={commentLabels}
        />
      ) : (
        <SpecHistory
          nodeId={nodeId}
          canRestore={canMutate}
          currentSnapshot={currentSnapshot}
          sections={sections}
          locale={locale}
          labels={labels}
          historyLabels={historyLabels}
          onRestored={onRevisionRestored}
        />
      )}
    </div>
  );
}

function SlidePanelShell({
  onClose,
  header,
  footer,
  children,
}: {
  onClose: () => void;
  header: React.ReactNode;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  // Flips one frame after mount so the initial render paints closed (panel parked off the
  // right edge), then transitions open -- CSS transitions don't fire on a value that's already
  // at its target on first paint. Runs once per mount (this component remounts fresh per open
  // target, see the `key` above), so there's no closed-state branch to reset -- unmounting
  // simply drops the state.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-end bg-scrim backdrop-blur-xs transition-opacity duration-200 motion-reduce:transition-none ${
        mounted ? 'opacity-100' : 'opacity-0'
      }`}
      onClick={onClose}
    >
      {/* Full-height panel docked to the right edge; slides in from off-screen (translate-x-full
          -> translate-x-0) rather than scaling up like the old centred modal. Full width on a
          phone, capped at ~576px on desktop. */}
      <div
        className={`flex h-dvh w-full max-w-xl flex-col overflow-hidden border-l border-line bg-surface shadow-pop transition-transform duration-200 ease-out motion-reduce:transition-none ${
          mounted ? 'translate-x-0' : 'translate-x-full'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 border-b border-line px-5 py-3">{header}</div>
        {/* `min-h-0` is load-bearing: a flex child defaults to `min-height: auto`, which
            refuses to shrink below its content, so without it this never scrolls and the
            whole panel grows past the viewport instead. */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        <div className="shrink-0 border-t border-line px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}

// Shown after a save whose logic holds hand-typed `BR-n` codes. Never converts by itself: the
// button is the author's explicit action. Matched codes are offered with the rule's name;
// unmatched ones are only reported.
function PlainRuleCodesBanner({
  hits,
  primaryLanguage,
  labels,
  canMutate,
  onLink,
}: {
  hits: PlainRuleCodeHit[];
  primaryLanguage: string;
  labels: Labels;
  canMutate: boolean;
  onLink: () => Promise<string | null>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matched = hits.filter((h) => h.match);
  const missing = hits.filter((h) => !h.match);

  async function handleClick() {
    setPending(true);
    setError(null);
    const message = await onLink();
    setPending(false);
    if (message) setError(message);
  }

  const describe = (hit: PlainRuleCodeHit) => {
    const name = hit.match ? locTextOrAny(hit.match.name, primaryLanguage) : '';
    return name ? `${hit.code} (${name})` : hit.code;
  };

  return (
    <div role="status" className="flex flex-col gap-1 rounded-md border border-line-strong bg-warning-soft p-2 text-sm text-warning-text">
      {matched.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span>{formatMessage(labels.plainCodesBanner, { n: matched.length, codes: matched.map(describe).join(', ') })}</span>
          {canMutate && (
            <button type="button" onClick={handleClick} disabled={pending} className="btn btn-sm btn-outline">
              {pending ? labels.plainCodesConverting : labels.plainCodesConvertButton}
            </button>
          )}
        </div>
      )}
      {missing.map((hit) => (
        <span key={hit.code}>{formatMessage(labels.plainCodeMissing, { code: hit.code })}</span>
      ))}
      {error && <p className="text-danger-text">{error}</p>}
    </div>
  );
}
