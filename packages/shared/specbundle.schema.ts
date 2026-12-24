import type { LocMap } from './loc-access';
import type { SpecBundleReading } from './reading-bundle';
import type { RefKey, SpecRefKind } from './spec-ref';

// SpecBundle: the frozen data contract between Figma import, spec authoring, the
// SpecViewer engine, and the exported HTML artifact. Every later phase reads/writes
// this shape -- changing it after this point is a cross-phase migration, not a tweak.

// The languages the APP ITSELF is translated into -- menus, buttons, page chrome. Not the
// languages spec content is written in: those are per-project (Project.languages, and
// SpecLanguageCode in spec-languages.ts), and a project can write Korean spec content with no
// Korean app UI. The two were one type until per-project languages arrived, and every `as UiLocale`
// on a route segment came from that.
export type UiLocale = 'vi' | 'en' | 'ja';

// Multilingual content. Partial on purpose: a language a project has not written yet is simply
// absent, and a language it has dropped keeps its key here, unread, which is what makes removing
// one non-destructive. Absent and empty mean the same nothing -- read it through locText.
export type Loc = LocMap;

// Curated/authored classification chosen during node curation -- distinct from the raw
// Figma node type (COMPONENT/INSTANCE/TEXT/FRAME), which only matters during extraction
// and is not part of this contract. Extend as new field kinds show up during curation.
export type ItemType =
  | 'Icon'
  | 'Text'
  | 'Dropdown'
  | 'Textbox'
  | 'Button'
  | 'Checkbox'
  | 'Radio'
  | 'Link'
  | 'Image'
  | 'Tab'
  | 'Tag'
  | 'Datepicker'
  | 'Switch'
  | 'Other';
// Companion runtime list of the same values, for UI code that needs to iterate the union
// (e.g. a <select>) without hand-duplicating it out of sync with the type above. Tab/Tag/
// Datepicker/Switch added for Phase 3 Excel import -- real spec files use these frequently
// enough (100+ occurrences each for Tab/Tag) that folding them into Other would lose signal.
export const ITEM_TYPES: ItemType[] = [
  'Icon',
  'Text',
  'Dropdown',
  'Textbox',
  'Button',
  'Checkbox',
  'Radio',
  'Link',
  'Image',
  'Tab',
  'Tag',
  'Datepicker',
  'Switch',
  'Other',
];

// Does this spec item need a visual anchor at all? 'node' = a spec about something drawn on
// the design (the default, and what every item was before this field existed). 'screen' = a
// business rule that belongs to the screen and anchors to nothing -- timezone handling, a
// cross-field constraint, a leave-page warning. Distinct from `anchorStatus`, which answers
// "how far has anchoring got?" for an item that needs one; conflating the two is what kept
// business rules out of the viewer and out of every export.
export type SpecScope = 'node' | 'screen';

// Runtime companion to the union above, for the same reason ITEM_TYPES exists: server-side
// re-validation at the trust boundary. A Server Action is a plain HTTP endpoint, so its
// TypeScript signature is not an enforcement boundary (see spec-items-core's identical
// re-validation of itemType).
export const SPEC_SCOPES: SpecScope[] = ['node', 'screen'];

// Where a Design's image came from. Only 'figma' designs have a Figma frame behind them, so every
// Figma-only path (drift check, resync, plugin sync) must gate on it. Runtime list for the same
// reason as ITEM_TYPES: re-validation at the server-action trust boundary.
export type DesignSource = 'figma' | 'html' | 'image';
export const DESIGN_SOURCES: DesignSource[] = ['figma', 'html', 'image'];

