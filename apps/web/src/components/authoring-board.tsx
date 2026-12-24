'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { RowMenu } from '@/components/ui/row-menu';
import Image from 'next/image';
import Link from 'next/link';
import { Link as LocaleLink } from '@/i18n/navigation';
import {
  buildPickTargets,
  itemCompleteness,
  itemLinkTarget,
  itemPath,
  withItemParam,
  trimLoc,
  type LocMap,
  layoutBadges,
  screenCompleteness,
  specLanguageLabel,
  untranslatedLanguages,
  ITEM_TYPES,
  itemCodeLabel,
  type BadgePlacement,
  type BBoxPercent,
  type ItemType,
  type UiLocale,
  type PickTarget,
} from '@canonspec/shared';
import {
  acknowledgeAgentAnchors,
  bulkConfirmAnchors,
  bulkSetSpecItemStatus,
  confirmAnchor,
  createSpecItem,
  deleteSpecItem,
  reAnchorSpecItem,
  setSpecScope,
  unanchorSpecItem,
  type ReAnchorInput,
} from '@/lib/actions/spec-items';
import { linkPlainRuleCodes, saveSpecDetail } from '@/lib/actions/spec-detail';
import { idsForAgentAck, idsForAnchorConfirm, idsForStatusChange } from '@/lib/board-bulk-selection';
import { createSection } from '@/lib/actions/sections';
import type { NodeDTO, NodeStatus, SectionDTO, SpecDetailDTO } from '@/lib/node-dto';
import type { CandidateDTO } from '@/lib/candidate-dto';
import type { NodeCommentDTO } from '@/lib/review-dto';
import type { LocPreviewLabels } from '@/components/loc-preview';
import type { AcForNodeData } from '@/components/ac/ac-for-node';
import { SpecFormModal, type NewSectionValues } from '@/components/spec-form-modal';
import type { CommentThreadLabels } from '@/components/comment-thread';
import type { SpecHistoryLabels } from '@/components/spec-history';
import type { SharedSpecLabels } from '@/components/shared-spec-picker';
import type { SharedSpecDTO } from '@/lib/spec-write/shared-spec-core';
import { clampPan, fitTransform, refKeysIn, zoomAt, type PlainRuleCodeHit, type Size, type Transform } from '@canonspec/shared';
import { useSpecRefs } from '@/components/spec-ref-context';
import { withBasePath } from '@/lib/base-path';
import { toExportInclusionInput } from '@/lib/export/export-inclusion-input';
import { getIncomingRefs } from '@/lib/actions/spec-refs';
import { formatIncomingRefsWarning } from '@/lib/spec-ref-warning';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { PresenceDots, presenceOutline } from '@/components/realtime/presence-dots';
import { editingNodeIdFor, presenceOnNode } from '@/lib/realtime/client-logic';

import { SPEC_CONFLICT } from '@/lib/spec-write/spec-errors';

/**
 * What the open spec form was loaded from. Frozen: a refresh never touches it. `item.contentVersion`
 * is the baseline sent as expectedContentVersion. `load` re-keys the whole form and only changes when
 * the author opens the item, asks for the latest or restores a revision; `logicLoad` re-keys only the
 * logic editor, for the author's own writes that replace the logic text (link, fan-out, rule codes).
 */
export type OpenedSpec = { item: NodeDTO; spec: SpecDetailDTO | null; load: number; logicLoad: number };

export type Labels = Record<
  | 'clickHint'
  | 'canvasTooNarrow'
  | 'noDesignTitle'
  | 'addDesignLink'
  | 'noCandidateHint'
  | 'drawByHandLabel'
  | 'addWithoutAnchorButton'
  | 'pickerTitle'
  | 'pickerKeyHints'
  | 'useThisButton'
  | 'cancelPickerButton'
  | 'createFormTitle'
  | 'nameLabel'
  | 'itemTypeLabel'
  | 'createButton'
  | 'creating'
  | 'cancelButton'
  | 'itemListTitle'
  | 'anchorReady'
  | 'anchorSuggested'
  | 'anchorStale'
  | 'anchorUnanchored'
  | 'groupReadyLabel'
  | 'groupNeedsReviewLabel'
  | 'groupUnanchoredLabel'
  | 'groupLogicScopeLabel'
  | 'scopeLogicTag'
  | 'convertToLogicButton'
  | 'convertToDesignButton'
  | 'selectAllLabel'
  | 'clearSelectionLabel'
  | 'bulkConfirmAnchorsButton'
  | 'agentConfirmedTag'
  | 'reviewNoteTag'
  | 'agentReviewNoteTitle'
  | 'acknowledgeButton'
  | 'bulkAcknowledgeButton'
  | 'bulkSetStatusApply'
  | 'convertConfirmTitle'
  | 'convertToLogicConfirmBody'
  | 'convertToDesignConfirmBody'
  | 'convertConfirmAnchoredWarning'
  | 'convertConfirmButton'
  | 'logicScopeEmptyHint'
  | 'confirmAnchorButton'
  | 'reAnchorButton'
  | 'anchorButton'
  | 'unanchorButton'
  | 'cancelAnchoringButton'
  | 'deleteButton'
  | 'emptyItemsHint'
  | 'anchoredElsewhereHint'
  | 'editorTitle'
  | 'closeEditorButton'
  | 'copyLinkButton'
  | 'linkCopiedButton'
  | 'copyLinkFailed'
  | 'ruleNameLongWarning'
  | 'plainCodesBanner'
  | 'plainCodesConvertButton'
  | 'plainCodesConverting'
  | 'plainCodeMissing'
  | 'groupBasicLabel'
  | 'groupConstraintsLabel'
  | 'groupLogicLabel'
  | 'cancelSectionButton'
  | 'sectionLabel'
  | 'noSectionOption'
  | 'newSectionButton'
  | 'sectionCodeLabel'
  | 'sectionNameLabel'
  | 'createSectionButton'
  | 'statusLabel'
  | 'statusDraft'
  | 'statusReview'
  | 'statusApproved'
  | 'requiredLabel'
  | 'minLabel'
  | 'maxLabel'
  | 'defaultLabel'
  | 'formatPlaceholderLabel'
  | 'logicLabel'
  | 'saveButton'
  | 'saving'
  | 'notWrittenHint'
  | 'zoomInButton'
  | 'zoomOutButton'
  | 'fitButton'
  | 'pickerExistingTag',
  string
> & { pickerPosition: string; untranslatedHint: string; anchoringHint: string; completenessSummary: string };

// Popover shows at most this many ranked candidates -- per phase-02 risk assessment,
// an unbounded list on a table-scale screen (hundreds of overlapping candidates at one
// point) would be exactly the wall-of-hotspots problem this pivot exists to avoid.
const POPOVER_MAX = 5;

type Point = { x: number; y: number };

const RIGHT_PANE_STORAGE_KEY = 'curate.rightPaneWidth';
const RIGHT_PANE_DEFAULT_WIDTH = 384; // matches the previous `max-w-sm` so first paint is unchanged
const RIGHT_PANE_MIN_WIDTH = 300;
const RIGHT_PANE_MAX_RATIO = 0.6;
// Collision footprint of a badge chip in SCREEN pixels. The chip is a pill, not a circle
// (text-xs on a px-1.5 rounded-full span), so this is the width of a comfortable two-digit
// one rather than a measured diameter -- a single number the layout pass can reason about.
const BADGE_DIAMETER_PX = 22;
const BADGE_GAP_PX = 3;

function clampRightWidth(width: number, containerWidth: number): number {
  return Math.min(Math.max(width, RIGHT_PANE_MIN_WIDTH), containerWidth * RIGHT_PANE_MAX_RATIO);
}

// Encodes a PickTarget as a single string key for cycling/focus state: 'item:'+id for a
// saved item, or the bare figmaNodeId for a candidate (Figma node ids never collide with
// the 'item:' prefix). Round-trips via targetFromKey.
function targetKey(target: PickTarget): string {
  return target.kind === 'item' ? `item:${target.id}` : target.figmaNodeId;
}

function targetFromKey(key: string): PickTarget {
  return key.startsWith('item:') ? { kind: 'item', id: key.slice(5) } : { kind: 'candidate', figmaNodeId: key };
}

type PickerState = {
  point: Point;
  // Viewport-relative px, captured once at open time -- the picker closes on any
  // subsequent zoom/pan (see the wheel/pan handlers), so this never needs to be recomputed.
  anchorPx: { left: number; top: number };
  targets: PickTarget[]; // cycle order; may not include focusKey once expanded past it
  focusKey: string;
  historyStack: string[]; // expand (→) trail (candidate keys only), popped by shrink (←)
};

export type PendingCreate = {
  figmaNodeId?: string;
  bbox?: BBoxPercent;
  suggestedName: string;
  suggestedType: ItemType;
};

function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}

/** Read one value per configured language out of a submitted form.
 *
 * The field names are `<prefix>_<language code>`, written by LocFields in spec-form-modal (the
 * plain-text fields) and by SpecMarkdownField's hidden inputs (spec logic), and read back here -- the two sides have to agree on the shape, so neither hardcodes a language. */
function locFromForm(formData: FormData, prefix: string, languages: string[]): LocMap {
  return Object.fromEntries(languages.map((language) => [language, String(formData.get(`${prefix}_${language}`) ?? '').trim()]));
}