export interface BBoxPercent {
  // Fractions of the screen frame's own width/height, nominally [0,1]; NOT clamped --
  // extract.ts computes raw fractions, so out-of-frame nodes go negative or >1. Computed as
  // (nodeAbs - frameAbs) / frameDimension so the same bundle renders correctly at any
  // container size -- never store or consume absolute Figma canvas coordinates downstream.
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpecBundleLanguage {
  code: string;
  label: string;
}

export interface SpecSection {
  id: string;
  code: string;
  name: Loc;
  order: number;
}

export interface SpecNode {
  id: string;
  bbox: BBoxPercent;
  // Which design this node's bbox is anchored on. Required -- buildBundle only ever
  // includes nodes that are both included (include=true) and anchored (bbox non-null), and
  // the DB's anchor invariant (bbox != null <=> designId != null, see schema.prisma's Node
  // comment) guarantees a bundle node always has one to point at.
  designId: string;
  // Document/paint order from the source tree. Used only as a hit-test tiebreaker when
  // two nodes' bboxes both contain the same point at equal area -- not used for layout.
  zOrder: number;
  badge: number;
  // The ID written in an imported spec (`B6`, `UI-6`); shown instead of `#badge`.
  externalKey?: string;
  itemType: ItemType;
  name: Loc;
  sectionId?: string;
  // Present only for nodes imported from Figma; absent for hand-authored nodes.
  figmaNodeId?: string;
  // Raw Figma layer name, kept for curation/re-sync traceability only -- NEVER use for
  // display. Layer names go stale relative to actual content (observed directly: a label
  // layer named for one field while rendering different text after the copy was edited
  // in Figma without renaming the layer). Use `name` for anything user-facing.
  figmaName?: string;
  // Nearest other node whose bbox contains ~this one's area. Multiple real nesting
  // levels (e.g. a card containing a field containing its own label/input/icon) all pass
  // the same type-based extraction filter, so the same visual area legitimately produces
  // several candidates at different granularities. This is a hint for curation to default
  // the more-nested candidate to excluded/merged, not an error condition.
  nestedInId?: string;
  // Raw rendered text for TEXT-type nodes only (Figma's `characters`, not `name` -- see
  // figmaName's note on why layer names can't be trusted for content). Reference/search aid
  // for curation, not a display value: an authored `name`/spec still comes from `name`/`specs`.
  textContent?: string;
}

export interface SpecDetail {
  required: boolean;
  min?: string;
  max?: string;
  default?: string;
  formatPlaceholder?: string;
  logic: Loc;
  // Reading layer, Markdown; absent when nothing is written.
  facts?: Loc;
  gaps?: Loc;
}

export interface SpecDesign {
  id: string;
  label: string;
  imageUrl: string;
  width: number;
  height: number;
  // 0 = primary design -- what the viewer opens by default.
  order: number;
}

// A spec that belongs to the screen as a whole and anchors to nothing on the design -- a
// timezone rule, a cross-field date constraint, a leave-page warning. Deliberately NOT a
// SpecNode: SpecNode.bbox/designId are non-nullable and the viewer's hit-test, spotlight and
// badge-layout all assume a real rect, so widening them for items that have no rect would be
// a silent geometry change across every consumer. A separate array costs one optional field.
//
// Carries its own `logic` rather than pointing into SpecBundle.specs: the viewer has no shared
// spec-field renderer to reuse (explore.tsx's SpecField is module-local, and table.tsx renders
// constraints as chips instead of spec fields at all -- see constraint-chips.ts), so routing
// through `specs` would buy nothing while contradicting that map's documented "keyed by
// SpecNode.id" contract -- and it would drag along required/min/max/format, which are
// meaningless on a business rule and which explore.tsx renders unconditionally.
export interface SpecLogicItem {
  id: string;
  // Shares the screen-wide numbering with SpecNode.badge. Readers see `ruleNumber` as `BR-n`;
  // it is absent only in bundles built before rule numbers existed (viewer falls back to BL-badge).
  badge: number;
  ruleNumber?: number;
  externalKey?: string;
  name: Loc;
  logic: Loc;
}

// Tham chiếu spec, resolved for a closed file (2026-09-30-spec-references). The viewer never
// parses the graph: everything it shows about a ref -- label, whether it can be followed, where
// to -- is decided when the bundle is built, for the audience it is built for.
export interface SpecBundleRefTarget {
  kind: SpecRefKind;
  // Per content language. EMPTY for a shared spec in a customer export: CS codes and names never
  // reach a customer (CONTEXT.md), so the viewer shows its own neutral chrome label instead.
  label: Loc;
  broken: boolean;
  // The reader of THIS bundle can see the target (an exported item, a screen that has a design).
  exported: boolean;
  // Same screen as the bundle + a node: the viewer selects it in place instead of navigating.
  screenId?: string;
  // Set only where following the ref leads somewhere real for this audience.
  href?: string;
  // Kind 'shared' only: the rule's text, for the popover -- already scrubbed for a customer.
  sharedLogic?: Loc;
  // Readable name per language (node/section/screen). Chips lead with it, the code follows.
  name?: Loc;
  // `BR-6` / `#5` on this bundle's screen, `Ad_JF_003 #5` on another, a section or screen code.
  code?: string;
  // Only when the target lives on another screen than this bundle's.
  screenName?: string;
  // Kind 'node' and `exported` only: the item's logic for the hover/peek -- already scrubbed
  // for a customer. Absent for a draft or excluded item, and for an item of THIS bundle, whose
  // text the viewer reads from specs[id] / logic[i] instead (packages/viewer refs.ts peekTextFor).
  peek?: Loc;
  // A business rule (specScope 'screen'), as opposed to an item on the design.
  isRule?: boolean;
}

export interface SpecBundleBacklink {
  from: string; // RefKey of an exported source item (a shared-spec source is replaced by its consumers)
  label: Loc;
  href?: string;
  screenId?: string;
  context: Loc;
}

export interface SpecBundleRefs {
  targets: Record<string, SpecBundleRefTarget>; // keyed by RefKey
  incoming: Record<string, SpecBundleBacklink[]>; // keyed by `node:<id>` or `screen:<id>`
  // RefKeys each item's logic mentions, deduped, in order of appearance. Keyed by `node:<id>`.
  outgoing?: Record<string, RefKey[]>;
}

export interface SpecBundle {
  // Whether the viewer opens with ref/item codes shown: true for the team, false for a customer.
  showCodesDefault?: boolean;
  screen: { id: string; name: string; meta: Record<string, unknown> };
  // Every design on the screen, ordered. Replaces the old singular `design` field --
  // multi-design pivot (2026-08-07) lets one screen carry a sub-screen, popup/modal,
  // tooltip, or error/toast case as additional designs alongside the primary one.
  designs: SpecDesign[];
  sections: SpecSection[];
  nodes: SpecNode[];
  // Keyed by SpecNode.id. A node with no entry has not been specced yet -- render an
  // "unspecified" state for it; a missing key is expected, not an error.
  specs: Record<string, SpecDetail>;
  // Business-logic specs for this screen, if any. OPTIONAL and additive: a bundle without it
  // is still valid, so every HTML artifact exported before this field existed is unaffected
  // (each one inlines its own viewer build). Absent -- not an empty array -- when the screen
  // has none, so the viewer renders no panel rather than an empty box.
  //
  // Only items a human has moved off `draft` appear here. That gate matters: an anchored item
  // needs anchorStatus 'confirmed' to reach `nodes`, which no import or agent path can
  // produce, but a business-logic item has no anchor to confirm -- without a gate of its own,
  // `include` (which defaults to true at create) would be the only thing between machine-
  // authored text and a customer's file.
  logic?: SpecLogicItem[];
  // Optional and additive, like `logic`: a bundle without it (every export made before this
  // field) renders refs as their bracket label, as plain text.
  refs?: SpecBundleRefs;
  // The content language the viewer opens on -- one of `languages` below, not one of the app's
  // own locales. Which of them the export chose is a property of that export, so it travels in
  // the file rather than being re-derived by whatever opens it.
  lang: string;
  // The language the viewer's own chrome renders in -- its buttons, its tab titles, its "no
  // logic yet" placeholders. Fixed at export time and unrelated to `lang`: a Korean spec read by
  // a Japanese-speaking reviewer is a real combination, and the two were one field only because
  // content and app UI used to share a set.
  chrome: UiLocale;
  // Every language this bundle carries content for, in the project's configured order, each with
  // the name to show it under. The label rides along rather than being looked up at render time
  // because an exported artifact is a closed file: nothing inside it can consult a constant that
  // lives in a repository, and an artifact already sent to a customer must not change its wording
  // when that constant later does.
  languages: SpecBundleLanguage[];
  mode: 'explore' | 'table';
  // Optional and additive: absent, Table shows the design items only, without ACs or questions.
  reading?: SpecBundleReading;
}