export function AuthoringBoard({
  screenId,
  projectId,
  canMutate,
  design,
  addDesignHref,
  designs,
  initialItems,
  initialSelectedItemId,
  candidates,
  initialSections,
  initialSpecs,
  poolVersion,
  specLanguages,
  primaryLanguage,
  locPreviewLabels,
  locale,
  labels,
  currentUserId,
  canResolveAnyComment,
  initialComments,
  commentLabels,
  historyLabels,
  sharedSpecLabels,
  acForNode,
}: {
  screenId: string;
  projectId: string;
  // Reviewer role (Phase 4): read-only view + (Phase 5) comment. The Server Actions this
  // board calls are the real gate (requireRole) -- this only keeps a reviewer from being
  // offered controls that would just fail server-side, and from having stray clicks on the
  // canvas open a create/anchor flow that can't ever succeed.
  canMutate: boolean;
  // The design on the canvas. Null when the screen has no design yet: spec items (often written
  // by an agent over MCP) can exist first, so the list stays fully editable and only what needs an
  // image -- the canvas, anchoring, confirming an anchor -- is left out.
  design: { id: string; backgroundUrl: string; width: number; height: number } | null;
  // Where "add a design" goes when there is none (the screen's import page).
  addDesignHref: string;
  designs: { id: string; label: string }[];
  initialItems: NodeDTO[];
  // From ?item= (curate/page.tsx has already checked it belongs to this screen).
  initialSelectedItemId?: string | null;
  candidates: CandidateDTO[];
  initialSections: SectionDTO[];
  initialSpecs: Record<string, SpecDetailDTO>;
  // FigmaSnapshot.poolVersion for the active design, captured at page load -- forwarded to
  // createSpecItem/reAnchorSpecItem's optimistic pool-version check. Null when the active
  // design has no Figma snapshot (no candidate pool to race against a resync in the first
  // place).
  poolVersion: string | null;
  // The project's spec languages and which of them decides "written". Passed in rather than
  // inferred: the board renders badges for both axes and neither is a property of a screen.
  specLanguages: string[];
  primaryLanguage: string;
  locPreviewLabels: LocPreviewLabels;
  locale: UiLocale;
  labels: Labels;
  // Comment thread (Phase 5): every role can read/post regardless of canMutate.
  currentUserId: string;
  canResolveAnyComment: boolean;
  initialComments: Record<string, NodeCommentDTO[]>;
  commentLabels: CommentThreadLabels;
  // Version history (Phase 6): every role can view regardless of canMutate, same as comments.
  historyLabels: SpecHistoryLabels;
  // SharedSpec link/unlink/edit (Phase 5, 2026-08-29-shared-spec-reuse).
  sharedSpecLabels: SharedSpecLabels;
  // Digest of the ACs targeting each item, for the spec panel (plain object, not a Map).
  acForNode: AcForNodeData;
}) {
  const activeDesignId = design?.id ?? null;
  // Only read inside the canvas branch, which renders when `design` is set; the fallbacks keep the
  // measuring hooks above it well-defined on a screen with no design.
  const backgroundUrl = design?.backgroundUrl ?? '';
  const width = design?.width ?? 1;
  const height = design?.height ?? 1;
  const [items, setItems] = useState(initialItems);
  const [sections, setSections] = useState(initialSections);
  const [specs, setSpecs] = useState(initialSpecs);
  const specRefs = useSpecRefs();
  const refsT = useTranslations('SpecRefs');
  const boardT = useTranslations('AuthoringBoard');
  const realtimeT = useTranslations('Realtime');
  const router = useRouter();
  const realtime = useRealtime();
  const [comments, setComments] = useState(initialComments);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [drawMode, setDrawMode] = useState(false);
  const [dragRect, setDragRect] = useState<{ start: Point; current: Point } | null>(null);
  const [pending, setPending] = useState<PendingCreate | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(initialSelectedItemId ?? null);
  const selectedItemIdRef = useRef(selectedItemId);
  useEffect(() => {
    selectedItemIdRef.current = selectedItemId;
  });
  // Set while the board is waiting for the next image click/draw to become this item's
  // anchor -- covers both "Anchor" (item.anchorStatus 'none') and "Re-anchor" ('suggested'
  // being corrected). While set, handleImageClick/the draw-rect handler target this item
  // via reAnchorSpecItem instead of the normal create-a-new-item flow.
  const [anchoringItemId, setAnchoringItemId] = useState<string | null>(null);
  // Bulk reclassification. Kept in its own state and cleared on any anchoring action so it
  // can never entangle with the click-to-anchor chain above.
  const [selectedForScope, setSelectedForScope] = useState<Set<string>>(new Set());
  // Rows whose agent review note is open (the agent-confirmed tag toggles it).
  const [openAgentNotes, setOpenAgentNotes] = useState<Set<string>>(new Set());
  // A refresh (realtime event, or an action's revalidatePath) brings new server props; adopt them,
  // during render like the selection reset below. The open spec form is not affected: it renders
  // from `opened`, so a draft survives fresh data (even the item's deletion, see `openItem`).
  const [syncedProps, setSyncedProps] = useState({ initialItems, initialSections, initialSpecs, initialComments });
  if (
    syncedProps.initialItems !== initialItems ||
    syncedProps.initialSections !== initialSections ||
    syncedProps.initialSpecs !== initialSpecs ||
    syncedProps.initialComments !== initialComments
  ) {
    setSyncedProps({ initialItems, initialSections, initialSpecs, initialComments });
    if (syncedProps.initialItems !== initialItems) {
      setItems(initialItems);
      // Ids someone else deleted must not linger in the bulk selection or the anchoring target.
      const live = new Set(initialItems.map((it) => it.id));
      if ([...selectedForScope].some((id) => !live.has(id))) setSelectedForScope(new Set([...selectedForScope].filter((id) => live.has(id))));
      if (anchoringItemId && !live.has(anchoringItemId)) setAnchoringItemId(null);
    }
    if (syncedProps.initialSections !== initialSections) setSections(initialSections);
    if (syncedProps.initialSpecs !== initialSpecs) setSpecs(initialSpecs);
    if (syncedProps.initialComments !== initialComments) setComments(initialComments);
  }
  const [pendingScopeChange, setPendingScopeChange] = useState<'node' | 'screen' | null>(null);
  const [scopeBusy, setScopeBusy] = useState(false);
  // Target of the bulk status control. Defaults to 'review' rather than 'draft': the control
  // exists to move a reviewed batch forward, and defaulting to the value most rows already hold
  // would show a count of 0 on open.
  const [bulkStatus, setBulkStatus] = useState<NodeStatus>('review');
  const [newSectionOpen, setNewSectionOpen] = useState(false);
  const [creatingSection, setCreatingSection] = useState(false);
  const [sectionError, setSectionError] = useState<string | null>(null);
  const [savingDetail, setSavingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [plainCodes, setPlainCodes] = useState<{ nodeId: string; hits: PlainRuleCodeHit[] } | null>(null);
  // The strip only renders for the node it was set for (see plainRuleCodes below); close clears it.
  // Tracks the editor's <select> live, separate from the persisted selectedItem.itemType --
  // needed so DATA_ENTRY_TYPES show/hide reacts to the user's in-progress choice instead of
  // only updating after a save round-trip. Kept in sync on selection change (not on every
  // `items` update, which would clobber this while the user is mid-edit).
  const [formItemType, setFormItemType] = useState<ItemType | null>(null);
  const [formItemTypeFor, setFormItemTypeFor] = useState<string | null>(null);
  const [opened, setOpened] = useState<OpenedSpec | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [rightWidth, setRightWidth] = useState(RIGHT_PANE_DEFAULT_WIDTH);
  const [resizingPane, setResizingPane] = useState(false);

  // Canvas zoom/pan (phase-03): `baseWidth` is the content div's own untransformed CSS
  // width, fixed at the viewport width seen on mount -- `transform.scale` alone then
  // carries all zoom, so the initial fit starts at a clean scale of ~1 instead of some
  // arbitrary fit ratio. `autoFitRef` tracks whether the user has manually zoomed/panned
  // yet; while false, a pane resize (the phase-01 divider) keeps re-fitting the view.
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState<Size>({ width: 0, height: 0 });
  const [baseWidth, setBaseWidth] = useState<number | null>(null);
  const [transform, setTransform] = useState<Transform>({ scale: 1, tx: 0, ty: 0 });
  const autoFitRef = useRef(true);
  const [isPanning, setIsPanning] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const panStateRef = useRef<{ startX: number; startY: number; startTx: number; startTy: number } | null>(null);
  const didPanRef = useRef(false);

  const contentSize: Size | null = useMemo(
    () => (baseWidth != null ? { width: baseWidth, height: baseWidth / (width / height) } : null),
    [baseWidth, width, height],
  );

  const candidatesById = useMemo(() => new Map(candidates.map((c) => [c.figmaNodeId, c])), [candidates]);
  const itemsById = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const sortedItems = useMemo(() => [...items].sort((a, b) => a.badgeNumber - b.badgeNumber), [items]);
  // Badge chips are counter-scaled to a constant SCREEN size (see the stage markup below),
  // so whether two of them collide depends on the rendered size of the content, not on the
  // design's intrinsic dimensions -- hence contentSize * scale, recomputed on every zoom.
  // Two items sharing a bbox corner is routine in Figma (a container and its first child),
  // and without this pass the lower chip is drawn entirely underneath the upper one: on the
  // screen this was traced from, badge #20 was invisible at every zoom level, because two
  // corners that are the same point never separate however far you zoom in.
  const badgeById = useMemo<Map<string, BadgePlacement>>(() => {
    const renderWidth = (contentSize?.width ?? 0) * transform.scale;
    const renderHeight = (contentSize?.height ?? 0) * transform.scale;
    if (renderWidth <= 0 || renderHeight <= 0) return new Map();
    const placements = layoutBadges(
      sortedItems
        .filter((it) => it.bbox && it.designId === activeDesignId)
        .map((it) => ({ id: it.id, badge: it.badgeNumber, bbox: it.bbox! })),
      { width: renderWidth, height: renderHeight, chipDiameter: BADGE_DIAMETER_PX, gap: BADGE_GAP_PX },
    );
    return new Map(placements.map((p) => [p.id, p]));
  }, [sortedItems, activeDesignId, contentSize, transform.scale]);
  const displacedBadges = useMemo(() => [...badgeById.values()].filter((p) => p.displaced), [badgeById]);
  const designLabelById = useMemo(() => new Map(designs.map((d) => [d.id, d.label])), [designs]);
  const selectedItem = useMemo(() => items.find((it) => it.id === selectedItemId) ?? null, [items, selectedItemId]);
  // Same view-vs-curate rule as the agent's links and @-refs: the viewer only holds exported items,
  // so linking an unexported one there would open a screen that does not contain it.
  const selectedItemLinkPath = selectedItem
    ? withBasePath(
        itemPath({
          projectId,
          screenId,
          nodeId: selectedItem.id,
          locale,
          target: itemLinkTarget(toExportInclusionInput({ ...selectedItem, spec: specs[selectedItem.id] ?? null })),
        }),
      )
    : null;
  // The selection mirrored into ?item=, so a URL copied from the address bar opens the same item.
  // replaceState, not pushState: Back should leave the board, not step through every click. Next's
  // App Router (>= 14.1) picks a native replaceState up into useSearchParams.
  useEffect(() => {
    const search = withItemParam(window.location.search, selectedItemId);
    if (search === window.location.search) return;
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}`);
  }, [selectedItemId]);
  // Where this author is, for everyone else's presence bar and outlines. The provider debounces it
  // and replays the last state after a reconnect; with realtime off it goes nowhere.
  const { sendPresence, members, selfUserId } = realtime;
  const editingNodeId = editingNodeIdFor('board', selectedItemId, canMutate);
  useEffect(() => {
    sendPresence({ tab: 'board', selectedNodeId: selectedItemId, editingNodeId });
  }, [sendPresence, selectedItemId, editingNodeId]);
  const presenceFor = (nodeId: string) => presenceOnNode(members, nodeId, selfUserId);
  const editingTag = (names: string[]) => realtimeT('editingTag', { name: names.join(', ') });
  const nameOf = (m: { name: string }) => m.name || realtimeT('someone');
  const anchoringItem = useMemo(() => items.find((it) => it.id === anchoringItemId) ?? null, [items, anchoringItemId]);
  const readyItems = useMemo(
    () => sortedItems.filter((it) => it.specScope !== 'screen' && it.anchorStatus === 'confirmed'),
    [sortedItems],
  );
  // `stale` joins `suggested` here (Phase 7 P1): both need a human to look at the anchor
  // before it's trustworthy again -- a resync-orphaned node still has a (ghost) ex-anchor to
  // review, unlike a genuinely unanchored item.
  const needsReviewItems = useMemo(
    () => sortedItems.filter((it) => it.specScope !== 'screen' && (it.anchorStatus === 'suggested' || it.anchorStatus === 'stale')),
    [sortedItems],
  );
  // Business-logic items: a spec about the screen with nothing on the design to point at.
  // Matched by exact equality, with every other bucket taking the complement -- so an
  // unexpected stored specScope degrades to "visible in the unanchored bucket" rather than
  // vanishing from all three groups at once.
  const logicItems = useMemo(
    () => sortedItems.filter((it) => it.specScope === 'screen').sort((a, b) => (a.ruleNumber ?? Infinity) - (b.ruleNumber ?? Infinity) || a.badgeNumber - b.badgeNumber),
    [sortedItems],
  );
  const unanchoredItems = useMemo(
    () =>
      sortedItems.filter(
        (it) =>
          it.specScope !== 'screen' &&
          it.anchorStatus !== 'confirmed' &&
          it.anchorStatus !== 'suggested' &&
          it.anchorStatus !== 'stale',
      ),
    [sortedItems],
  );
  // Same pure function the project dashboard's per-screen rollup calls (packages/shared/
  // completeness.ts) -- excluded items never enter the denominator, matching the dashboard.
  const screenStats = useMemo(
    () =>
      screenCompleteness(
        items
          .filter((it) => it.include)
          .map((it) => ({
            node: { id: it.id, itemName: it.itemName, sectionId: it.sectionId, anchorStatus: it.anchorStatus, specScope: it.specScope },
            spec: specs[it.id] ? { logic: specs[it.id].logic } : null,
          })),
        primaryLanguage,
        { anchorsRequired: designs.length > 0 },
      ),
    [items, specs, primaryLanguage, designs.length],
  );

  // "Adjusting state when a prop changes" during render (not in an effect, which would
  // cause an extra commit) -- resets formItemType only when the selection itself changes,
  // not on every `items` update (a save would otherwise overwrite the user's in-progress
  // dropdown choice mid-edit). Also clears detail/section form state scoped to the
  // previous item -- without this, a stale detailError/sectionError/newSectionOpen from
  // item A leaks into item B's freshly (re)mounted modal, since none of those are keyed
  // by item id. Covers every path that changes selectedItemId (close, direct switch via
  // the list/image/picker), not just an explicit "close" action.
  if (selectedItemId !== formItemTypeFor) {
    setFormItemTypeFor(selectedItemId);
    setFormItemType((selectedItem?.itemType as ItemType) ?? null);
    setOpened((prev) => (selectedItem ? { item: selectedItem, spec: specs[selectedItem.id] ?? null, load: (prev?.load ?? 0) + 1, logicLoad: 0 } : null));
    setDetailError(null);
    setSectionError(null);
    setNewSectionOpen(false);
  }

  // Read the persisted width in an effect, not the useState initializer, so the server-
  // rendered and first-client-render markup match (localStorage is unavailable during SSR)
  // -- avoids a hydration mismatch at the cost of a one-frame width jump.
  useEffect(() => {
    const stored = window.localStorage.getItem(RIGHT_PANE_STORAGE_KEY);
    const parsed = stored ? Number(stored) : NaN;
    if (!Number.isFinite(parsed)) return;
    const containerWidth = boardRef.current?.getBoundingClientRect().width ?? Infinity;
    setRightWidth(clampRightWidth(parsed, containerWidth));
  }, []);

  // Deep-link landing: bring the linked row into view once. Selection itself is the initial
  // state above, so the edit panel is already open on it.
  useEffect(() => {
    if (!initialSelectedItemId) return;
    document.querySelector(`[data-item-id="${CSS.escape(initialSelectedItemId)}"]`)?.scrollIntoView({ block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only by design
  }, []);

  // Window-level, not just on the divider: mirrors the drag-rect pattern above so a
  // mouseup outside the window still ends the resize instead of leaving it stuck.
  useEffect(() => {
    if (!resizingPane) return;
    function onMove(e: MouseEvent) {
      const containerRect = boardRef.current?.getBoundingClientRect();
      if (!containerRect) return;
      const width = clampRightWidth(containerRect.right - e.clientX, containerRect.width);
      setRightWidth(width);
    }
    function onUp() {
      setResizingPane(false);
      document.body.style.userSelect = '';
      setRightWidth((width) => {
        window.localStorage.setItem(RIGHT_PANE_STORAGE_KEY, String(width));
        return width;
      });
    }
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingPane]);

  // Measures the viewport on mount and on every resize (including the phase-01 divider
  // drag). Lazily initializes `baseWidth` from the first measurement, then re-fits
  // whenever `autoFitRef` is still true -- i.e. the user hasn't manually zoomed/panned
  // since the last fit.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    function measure() {
      const rect = viewport!.getBoundingClientRect();
      const size: Size = { width: rect.width, height: rect.height };
      setViewportSize(size);
      setBaseWidth((prevBase) => {
        // Guards against locking `baseWidth` in from a transient near-zero measurement
        // (e.g. a layout/CSS-loading race on first paint) -- once set, this value is never
        // recaptured, so a bad first reading would otherwise distort every future fit
        // (scale = viewportWidth / baseWidth blows up against a tiny fixed reference).
        if (prevBase == null && size.width < 50) return prevBase;
        const base = prevBase ?? size.width;
        if (autoFitRef.current) {
          setTransform(fitTransform({ width: base, height: base / (width / height) }, size));
        }
        return base;
      });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [width, height]);

  // Native, non-passive wheel listener -- React's onWheel is passive by default, so
  // preventDefault() there silently no-ops and the page scrolls while the canvas zooms.
  // Ctrl/Cmd+wheel (and trackpad pinch, which arrives as a ctrlKey wheel) zooms anchored
  // at the cursor; plain wheel pans.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !contentSize) return;
    const size = contentSize;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const rect = viewport!.getBoundingClientRect();
      const cursor: Point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      autoFitRef.current = false;
      setPicker(null);
      setTransform((t) => {
        const next =
          e.ctrlKey || e.metaKey ? zoomAt(t, cursor, Math.exp(-e.deltaY * 0.01)) : { ...t, tx: t.tx - e.deltaX, ty: t.ty - e.deltaY };
        return clampPan(next, size, viewportSize);
      });
    }
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [contentSize, viewportSize]);

  // Middle-drag always pans; left-drag pans only while Space is held (tracked below).
  // Window-level move/up, same pattern as the existing drag-rect and divider-drag effects.
  useEffect(() => {
    if (!isPanning || !contentSize) return;
    function onMove(e: MouseEvent) {
      const state = panStateRef.current;
      const viewport = viewportRef.current;
      if (!state || !viewport || !contentSize) return;
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) didPanRef.current = true;
      const rect = viewport.getBoundingClientRect();
      setTransform((t) =>
        clampPan({ ...t, tx: state.startTx + dx, ty: state.startTy + dy }, contentSize, { width: rect.width, height: rect.height }),
      );
    }
    function onUp() {
      setIsPanning(false);
      panStateRef.current = null;
      autoFitRef.current = false;
      // The suppression flag is only meant to swallow the one synthetic click this pan
      // gesture might produce (mouseup landing back on the content div). Deferred so that
      // click, if it fires, still sees `true` -- otherwise a mouseup that lands elsewhere
      // (e.g. on the toolbar, a very natural place to release after panning towards it)
      // leaves the flag stuck `true` forever, silently swallowing the next unrelated click.
      setTimeout(() => {
        didPanRef.current = false;
      }, 0);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isPanning, contentSize]);

  // Only intercepts Space when nothing else wants it: not while a modal/picker is open
  // (both have inputs or their own key handling) and not while focus has left the body
  // (typing in a field shouldn't trigger pan mode).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.code !== 'Space' || e.target !== document.body) return;
      if (pending || selectedItem || picker) return;
      e.preventDefault();
      setSpacePressed(true);
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.code === 'Space') setSpacePressed(false);
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [pending, selectedItem, picker]);

  // Keyboard navigation only while the picker is open -- global listener, so it can't
  // steal focus from the create-form inputs (picker and pending form are mutually
  // exclusive states here).
  useEffect(() => {
    if (!picker) return;
    function onKeyDown(e: KeyboardEvent) {
      setPicker((p) => {
        if (!p) return p;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const idx = p.targets.findIndex((t) => targetKey(t) === p.focusKey);
          if (idx === -1) return p;
          const delta = e.key === 'ArrowDown' ? 1 : -1;
          const nextIdx = Math.min(Math.max(idx + delta, 0), p.targets.length - 1);
          return { ...p, focusKey: targetKey(p.targets[nextIdx]) };
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          // →/← only expand/shrink through candidates' nestedInFigmaId trail -- items have
          // no such notion, so this no-ops when the focused target is an item.
          const focused = targetFromKey(p.focusKey);
          if (focused.kind !== 'candidate') return p;
          const current = candidatesById.get(focused.figmaNodeId);
          if (!current?.nestedInFigmaId) return p;
          return { ...p, focusKey: current.nestedInFigmaId, historyStack: [...p.historyStack, p.focusKey] };
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (p.historyStack.length === 0) return p;
          const stack = [...p.historyStack];
          const prev = stack.pop()!;
          return { ...p, focusKey: prev, historyStack: stack };
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          // Reconstructed from the key rather than looked up in p.targets -- an expand (→)
          // trail can point past what's in the ranked/displayed list, same as before.
          acceptTarget(targetFromKey(p.focusKey));
          return null;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          return null;
        }
        return p;
      });
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- acceptTarget closes over candidatesById/screenId, stable for this component's lifetime
  }, [picker, candidatesById]);

  function acceptTarget(target: PickTarget) {
    if (anchoringItemId) {
      // Anchor mode's own targets are candidates only (see handleImageClick) -- an 'item'
      // target can't reach here, but the check keeps this function's contract honest.
      if (target.kind === 'candidate') acceptAnchorCandidate(anchoringItemId, target.figmaNodeId);
      setPicker(null);
      return;
    }
    if (target.kind === 'item') {
      setSelectedItemId(target.id);
      setPicker(null);
      return;
    }
    acceptCandidate(target.figmaNodeId);
  }

  function acceptCandidate(figmaNodeId: string) {
    const candidate = candidatesById.get(figmaNodeId);
    if (!candidate) return;
    const suggestedType = (ITEM_TYPES as readonly string[]).includes(candidate.itemType)
      ? (candidate.itemType as ItemType)
      : 'Other';
    setPending({
      figmaNodeId: candidate.figmaNodeId,
      bbox: candidate.bbox,
      suggestedName: candidate.textContent || candidate.figmaName,
      suggestedType,
    });
    setPicker(null);
  }

  // Entry point for both "Anchor" (unanchored item) and "Re-anchor" (correcting a
  // suggested match) -- both are the same operation (assign a fresh anchor to an existing
  // item), just starting from a different anchorStatus.
  function startAnchoring(nodeId: string) {
    if (!canMutate || !design) return;
    setPicker(null);
    setPending(null);
    setSelectedItemId(null);
    setNotice(null);
    // Anchoring and bulk reclassification are separate flows over the same rows; leaving a
    // half-made selection alive across an anchoring click-chain is how a stray later "convert"
    // press ends up including rows the author picked minutes ago for a different reason.
    setSelectedForScope(new Set());
    setPendingScopeChange(null);
    setAnchoringItemId(nodeId);
  }

  async function finishAnchor(nodeId: string, input: Omit<ReAnchorInput, 'poolVersion'>) {
    // Only a genuinely unanchored item ('none') counts as coming FROM the sequential
    // "click through every unanchored row" flow -- re-anchoring a 'suggested' or 'stale'
    // item is always a standalone correction, not a step in that chain.
    const from = itemsById.get(nodeId);
    const wasUnanchored = from?.specScope !== 'screen' && from?.anchorStatus === 'none';
    const result = await reAnchorSpecItem(nodeId, { ...input, poolVersion: poolVersion ?? undefined });
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    setItems((prev) => prev.map((it) => (it.id === nodeId ? result.data : it)));
    setAnchoringItemId(null);
    // "Row unanchored -> click image -> anchor -> jump to next unanchored row": only chains
    // when the item just anchored came FROM the unanchored group.
    if (wasUnanchored) {
      const next = sortedItems.find((it) => it.id !== nodeId && it.specScope !== 'screen' && it.anchorStatus === 'none');
      if (next) setAnchoringItemId(next.id);
    }
  }

  function acceptAnchorCandidate(nodeId: string, figmaNodeId: string) {
    const candidate = candidatesById.get(figmaNodeId);
    if (!candidate || !activeDesignId) return;
    finishAnchor(nodeId, { bbox: candidate.bbox, designId: activeDesignId, figmaNodeId });
  }

  async function handleConfirmAnchor(nodeId: string) {
    const result = await confirmAnchor(nodeId);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    setItems((prev) => prev.map((it) => (it.id === nodeId ? result.data : it)));
  }

  function dropFromScopeSelection(nodeId: string) {
    setSelectedForScope((prev) => {
      if (!prev.has(nodeId)) return prev;
      const next = new Set(prev);
      next.delete(nodeId);
      return next;
    });
  }

  async function handleUnanchor(nodeId: string) {
    const result = await unanchorSpecItem(nodeId);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    setItems((prev) => prev.map((it) => (it.id === nodeId ? result.data : it)));
  }

  function toggleScopeSelection(nodeId: string) {
    setSelectedForScope((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }

  // Rows in the selection that would actually change in this direction. The selection is
  // shared across groups, so without this a press in one direction also rewrites every row
  // already in the target scope -- a no-op DB write that still stamps a SpecRevision on each.
  function idsForScopeChange(scope: 'node' | 'screen'): string[] {
    return [...selectedForScope].filter((id) => {
      const it = itemsById.get(id);
      return it != null && it.specScope !== scope;
    });
  }

  // Same job as idsForScopeChange below, but extracted to a pure module (board-bulk-selection.ts)
  // and tested there -- the counting is the part of these controls most likely to be subtly wrong,
  // and it is the part this component cannot exercise on its own.
  const anchorConfirmIds = idsForAnchorConfirm(selectedForScope, itemsById);
  const agentAckIds = idsForAgentAck(selectedForScope, itemsById);
  const statusChangeIds = idsForStatusChange(selectedForScope, itemsById, bulkStatus);

  async function applyBulkConfirmAnchors() {
    const ids = anchorConfirmIds;
    if (ids.length === 0) return;
    setScopeBusy(true);
    const result = await bulkConfirmAnchors(screenId, ids);
    setScopeBusy(false);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    const byId = new Map(result.data.map((n) => [n.id, n]));
    setItems((prev) => prev.map((it) => byId.get(it.id) ?? it));
    setSelectedForScope(new Set());
  }

  async function acknowledgeAgent(ids: string[]) {
    if (ids.length === 0) return;
    setScopeBusy(true);
    const result = await acknowledgeAgentAnchors(screenId, ids);
    setScopeBusy(false);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    const byId = new Map(result.data.map((n) => [n.id, n]));
    setItems((prev) => prev.map((it) => byId.get(it.id) ?? it));
    setSelectedForScope((prev) => new Set([...prev].filter((id) => !byId.has(id))));
  }

  async function applyBulkStatus() {
    const ids = statusChangeIds;
    if (ids.length === 0) return;
    setScopeBusy(true);
    const result = await bulkSetSpecItemStatus(screenId, ids, bulkStatus);
    setScopeBusy(false);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    const byId = new Map(result.data.map((n) => [n.id, n]));
    setItems((prev) => prev.map((it) => byId.get(it.id) ?? it));
    setSelectedForScope(new Set());
  }

  async function applyScopeChange(scope: 'node' | 'screen') {
    const ids = idsForScopeChange(scope);
    if (ids.length === 0) {
      setPendingScopeChange(null);
      return;
    }
    setScopeBusy(true);
    const result = await setSpecScope(screenId, ids, scope);
    setScopeBusy(false);
    setPendingScopeChange(null);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    const byId = new Map(result.data.map((n) => [n.id, n]));
    setItems((prev) => prev.map((it) => byId.get(it.id) ?? it));
    setSelectedForScope(new Set());
  }

  function toPoint(e: { clientX: number; clientY: number }): Point {
    // contentRef's rect already reflects the zoom/pan transform (getBoundingClientRect
    // returns the post-transform on-screen box), so this percent math is unaffected by scale.
    const rect = contentRef.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  }

  function zoomBy(factor: number) {
    const viewport = viewportRef.current;
    if (!viewport || !contentSize) return;
    const rect = viewport.getBoundingClientRect();
    const center: Point = { x: rect.width / 2, y: rect.height / 2 };
    autoFitRef.current = false;
    setPicker(null);
    setTransform((t) => clampPan(zoomAt(t, center, factor), contentSize, viewportSize));
  }

  function resetFit() {
    if (!contentSize) return;
    autoFitRef.current = true;
    setPicker(null);
    setTransform(fitTransform(contentSize, viewportSize));
  }

  const dragStartRef = useRef<Point | null>(null);

  function handleImageMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    if (!drawMode || picker || pending) return;
    const start = toPoint(e);
    dragStartRef.current = start;
    setDragRect({ start, current: start });
  }

  // Middle button always pans; left button pans only while Space is held. Anything else
  // falls through to the existing draw-mode start.
  function handleContentMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    if (e.button === 1 || (e.button === 0 && spacePressed)) {
      e.preventDefault();
      setPicker(null);
      panStateRef.current = { startX: e.clientX, startY: e.clientY, startTx: transform.tx, startTy: transform.ty };
      didPanRef.current = false;
      setIsPanning(true);
      return;
    }
    handleImageMouseDown(e);
  }

  // Window-level, not just on the image div: releasing the mouse outside the image bounds
  // (easy to do when drawing near an edge, exactly where hand-drawing is most needed) must
  // still finalize the drag -- a div-only mouseup left it stuck forever on every release
  // outside the element, silently no-op'ing every future click with no recovery.
  useEffect(() => {
    if (!dragRect) return;
    function onMove(e: MouseEvent) {
      const current = toPoint(e);
      setDragRect((d) => (d ? { start: d.start, current } : d));
    }
    function onUp(e: MouseEvent) {
      const current = toPoint(e);
      const start = dragStartRef.current;
      setDragRect(null);
      setDrawMode(false);
      dragStartRef.current = null;
      if (!start) return;
      const bbox: BBoxPercent = {
        x: Math.min(start.x, current.x),
        y: Math.min(start.y, current.y),
        w: Math.abs(current.x - start.x),
        h: Math.abs(current.y - start.y),
      };
      if (bbox.w < 0.005 || bbox.h < 0.005) return; // accidental click, not a drag
      if (anchoringItemId && activeDesignId) {
        finishAnchor(anchoringItemId, { bbox, designId: activeDesignId });
        return;
      }
      setPending({ bbox, suggestedName: '', suggestedType: 'Other' });
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    // Re-subscribe only on the null <-> non-null transition (drag start/stop), not on
    // every intermediate move -- dragRect's `current` field changes on every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragRect != null]);

  function handleImageClick(e: React.MouseEvent<HTMLDivElement>) {
    // A left-drag pan ends with a synthetic click on mouseup -- swallow exactly one.
    if (didPanRef.current) {
      didPanRef.current = false;
      return;
    }
    if (drawMode || picker || pending || dragRect) return;
    const point = toPoint(e);

    // Anchor mode only ever picks a Figma candidate for the item being (re-)anchored --
    // an existing saved item isn't a valid anchor source, so it's excluded from the pool
    // entirely rather than handled as a reachable-but-wrong target in acceptTarget.
    // (anchoringItemId can't actually be set for a reviewer -- startAnchoring no-ops -- but
    // the check stays first regardless, same defense-in-depth as everywhere else here.)
    if (canMutate && anchoringItemId) {
      const anchorTargets = buildPickTargets({ point, items: [], candidates });
      if (anchorTargets.length === 0) {
        setNotice(labels.noCandidateHint);
        return;
      }
      setNotice(null);
      if (anchorTargets.length === 1 && anchorTargets[0].kind === 'candidate') {
        acceptAnchorCandidate(anchoringItemId, anchorTargets[0].figmaNodeId);
        return;
      }
      const contentRect = contentRef.current!.getBoundingClientRect();
      const viewportRect = viewportRef.current!.getBoundingClientRect();
      const anchorPx = {
        left: contentRect.left - viewportRect.left + point.x * contentRect.width,
        top: contentRect.top - viewportRect.top + point.y * contentRect.height,
      };
      setPicker({ point, anchorPx, targets: anchorTargets, focusKey: targetKey(anchorTargets[0]), historyStack: [] });
      return;
    }

    // No hitItem short-circuit here -- buildPickTargets does the hit-testing for both
    // pools and merges/dedupes/ranks them (see packages/shared/pick-targets.ts). A saved
    // item's bbox no longer blocks the candidates nested underneath it.
    const pickableItems = sortedItems
      .filter((it) => it.bbox && it.designId === activeDesignId)
      .map((it) => ({
        id: it.id,
        figmaNodeId: it.figmaNodeId,
        bbox: it.bbox!,
        itemType: it.itemType,
        figmaName: it.figmaName,
        textContent: it.textContent,
        figmaComponentId: it.figmaComponentId,
      }));
    // A reviewer can only ever select an existing item -- candidates are excluded from the
    // pool entirely so a click never opens the create-item flow (which would just fail
    // server-side anyway).
    const targets = buildPickTargets({ point, items: pickableItems, candidates: canMutate ? candidates : [] });

    if (targets.length === 0) {
      setNotice(labels.noCandidateHint);
      return;
    }
    setNotice(null);

    // Fast path: a single saved item and nothing unclaimed underneath it -- select it
    // directly, same zero-extra-click flow as before this phase for the common case of
    // clicking a small saved node to edit it.
    if (targets.length === 1 && targets[0].kind === 'item') {
      setSelectedItemId(targets[0].id);
      return;
    }

    // Popover renders outside the transformed content layer (viewport px, not %) so its
    // text and layout don't scale with the canvas zoom -- captured once here since the
    // picker closes on any subsequent zoom/pan (see the wheel/pan handlers).
    const contentRect = contentRef.current!.getBoundingClientRect();
    const viewportRect = viewportRef.current!.getBoundingClientRect();
    const anchorPx = {
      left: contentRect.left - viewportRect.left + point.x * contentRect.width,
      top: contentRect.top - viewportRect.top + point.y * contentRect.height,
    };
    setPicker({ point, anchorPx, targets, focusKey: targetKey(targets[0]), historyStack: [] });
  }

  async function handleDelete(nodeId: string) {
    const incoming = await getIncomingRefs([`node:${nodeId}`], locale);
    if (incoming.success && incoming.data.length > 0 && !window.confirm(formatIncomingRefsWarning(incoming.data, refsT))) return;
    const result = await deleteSpecItem(nodeId);
    if (!result.success) {
      setNotice(result.error);
      return;
    }
    setItems((prev) => prev.filter((it) => it.id !== nodeId));
    if (selectedItemId === nodeId) setSelectedItemId(null);
    // A deleted id left in the bulk selection makes the NEXT conversion fail wholesale with
    // "some of those items are not on this screen" -- a true statement about the wrong cause.
    dropFromScopeSelection(nodeId);
  }

  async function handleCreateSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!pending) return;
    setCreating(true);
    setCreateError(null);
    const formData = new FormData(e.currentTarget);
    const itemName = locFromForm(formData, 'name', specLanguages);
    const itemType = String(formData.get('itemType') ?? 'Other') as ItemType;

    const result = await createSpecItem(screenId, {
      itemName,
      itemType,
      bbox: pending.bbox,
      designId: pending.bbox ? activeDesignId ?? undefined : undefined,
      figmaNodeId: pending.figmaNodeId,
      poolVersion: pending.bbox ? poolVersion ?? undefined : undefined,
    });
    setCreating(false);
    if (!result.success) {
      setCreateError(result.error);
      return;
    }
    setItems((prev) => [...prev, result.data]);
    setPending(null);
  }

  async function handleCreateSection(values: NewSectionValues): Promise<SectionDTO | null> {
    setCreatingSection(true);
    setSectionError(null);
    const result = await createSection(screenId, {
      code: values.code,
      name: trimLoc(values.name),
    });
    setCreatingSection(false);
    if (!result.success) {
      setSectionError(result.error);
      return null;
    }
    setSections((prev) => [...prev, result.data]);
    setNewSectionOpen(false);
    return result.data;
  }

  // The author's own write on the open item that replaced its logic (link, unlink, rule codes): the
  // logic editor reloads, every other field keeps what the author is typing. The version baseline
  // follows only when nobody else wrote in between (the version moved by exactly this write);
  // otherwise it stays, so the form stays stale and a save still conflicts instead of overwriting.
  function adoptOwnLogicWrite(node: NodeDTO, spec: SpecDetailDTO, bumped: boolean) {
    setOpened((prev) => {
      if (!prev || prev.item.id !== node.id) return prev;
      const consecutive = node.contentVersion === prev.item.contentVersion + (bumped ? 1 : 0);
      return {
        ...prev,
        item: consecutive ? { ...prev.item, contentVersion: node.contentVersion } : prev.item,
        spec: prev.spec ? { ...prev.spec, logic: spec.logic, sharedSpec: spec.sharedSpec } : spec,
        logicLoad: prev.logicLoad + 1,
      };
    });
  }

  // A fresh load of the open form from `node`: the fields remount on it. The caller copies the draft out first.
  // Ignored when the author has since opened another item (a restore that finished late). Reads
  // the selection through a ref: async callers hold this function from an older render.
  function reloadForm(node: NodeDTO, spec: SpecDetailDTO | null) {
    if (node.id !== selectedItemIdRef.current) return;
    setOpened((prev) => ({ item: node, spec, load: (prev?.load ?? 0) + 1, logicLoad: 0 }));
    setFormItemType(node.itemType as ItemType);
    setDetailError(null);
  }

  // "Load latest".
  function handleShowLatest() {
    if (selectedItem) reloadForm(selectedItem, specs[selectedItem.id] ?? null);
  }

  async function handleSaveDetail(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedItem) return;
    setSavingDetail(true);
    setDetailError(null);
    setPlainCodes(null);
    const formData = new FormData(e.currentTarget);
    const itemType = String(formData.get('itemType') ?? selectedItem.itemType) as ItemType;
    const sectionIdValue = String(formData.get('sectionId') ?? '');

    const result = await saveSpecDetail(selectedItem.id, {
      itemName: locFromForm(formData, 'name', specLanguages),
      itemType,
      sectionId: sectionIdValue || null,
      status: String(formData.get('status') ?? 'draft') as NodeStatus,
      spec: {
        required: formData.get('required') === 'on',
        min: String(formData.get('min') ?? ''),
        max: String(formData.get('max') ?? ''),
        default: String(formData.get('defaultValue') ?? ''),
        formatPlaceholder: String(formData.get('formatPlaceholder') ?? ''),
        // Omitted entirely (not blank) when the logic fields rendered without a `name` --
        // spec-form-modal does that exactly when this node follows a SharedSpec, so a save here
        // changes name/status/required without touching, or being blocked over, logic.
        ...(formData.has(`logic_${primaryLanguage}`) ? { logic: locFromForm(formData, 'logic', specLanguages) } : {}),
      },
    }, { expectedContentVersion: (opened?.item.id === selectedItem.id ? opened.item : selectedItem).contentVersion });
    setSavingDetail(false);
    if (!result.success) {
      if (result.error === SPEC_CONFLICT) {
        // Nothing was written and the form stays open with the draft. Pull the newer version so
        // the panel can offer "Load latest" -- with realtime off nothing else would fetch it.
        setDetailError(realtimeT('conflict'));
        router.refresh();
        return;
      }
      setDetailError(result.error);
      return;
    }
    setItems((prev) => prev.map((it) => (it.id === result.data.node.id ? result.data.node : it)));
    setSpecs((prev) => ({ ...prev, [result.data.node.id]: result.data.spec }));
    // The saved values are what the fields already show: new baseline, no remount.
    setOpened((prev) => (prev && prev.item.id === result.data.node.id ? { ...prev, item: result.data.node, spec: result.data.spec } : prev));
    // Hand-typed rule codes: keep the editor open only when something is actionable (a code that
    // matches a rule); unmatched-only codes close as before.
    if (result.data.plainRuleCodes.some((h) => h.match)) {
      setPlainCodes({ nodeId: result.data.node.id, hits: result.data.plainRuleCodes });
      return;
    }
    setPlainCodes(null);
    setSelectedItemId(null);
  }

  // Author-clicked conversion of hand-typed codes; returns an error message or null.
  async function handleLinkPlainRuleCodes(): Promise<string | null> {
    if (!selectedItem) return null;
    const result = await linkPlainRuleCodes(selectedItem.id);
    if (!result.success) return result.error;
    setItems((prev) => prev.map((it) => (it.id === result.data.node.id ? result.data.node : it)));
    setSpecs((prev) => ({ ...prev, [result.data.node.id]: result.data.spec }));
    adoptOwnLogicWrite(result.data.node, result.data.spec, true);
    setPlainCodes({ nodeId: result.data.node.id, hits: result.data.plainRuleCodes });
    return null;
  }

  // Restoring re-runs saveSpecDetail server-side (see spec-revisions.ts), so the result shape
  // -- and the state merge -- match handleSaveDetail's exactly.
  function handleRevisionRestored(result: { node: NodeDTO; spec: SpecDetailDTO }) {
    setItems((prev) => prev.map((it) => (it.id === result.node.id ? result.node : it)));
    setSpecs((prev) => ({ ...prev, [result.node.id]: result.spec }));
    // A restore rewrites every field: the form reloads on it (spec-form-modal copied the draft out).
    reloadForm(result.node, result.spec);
  }

  // link/unlink both touch exactly the ONE node the editor has open -- same merge shape as
  // handleRevisionRestored.
  function handleSharedSpecLinkChanged(result: { node: NodeDTO; spec: SpecDetailDTO }) {
    setItems((prev) => prev.map((it) => (it.id === result.node.id ? result.node : it)));
    setSpecs((prev) => ({ ...prev, [result.node.id]: result.spec }));
    // Linking replaces the logic and bumps the version; unlinking keeps both.
    adoptOwnLogicWrite(result.node, result.spec, result.spec.sharedSpec != null);
  }

  // A SharedSpec edit fans out to every consumer, which can include nodes on OTHER screens
  // this board has no state for -- only patch the ones this board actually knows about.
  //
  // Two different sets, deliberately. `logic` is copied ONLY onto `updatedNodeIds`, the exact
  // rows the server rewrote. The label (`code`/`name`) is refreshed on every locally-known node
  // linked to this shared spec, whatever the server wrote: a name-only patch is allowed even
  // when a consumer screen is approved, and it deliberately returns an EMPTY `updatedNodeIds`
  // because it touched no Spec row. Keying the label refresh off that list -- as this did while
  // the list was always the full consumer set -- left every open node showing the old name
  // until a reload, on the rename path specifically.
  function handleSharedSpecUpdated(result: { sharedSpec: SharedSpecDTO; updatedNodeIds: string[] }) {
    const rewritten = new Set(result.updatedNodeIds);
    const patch = (nodeId: string, existing: SpecDetailDTO): SpecDetailDTO | null => {
      const isRewritten = rewritten.has(nodeId);
      if (!isRewritten && existing.sharedSpec?.id !== result.sharedSpec.id) return null;
      return {
        ...existing,
        ...(isRewritten ? { logic: result.sharedSpec.logic } : {}),
        sharedSpec: { id: result.sharedSpec.id, code: result.sharedSpec.code, name: result.sharedSpec.name },
      };
    };
    setSpecs((prev) => {
      const next = { ...prev };
      for (const [nodeId, existing] of Object.entries(prev)) {
        if (!existing) continue;
        const patched = patch(nodeId, existing);
        if (patched) next[nodeId] = patched;
      }
      return next;
    });
    // The fan-out bumped each rewritten node's contentVersion by one (shared-spec-core.ts). The
    // open form's baseline follows, or the author's next save would conflict with their own edit;
    // `items` gets the real number from the refresh that comes with the action. Only the (read-only,
    // linked) logic editor reloads.
    setOpened((prev) => {
      if (!prev?.spec) return prev;
      const patched = patch(prev.item.id, prev.spec);
      if (!patched) return prev;
      if (!rewritten.has(prev.item.id)) return { ...prev, spec: patched };
      return { ...prev, item: { ...prev.item, contentVersion: prev.item.contentVersion + 1 }, spec: patched, logicLoad: prev.logicLoad + 1 };
    });
  }

  // Bulk unlink (from the edit dialog's "unlink all consumers") -- text is untouched, only the
  // link goes away, same effect as handleUnlinkAll's single-node counterpart repeated per id.
  function handleSharedSpecUnlinkedAll(unlinkedNodeIds: string[]) {
    setSpecs((prev) => {
      const next = { ...prev };
      for (const nodeId of unlinkedNodeIds) {
        const existing = next[nodeId];
        if (!existing) continue;
        next[nodeId] = { ...existing, sharedSpec: null };
      }
      return next;
    });
    setOpened((prev) => (prev?.spec && unlinkedNodeIds.includes(prev.item.id) ? { ...prev, spec: { ...prev.spec, sharedSpec: null } } : prev));
  }

  function handleCommentChanged(comment: NodeCommentDTO) {
    setComments((prev) => {
      const forNode = prev[comment.nodeId] ?? [];
      const existingIndex = forNode.findIndex((c) => c.id === comment.id);
      const nextForNode =
        existingIndex === -1 ? [...forNode, comment] : forNode.map((c) => (c.id === comment.id ? comment : c));
      return { ...prev, [comment.nodeId]: nextForNode };
    });
  }

  function renderItemRow(it: NodeDTO, extraActions?: React.ReactNode, options: { selectable?: boolean } = {}) {
    const spec = specs[it.id];
    const unresolvedCount = (comments[it.id] ?? []).filter((c) => c.resolvedAt == null).length;
    const nodeInput = { id: it.id, itemName: it.itemName, sectionId: it.sectionId, anchorStatus: it.anchorStatus, specScope: it.specScope };
    const specInput = spec ? { logic: spec.logic } : null;
    const completeness = itemCompleteness(nodeInput, specInput, primaryLanguage, { anchorsRequired: designs.length > 0 });
    // The two badges below are the two axes, and they are never the same colour. Nothing is
    // written yet is work blocking the item; not translated yet is where the work has got to.
    const untranslated = untranslatedLanguages({ node: nodeInput, spec: specInput }, specLanguages, primaryLanguage);
    // Recomputed from the live `specs` state, so fixing a ref in the panel clears the tag.
    const brokenRefCount = spec && specRefs ? refKeysIn([spec.logic]).filter((key) => specRefs.isBroken(key)).length : 0;
    // Scope is checked before anchorStatus: a screen-scoped item is 'none' forever by
    // construction, so falling through to the anchor chain would tag finished business rules
    // with the same amber "not anchored yet" chip as genuinely outstanding work -- the exact
    // conflation this whole change exists to remove.
    const presence = presenceFor(it.id);
    const outline = presenceOutline(presence);
    // Only a Ready row can carry the flag. The tag toggles the reviewer's note; "Checked" needs
    // edit rights and a design, like the other anchor actions.
    const agentConfirmed = it.specScope !== 'screen' && it.anchorStatus === 'confirmed' && it.anchorConfirmedVia === 'agent';
    // After acknowledgement the flag is gone but the reviewer's note stays readable behind a
    // neutral tag.
    const keptNote = it.specScope !== 'screen' && it.anchorStatus === 'confirmed' && it.anchorConfirmedVia === 'human' && it.anchorReviewNote != null;
    const agentNoteOpen = (agentConfirmed || keptNote) && openAgentNotes.has(it.id);
    const toggleAgentNote = () =>
      setOpenAgentNotes((prev) => {
        const next = new Set(prev);
        if (!next.delete(it.id)) next.add(it.id);
        return next;
      });
    const hasCheckbox = Boolean(options.selectable && canMutate);
    const selectRow = () => {
      setPicker(null);
      setAnchoringItemId(null);
      setSelectedItemId(it.id);
    };
    const statusTag =
      it.specScope === 'screen'
        ? { cls: 'tag-neutral', text: labels.scopeLogicTag }
        : it.anchorStatus === 'confirmed'
        ? { cls: 'tag-positive', text: labels.anchorReady }
        : it.anchorStatus === 'suggested'
          ? { cls: 'tag-warning', text: labels.anchorSuggested }
          : it.anchorStatus === 'stale'
            ? { cls: 'tag-danger', text: labels.anchorStale }
            : { cls: 'tag-warning', text: labels.anchorUnanchored };
    return (
      <li
        key={it.id}
        data-item-id={it.id}
        // Two fixed tiers at any panel width: code + name and the ⋯ menu on the first line; every
        // tag, then the row's work buttons, on the second (wrapping only within it). Before, the tags shared the
        // name's line and wrapped wherever they ran out of room, so neighbouring rows broke at
        // different points.
        className={`grid ${hasCheckbox ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto]'} items-center gap-x-2 gap-y-1 px-2 py-1.5 transition-colors duration-150 ${
          it.id === selectedItemId || it.id === anchoringItemId ? 'bg-accent-soft' : ''
        }`}
        // Someone else on this row: a hairline in their colour when selected, thicker while editing.
        style={outline ? { outline: `${outline.thick ? 2 : 1}px solid ${outline.color}`, outlineOffset: -1 } : undefined}
      >
        {hasCheckbox && (
          <input
            type="checkbox"
            checked={selectedForScope.has(it.id)}
            onChange={() => toggleScopeSelection(it.id)}
            aria-label={it.itemName[locale] || it.id}
            className="shrink-0"
          />
        )}
        <button
          type="button"
          onClick={selectRow}
          className="flex min-w-0 cursor-pointer items-center gap-2 rounded-xs text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span className="w-14 shrink-0 font-mono text-xs text-ink-faint">
            {itemCodeLabel({ specScope: it.specScope, badge: it.badgeNumber, ruleNumber: it.ruleNumber, externalKey: it.externalKey })}
          </span>
          {/* The name is what a reader recognises the row by: one line, never under 6rem. */}
          <span data-testid="board-item-name" title={it.itemName[locale] || it.figmaName || it.id} className="min-w-24 flex-1 truncate">
            {it.itemName[locale] || it.figmaName || it.id}
          </span>
        </button>
        <div data-testid="item-row-actions" className="flex shrink-0 items-center gap-1">
          {/* Behind the row menu and a confirmation: a red Delete on every one of 40-odd rows was
              both the loudest thing in the list and one stray click from losing a written spec. */}
          {canMutate && (
            <RowMenu
              items={[
                {
                  label: boardT('deleteItem'),
                  tone: 'danger',
                  confirm: { title: boardT('deleteItemConfirm', { name: it.itemName[locale] || it.figmaName || it.id }), confirmLabel: labels.deleteButton },
                  onSelect: () => void handleDelete(it.id),
                },
              ]}
            />
          )}
        </div>
        {/* Indented to start under the name. A click on its empty space selects the row like the
            name does (mouse convenience; keyboard users have the name button). */}
        <div
          data-testid="item-row-tags"
          onClick={selectRow}
          className={`${hasCheckbox ? 'col-start-2' : 'col-start-1'} col-end-[-1] flex min-w-0 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 pl-16`}
        >
          <span className="tag tag-neutral shrink-0">{it.itemType}</span>
          <span className={`tag ${statusTag.cls} shrink-0`}>{statusTag.text}</span>
          {!completeness.isWritten ? (
            <span className="tag tag-warning shrink-0">{labels.notWrittenHint}</span>
          ) : untranslated.length > 0 ? (
            <span className="tag tag-neutral shrink-0">
              {formatMessage(labels.untranslatedHint, { langs: untranslated.map(specLanguageLabel).join(', ') })}
            </span>
          ) : null}
          {unresolvedCount > 0 && (
            <span className="tag tag-accent shrink-0">{formatMessage(commentLabels.badgeTag, { count: unresolvedCount })}</span>
          )}
          {brokenRefCount > 0 && <span className="tag tag-danger shrink-0">{refsT('brokenTag', { count: brokenRefCount })}</span>}
          {presence.editing.length > 0 && <span className="tag tag-warning shrink-0">{editingTag(presence.editing.map(nameOf))}</span>}
          {(agentConfirmed || keptNote) && (
            // Its own button, not inside the name button (a button inside a button is invalid
            // and screen readers flatten it). Clicking it never selects the row.
            <button
              type="button"
              aria-expanded={agentNoteOpen}
              data-testid={agentConfirmed ? 'agent-confirmed-tag' : 'review-note-tag'}
              onClick={(e) => {
                e.stopPropagation();
                toggleAgentNote();
              }}
              className={`tag ${agentConfirmed ? 'tag-warning' : 'tag-neutral'} shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
            >
              {agentConfirmed ? labels.agentConfirmedTag : labels.reviewNoteTag}
            </button>
          )}
          {it.bbox && it.designId && it.designId !== activeDesignId && (
            <Link
              href={`?design=${it.designId}`}
              title={labels.anchoredElsewhereHint}
              onClick={(e) => e.stopPropagation()}
              className="tag tag-accent max-w-full truncate hover:underline"
            >
              {designLabelById.get(it.designId) ?? it.designId}
            </Link>
          )}
          <PresenceDots presence={presence} tone="list" someone={realtimeT('someone')} />
          {/* The row's work buttons sit at the end of tier 2, not beside the name: two of them
              (Confirm + Re-anchor) need ~190px, which a 300px pane cannot spare on the name's
              line without drawing the name under them. Here they wrap instead. */}
          {((agentConfirmed && canMutate && design) || extraActions) && (
            <div data-testid="item-row-work" onClick={(e) => e.stopPropagation()} className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
              {agentConfirmed && canMutate && design && (
                <button
                  type="button"
                  disabled={scopeBusy}
                  onClick={() => void acknowledgeAgent([it.id])}
                  className="btn btn-sm btn-outline shrink-0"
                >
                  {labels.acknowledgeButton}
                </button>
              )}
              {extraActions}
            </div>
          )}
        </div>
        {agentNoteOpen && (
          <div className="col-span-full rounded-xs bg-surface-2 px-2 py-1.5 text-xs" data-testid="agent-review-note">
            <p className="font-medium text-ink-muted">{labels.agentReviewNoteTitle}</p>
            <p className="whitespace-pre-wrap text-ink">{it.anchorReviewNote || '—'}</p>
          </div>
        )}
      </li>
    );
  }

  // The form renders from `opened`. When a refresh removed the open item (someone deleted it), the
  // panel stays on that snapshot, read-only, so the author can still copy the draft.
  const openItem = selectedItem ?? (selectedItemId && opened?.item.id === selectedItemId ? opened.item : null);
  const itemDeleted = !selectedItem && openItem != null;
  const formSource: OpenedSpec | null = openItem
    ? opened?.item.id === openItem.id
      ? opened
      : { item: openItem, spec: specs[openItem.id] ?? null, load: 0, logicLoad: 0 }
    : null;

  const focusedTarget = picker ? targetFromKey(picker.focusKey) : null;
  const focusedCandidate = focusedTarget?.kind === 'candidate' ? candidatesById.get(focusedTarget.figmaNodeId) : undefined;
  const popoverTargets = picker ? picker.targets.slice(0, POPOVER_MAX) : [];

  return (
    <div ref={boardRef} className="flex flex-col gap-6 lg:flex-row">
      <div className="min-w-0 flex-1">
        {design ? (
          <>
            {anchoringItem ? (
              <div className="mb-2 flex items-center justify-between gap-4 rounded-md border border-accent bg-accent-soft px-3 py-2 text-sm text-accent-text">
                <p className="truncate">
                  {formatMessage(labels.anchoringHint, { name: anchoringItem.itemName[locale] || anchoringItem.figmaName || anchoringItem.id })}
                </p>
                <button type="button" onClick={() => setAnchoringItemId(null)} className="btn btn-sm btn-ghost shrink-0">
                  {labels.cancelAnchoringButton}
                </button>
              </div>
            ) : (
              /* Hidden with the canvas: both the hint and the draw-by-hand toggle describe
                 clicking and dragging on a surface that is not on screen below `md`. */
              <div className="mb-2 hidden items-center justify-between gap-4 md:flex">
                <p className="text-sm text-ink-muted">{labels.clickHint}</p>
                {canMutate && (
                  <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="accent-accent"
                      checked={drawMode}
                      onChange={(e) => {
                        setDrawMode(e.target.checked);
                        setPicker(null);
                      }}
                    />
                    {labels.drawByHandLabel}
                  </label>
                )}
              </div>
            )}

            {/* Below `md` the canvas is hidden and this stands in for it. Anchoring means
                dragging a rectangle onto a Figma screenshot to within a few pixels; at 390px the
                design renders about 180px wide, so the work is not merely awkward, it cannot be
                done accurately at all. What the old layout gave instead was ~600px of empty dark
                surface with a thumbnail in it, which reads as a broken page rather than as a
                surface that wants a bigger screen.
                The spec list below stays visible and usable, so the page is still worth opening
                on a phone to READ what has been anchored -- just not to do the anchoring. */}
            <p className="empty-state md:hidden">{labels.canvasTooNarrow}</p>

            {/* `hidden` is safe for the measurement effect: it refuses to capture a baseWidth
                from a sub-50px reading, and its ResizeObserver re-measures the moment the canvas
                becomes visible again on a rotate or resize. */}
            <div
              ref={viewportRef}
              className="relative hidden w-full select-none overflow-hidden rounded-lg border border-line bg-surface-2 md:block"
              style={{ height: 'calc(100dvh - 240px)', minHeight: 480 }}
            >
              <div
                ref={contentRef}
                className={`absolute left-0 top-0 origin-top-left ${
                  drawMode ? 'cursor-crosshair' : spacePressed || isPanning ? 'cursor-grab' : ''
                }`}
                style={{
                  width: baseWidth ?? '100%',
                  aspectRatio: `${width} / ${height}`,
                  transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})`,
                }}
                onClick={handleImageClick}
                onMouseDown={handleContentMouseDown}
              >
                <Image src={backgroundUrl} alt="" fill unoptimized priority className="object-contain" draggable={false} />

                {/* Hairlines tethering de-collided chips back to the box corner they belong to.
                    Drawn before the boxes so each opaque chip covers the end of its own line.
                    The viewBox is the content's RENDERED pixel size -- the same space
                    layoutBadges worked in -- and since this svg fills a box with exactly that
                    aspect ratio, the mapping is 1:1 with no conversion. non-scaling-stroke keeps
                    the hairline at 1px through the canvas zoom. */}
                {displacedBadges.length > 0 && contentSize && (
                  <svg
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    viewBox={`0 0 ${contentSize.width * transform.scale} ${contentSize.height * transform.scale}`}
                    aria-hidden="true"
                  >
                    {displacedBadges.map((p) => (
                      <line
                        key={p.id}
                        x1={p.anchorX}
                        y1={p.anchorY}
                        x2={p.cx}
                        y2={p.cy}
                        stroke="rgb(0 0 0 / 0.55)"
                        strokeWidth={1}
                        strokeDasharray="2 2"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </svg>
                )}

                {sortedItems
                  .filter((it) => it.bbox && it.designId === activeDesignId)
                  .map((it) => {
                    const presence = presenceFor(it.id);
                    const outline = presenceOutline(presence);
                    return (
                    <div
                      key={it.id}
                      className={`absolute flex items-start justify-start border text-xs font-semibold ${
                        it.id === selectedItemId
                          ? 'border-bbox-active bg-bbox-active/20'
                          : it.anchorStatus === 'stale'
                            // Ghost: ex-anchor kept only as a visual "it used to be here" hint --
                            // ineligible for export (buildBundle whitelists confirmed only).
                            ? 'border-dashed border-bbox-pending/70 bg-bbox-pending/10 opacity-60'
                            : 'border-bbox-anchored/80 bg-bbox-anchored/10'
                      }`}
                      style={{
                        left: `${it.bbox!.x * 100}%`,
                        top: `${it.bbox!.y * 100}%`,
                        width: `${it.bbox!.w * 100}%`,
                        height: `${it.bbox!.h * 100}%`,
                        zIndex: it.zOrder,
                        borderWidth: Math.max(1, 2 / transform.scale),
                      }}
                    >
                      {/* Someone else's outline, outside the box's own border: thin while they have it
                          selected, thick while they edit it. Before the chip so the chip stays on top. */}
                      {outline && (
                        <span
                          aria-hidden
                          className="pointer-events-none absolute"
                          style={{
                            inset: -Math.max(1, 2 / transform.scale) * 2,
                            border: `${(outline.thick ? 3 : 1.5) / transform.scale}px solid ${outline.color}`,
                          }}
                        />
                      )}
                      {/* Transform reads right-to-left: centre the chip on the box's corner,
                          undo the canvas zoom so it keeps a constant screen size, then apply the
                          de-collision offset. The offsets are divided by the scale because they
                          are screen pixels being expressed in the scaled content's own units.
                          (Ordering matters: with the centring applied last-to-first instead, the
                          -50% shift is measured before the counter-scale and the chip drifts off
                          its corner as you zoom.) */}
                      {/* Stays black-on-white in BOTH themes, and is the one place in the app
                          that does not theme. It sits on a Figma screenshot whose own colours
                          the app neither controls nor knows, so a themed chip would follow the
                          page instead of the thing it labels — and turn invisible the moment
                          the design underneath happens to match it. */}
                      <span
                        className="relative rounded-full bg-black/70 px-1.5 font-mono text-white"
                        style={{
                          transform: `translate(${(badgeById.get(it.id)?.dx ?? 0) / transform.scale}px, ${
                            (badgeById.get(it.id)?.dy ?? 0) / transform.scale
                          }px) scale(${1 / transform.scale}) translate(-50%, -50%)`,
                          transformOrigin: 'top left',
                        }}
                      >
                        {it.externalKey || it.badgeNumber}
                        {/* Hung off the chip's corner, outside the badge layout's footprint. */}
                        {outline && (
                          <span className="pointer-events-none absolute top-0 left-full ml-0.5 flex items-center gap-1 font-sans whitespace-nowrap">
                            <PresenceDots presence={presence} tone="canvas" someone={realtimeT('someone')} />
                            {presence.editing.length > 0 && (
                              <span className="rounded-full bg-black/70 px-1.5 font-normal text-white">{editingTag(presence.editing.map(nameOf))}</span>
                            )}
                          </span>
                        )}
                      </span>
                    </div>
                    );
                  })}

                {focusedCandidate && (
                  <div
                    className="pointer-events-none absolute border-dashed border-bbox-active bg-bbox-active/20"
                    style={{
                      left: `${focusedCandidate.bbox.x * 100}%`,
                      top: `${focusedCandidate.bbox.y * 100}%`,
                      width: `${focusedCandidate.bbox.w * 100}%`,
                      height: `${focusedCandidate.bbox.h * 100}%`,
                      borderWidth: Math.max(1, 2 / transform.scale),
                    }}
                  />
                )}

                {dragRect && (
                  <div
                    className="pointer-events-none absolute border-bbox-active bg-bbox-active/20"
                    style={{
                      left: `${Math.min(dragRect.start.x, dragRect.current.x) * 100}%`,
                      top: `${Math.min(dragRect.start.y, dragRect.current.y) * 100}%`,
                      width: `${Math.abs(dragRect.current.x - dragRect.start.x) * 100}%`,
                      height: `${Math.abs(dragRect.current.y - dragRect.start.y) * 100}%`,
                      borderWidth: Math.max(1, 2 / transform.scale),
                    }}
                  />
                )}
              </div>

              {picker && (
                <div
                  className="card absolute z-10 w-64 p-2 text-xs shadow-pop"
                  style={{
                    left: Math.min(picker.anchorPx.left, Math.max(0, viewportSize.width - 272)),
                    top: Math.min(picker.anchorPx.top, Math.max(0, viewportSize.height - 220)),
                  }}
                >
                  <div className="mb-1 flex items-baseline justify-between gap-2">
                    <p className="font-medium">{labels.pickerTitle}</p>
                    {(() => {
                      const idx = picker.targets.findIndex((t) => targetKey(t) === picker.focusKey);
                      return idx === -1 ? null : (
                        <span className="tabular-nums text-ink-faint">
                          {formatMessage(labels.pickerPosition, { index: idx + 1, total: picker.targets.length })}
                        </span>
                      );
                    })()}
                  </div>
                  <ul className="mb-2 max-h-40 overflow-y-auto">
                    {popoverTargets.map((target) => {
                      const key = targetKey(target);
                      const rowClassName = `block w-full cursor-pointer truncate rounded px-1.5 py-0.5 text-left transition-colors duration-150 ${
                        key === picker.focusKey ? 'bg-accent-soft text-accent-text' : 'hover:bg-surface-2'
                      }`;
                      const onSelectRow = () => setPicker((p) => (p ? { ...p, focusKey: key, historyStack: [] } : p));
                      if (target.kind === 'item') {
                        const item = itemsById.get(target.id);
                        if (!item) return null;
                        return (
                          <li key={key}>
                            <button type="button" onClick={onSelectRow} className={rowClassName}>
                              {item.externalKey || `#${item.badgeNumber}`} {item.itemName[locale] || item.figmaName || item.id}{' '}
                              <span className="tag tag-positive">{labels.pickerExistingTag}</span>
                            </button>
                          </li>
                        );
                      }
                      const c = candidatesById.get(target.figmaNodeId);
                      if (!c) return null;
                      return (
                        <li key={key}>
                          <button type="button" onClick={onSelectRow} className={rowClassName}>
                            {c.textContent || c.figmaName}{' '}
                            <span className="text-ink-faint">
                              ({c.itemType}
                              {c.figmaComponentId ? ' · component' : ''})
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mb-2 text-ink-faint">{labels.pickerKeyHints}</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => acceptTarget(targetFromKey(picker.focusKey))}
                      className="btn btn-sm btn-primary"
                    >
                      {labels.useThisButton}
                    </button>
                    {canMutate && (
                      <button
                        type="button"
                        onClick={() => {
                          setPicker(null);
                          setDrawMode(true);
                        }}
                        className="btn btn-sm btn-outline"
                      >
                        {labels.drawByHandLabel}
                      </button>
                    )}
                    <button type="button" onClick={() => setPicker(null)} className="btn btn-sm btn-ghost">
                      {labels.cancelPickerButton}
                    </button>
                  </div>
                </div>
              )}

              <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-md border border-line bg-surface/90 p-1 text-xs shadow-pop backdrop-blur">
                <button
                  type="button"
                  title={labels.zoomOutButton}
                  onClick={() => zoomBy(1 / 1.25)}
                  className="btn btn-sm btn-ghost"
                >
                  &minus;
                </button>
                <span className="w-12 text-center font-mono tabular-nums">{Math.round(transform.scale * 100)}%</span>
                <button type="button" title={labels.zoomInButton} onClick={() => zoomBy(1.25)} className="btn btn-sm btn-ghost">
                  +
                </button>
                <button type="button" title={labels.fitButton} onClick={resetFit} className="btn btn-sm btn-outline ml-1">
                  {labels.fitButton}
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="empty-state">
            <p>{labels.noDesignTitle}</p>
            {canMutate && (
              <LocaleLink href={addDesignHref} className="btn btn-outline btn-sm mt-3">
                {labels.addDesignLink}
              </LocaleLink>
            )}
          </div>
        )}

        {notice && <p className="mt-2 text-sm text-warning-text">{notice}</p>}

        {canMutate && (
          <button
            type="button"
            disabled={pending != null}
            onClick={() => {
              setPicker(null);
              setPending({ suggestedName: '', suggestedType: 'Other' });
            }}
            className="btn btn-outline mt-4"
          >
            {labels.addWithoutAnchorButton}
          </button>
        )}
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        onMouseDown={(e) => {
          e.preventDefault();
          setResizingPane(true);
        }}
        className="hidden w-1.5 shrink-0 cursor-col-resize rounded bg-line transition-colors duration-150 hover:bg-line-strong lg:block"
      />

      <div
        style={{ '--right-pane-width': `${rightWidth}px` } as React.CSSProperties}
        className="w-full shrink-0 space-y-6 lg:w-[var(--right-pane-width)]"
      >
        <div className="card">
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
            <p className="text-sm font-medium">{labels.itemListTitle}</p>
            {screenStats.totalItems > 0 && (
              <p className="text-xs text-ink-muted">
                {formatMessage(labels.completenessSummary, {
                  complete: screenStats.completeItems,
                  total: screenStats.totalItems,
                  percent: screenStats.percentComplete,
                })}
              </p>
            )}
          </div>
          {/* Status applies to any item in any group, so this bar sits above all of them rather
              than inside one group header the way the anchor and scope controls do (those act on
              a single group's kind of row). Appears only once something is selected -- the panel
              is narrow and a control at rest just pushes the list down. */}
          {canMutate && selectedForScope.size > 0 && (
            <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
              <label htmlFor="bulk-status" className="text-xs text-ink-muted">
                {labels.statusLabel}
              </label>
              <select
                id="bulk-status"
                value={bulkStatus}
                onChange={(e) => setBulkStatus(e.target.value as NodeStatus)}
                className="input input-sm w-auto"
              >
                <option value="draft">{labels.statusDraft}</option>
                <option value="review">{labels.statusReview}</option>
                <option value="approved">{labels.statusApproved}</option>
              </select>
              <button
                type="button"
                disabled={scopeBusy || statusChangeIds.length === 0}
                onClick={applyBulkStatus}
                className="btn btn-sm btn-outline"
              >
                {formatMessage(labels.bulkSetStatusApply, { count: statusChangeIds.length })}
              </button>
            </div>
          )}
          {sortedItems.length === 0 ? (
            <p className="p-4 text-sm text-ink-muted">{labels.emptyItemsHint}</p>
          ) : (
            <div className="max-h-[32rem] divide-y divide-line overflow-y-auto text-sm">
              <div>
                <p className="sticky top-0 bg-surface px-2 py-1 text-xs font-medium text-ink-muted">
                  {labels.groupReadyLabel} <span className="tabular-nums">({readyItems.length})</span>
                </p>
                {canMutate && design && agentAckIds.length > 0 && (
                  <div className="flex items-center gap-1 px-2 py-1">
                    <button
                      type="button"
                      disabled={scopeBusy}
                      onClick={() => void acknowledgeAgent(agentAckIds)}
                      className="btn btn-sm btn-primary"
                    >
                      {formatMessage(labels.bulkAcknowledgeButton, { count: agentAckIds.length })}
                    </button>
                  </div>
                )}
                {readyItems.length > 0 && (
                  <ul className="divide-y divide-line">
                    {readyItems.map((it) => renderItemRow(it, undefined, { selectable: true }))}
                  </ul>
                )}
              </div>
              <div>
                <div className="sticky top-0 bg-surface px-2 py-1">
                  <p className="flex items-center gap-2 text-xs font-medium text-ink-muted">
                    {labels.groupNeedsReviewLabel} <span className="tabular-nums">({needsReviewItems.length})</span>
                    {canMutate && needsReviewItems.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedForScope((prev) => new Set([...prev, ...needsReviewItems.map((it) => it.id)]))}
                        className="link ml-auto text-xs font-normal"
                      >
                        {labels.selectAllLabel}
                      </button>
                    )}
                  </p>
                  {/* Bulk counterpart to the per-row Confirm below. A screenful of agent-suggested
                      anchors is the case this exists for -- confirming them one row at a time is
                      the same decision made N times. No confirm dialog, unlike the scope change:
                      that one drops bboxes, this one is reversible by re-anchoring. */}
                  {canMutate && design && anchorConfirmIds.length > 0 && (
                    <div className="mt-1 flex items-center gap-1">
                      <button
                        type="button"
                        disabled={scopeBusy}
                        onClick={applyBulkConfirmAnchors}
                        className="btn btn-sm btn-primary"
                      >
                        {formatMessage(labels.bulkConfirmAnchorsButton, { count: anchorConfirmIds.length })}
                      </button>
                      <button type="button" onClick={() => setSelectedForScope(new Set())} className="link text-xs">
                        {labels.clearSelectionLabel}
                      </button>
                    </div>
                  )}
                </div>
                {needsReviewItems.length > 0 && (
                  <ul className="divide-y divide-line">
                    {needsReviewItems.map((it) =>
                      renderItemRow(
                        it,
                        // Every action here works on the canvas; with no design there is none.
                        canMutate && design ? (
                          <span className="flex shrink-0 gap-1">
                            {it.anchorStatus === 'suggested' && (
                              <button type="button" onClick={() => handleConfirmAnchor(it.id)} className="btn btn-sm btn-primary">
                                {labels.confirmAnchorButton}
                              </button>
                            )}
                            <button type="button" onClick={() => startAnchoring(it.id)} className="btn btn-sm btn-outline">
                              {labels.reAnchorButton}
                            </button>
                            {it.anchorStatus === 'stale' && (
                              <button type="button" onClick={() => handleUnanchor(it.id)} className="btn btn-sm btn-danger">
                                {labels.unanchorButton}
                              </button>
                            )}
                          </span>
                        ) : undefined,
                        { selectable: true },
                      ),
                    )}
                  </ul>
                )}
              </div>
              <div>
                <div className="sticky top-0 bg-surface px-2 py-1">
                  <p className="flex items-center gap-2 text-xs font-medium text-ink-muted">
                    {labels.groupUnanchoredLabel} <span className="tabular-nums">({unanchoredItems.length})</span>
                    {canMutate && unanchoredItems.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedForScope((prev) => new Set([...prev, ...unanchoredItems.map((it) => it.id)]))}
                        className="link ml-auto text-xs font-normal"
                      >
                        {labels.selectAllLabel}
                      </button>
                    )}
                  </p>
                  {/* Action row only once something is selected. The panel is ~200px wide, so
                      three buttons at rest wrapped to three lines and pushed the list down. */}
                  {canMutate && idsForScopeChange('screen').length > 0 && (
                    <div className="mt-1 flex items-center gap-1">
                      <button type="button" onClick={() => setPendingScopeChange('screen')} className="btn btn-sm btn-outline">
                        {formatMessage(labels.convertToLogicButton, { count: idsForScopeChange('screen').length })}
                      </button>
                      <button type="button" onClick={() => setSelectedForScope(new Set())} className="link text-xs">
                        {labels.clearSelectionLabel}
                      </button>
                    </div>
                  )}
                </div>
                {unanchoredItems.length > 0 && (
                  <ul className="divide-y divide-line">
                    {unanchoredItems.map((it) =>
                      renderItemRow(
                        it,
                        canMutate && design ? (
                          <button type="button" onClick={() => startAnchoring(it.id)} className="btn btn-sm btn-outline shrink-0">
                            {labels.anchorButton}
                          </button>
                        ) : undefined,
                        { selectable: true },
                      ),
                    )}
                  </ul>
                )}
              </div>

              {/* Business logic: specs that belong to the screen and anchor to nothing on the
                  design. Its own group, not a subset of "unanchored" -- these are finished
                  work, and grouping them with outstanding anchor work is what made the whole
                  bucket unreadable. */}
              <div>
                <div className="sticky top-0 bg-surface px-2 py-1">
                  <p className="flex items-center gap-2 text-xs font-medium text-ink-muted">
                    {labels.groupLogicScopeLabel} <span className="tabular-nums">({logicItems.length})</span>
                    {canMutate && logicItems.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedForScope((prev) => new Set([...prev, ...logicItems.map((it) => it.id)]))}
                        className="link ml-auto text-xs font-normal"
                      >
                        {labels.selectAllLabel}
                      </button>
                    )}
                  </p>
                  {canMutate && idsForScopeChange('node').length > 0 && (
                    <div className="mt-1 flex items-center gap-1">
                      <button type="button" onClick={() => setPendingScopeChange('node')} className="btn btn-sm btn-ghost">
                        {formatMessage(labels.convertToDesignButton, { count: idsForScopeChange('node').length })}
                      </button>
                    </div>
                  )}
                </div>
                {logicItems.length === 0 ? (
                  <p className="px-2 py-1 text-xs text-ink-faint">{labels.logicScopeEmptyHint}</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {logicItems.map((it) => renderItemRow(it, undefined, { selectable: true }))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {pendingScopeChange && (
        <div className="animate-fade-in fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" role="dialog" aria-modal="true">
          <div className="animate-dialog-in w-full max-w-md rounded-md bg-surface p-4 shadow-pop">
            <h2 className="mb-2 text-sm font-semibold">{labels.convertConfirmTitle}</h2>
            <p className="mb-2 text-sm text-ink-muted">
              {formatMessage(
                pendingScopeChange === 'screen' ? labels.convertToLogicConfirmBody : labels.convertToDesignConfirmBody,
                { count: idsForScopeChange(pendingScopeChange).length },
              )}
            </p>
            {/* A confirmed anchor took a human click-through on the design to produce, and
                converting discards it. Naming those rows is the difference between an informed
                bulk action and a stray shift-click destroying curation work. */}
            {pendingScopeChange === 'screen' &&
              (() => {
                const anchored = idsForScopeChange('screen')
                  .map((id) => itemsById.get(id))
                  .filter((it): it is NodeDTO => it?.anchorStatus === 'confirmed');
                return anchored.length > 0 ? (
                  <p className="mb-2 text-sm text-danger">
                    {formatMessage(labels.convertConfirmAnchoredWarning, {
                      items: anchored.map((it) => it.externalKey || `#${it.badgeNumber}`).join(', '),
                    })}
                  </p>
                ) : null;
              })()}
            <ul className="mb-3 max-h-40 overflow-y-auto text-xs text-ink-faint">
              {idsForScopeChange(pendingScopeChange).map((id) => {
                const it = itemsById.get(id)!;
                return (
                  <li key={id} className="truncate">
                    {itemCodeLabel({ specScope: it.specScope, badge: it.badgeNumber, ruleNumber: it.ruleNumber, externalKey: it.externalKey })}{' '}
                    {it.itemName[locale] || it.figmaName || it.id}
                  </li>
                );
              })}
            </ul>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPendingScopeChange(null)} className="btn btn-sm btn-ghost">
                {labels.cancelButton}
              </button>
              <button
                type="button"
                disabled={scopeBusy}
                onClick={() => applyScopeChange(pendingScopeChange)}
                className="btn btn-sm btn-primary"
              >
                {labels.convertConfirmButton}
              </button>
            </div>
          </div>
        </div>
      )}

      <SpecFormModal
        acForNode={acForNode}
        labels={labels}
        locale={locale}
        specLanguages={specLanguages}
        primaryLanguage={primaryLanguage}
        locPreviewLabels={locPreviewLabels}
        canMutate={canMutate}
        pending={pending}
        selectedItem={openItem}
        itemDeleted={itemDeleted}
        formSource={formSource}
        onShowLatest={handleShowLatest}
        selectedItemLinkPath={selectedItemLinkPath}
        sections={sections}
        specs={specs}
        creating={creating}
        createError={createError}
        onCreateSubmit={handleCreateSubmit}
        onCancelCreate={() => {
          setPending(null);
          setCreateError(null);
        }}
        savingDetail={savingDetail}
        detailError={detailError}
        formItemType={formItemType}
        onFormItemTypeChange={setFormItemType}
        onSaveDetail={handleSaveDetail}
        plainRuleCodes={plainCodes && selectedItem && plainCodes.nodeId === selectedItem.id ? plainCodes.hits : []}
        onLinkPlainRuleCodes={handleLinkPlainRuleCodes}
        onCloseEdit={() => {
          setPlainCodes(null);
          setSelectedItemId(null);
        }}
        newSectionOpen={newSectionOpen}
        onToggleNewSection={() => setNewSectionOpen((v) => !v)}
        creatingSection={creatingSection}
        sectionError={sectionError}
        onCreateSection={handleCreateSection}
        currentUserId={currentUserId}
        canResolveAnyComment={canResolveAnyComment}
        commentsByNodeId={comments}
        onCommentChanged={handleCommentChanged}
        commentLabels={commentLabels}
        onRevisionRestored={handleRevisionRestored}
        historyLabels={historyLabels}
        projectId={projectId}
        screenId={screenId}
        sharedSpecLabels={sharedSpecLabels}
        onSharedSpecLinkChanged={handleSharedSpecLinkChanged}
        onSharedSpecUpdated={handleSharedSpecUpdated}
        onSharedSpecUnlinkedAll={handleSharedSpecUnlinkedAll}
      />
    </div>
  );
}
