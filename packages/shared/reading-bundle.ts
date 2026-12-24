// The reading block of a SpecBundle (design 2026-12-24 merge-read-into-table): what the viewer's
// Table shows, and the collapsed sections of an item in both modes. The server decides everything here -- card order, states, links, crop boxes, counts --
// and the viewer only groups, filters and renders.

import type { BBoxPercent, ItemType, Loc } from './specbundle.schema';

export type ReadingState = 'current' | 'stale' | 'removed' | 'notRewritten';

/** One source piece a reading element cites; keyed by the piece's db id in `SpecBundleReading.pieces`. */
export interface ReadingPiece {
  key: string;
  scope: string;
  path: string;
  lineStart: number;
  lineEnd: number;
  url: string | null;
  text: string;
  removed: boolean;
}

export interface ReadingSourceRef {
  piece: string;
  mode: 'verbatim' | 'rewritten' | 'dropped' | 'added';
  current: boolean;
}

/** A changed piece of a stale element: text when the link was written, and now. */
export interface ReadingChange {
  piece: string;
  removed: boolean;
  oldText: string | null;
  newText: string | null;
  oldCommit: string | null;
  newCommit: string | null;
}

export interface ReadingAck {
  pieceKey: string;
  note: string;
  via: 'agent' | 'ui';
  at: string;
  reviewed: boolean;
}

export interface ReadingMeta {
  state: ReadingState;
  sources: ReadingSourceRef[];
  added: string | null;
  changes: ReadingChange[];
  acks: ReadingAck[];
}

export interface ReadingAc extends ReadingMeta {
  id: string;
  key: string | null;
  title: string | null;
  given: string;
  when: string;
  then: string;
  wait: { key: string; status: string } | null;
  /** The other cards the AC targets, in card order. The AC itself sits once, under its first card. */
  alsoOn?: string[];
  /** Proposed, not yet confirmed by a person. */
  suggested?: true;
}

export interface ReadingIssueSideView {
  label: string;
  quote: string;
  url: string | null;
  /** "path:L10-L12" */
  where: string | null;
}

export interface ReadingIssueView {
  title: string;
  context: string;
  sides: ReadingIssueSideView[];
  impact: string;
  crop: { designId: string; bbox: BBoxPercent } | null;
}

export interface ReadingQuestion extends ReadingMeta {
  id: string;
  key: string;
  status: string;
  priority: string;
  body: Loc;
  answer: Loc;
  issue: ReadingIssueView | null;
}

export interface ReadingCard extends ReadingMeta {
  id: string;
  kind: 'item' | 'part';
  key: string | null;
  name: Loc;
  itemType: ItemType | null;
  sectionId: string | null;
  nodeId: string | null;
  noBoxReason: string | null;
  /** The item has a place on a design, but nobody confirmed it: `nodeId` is null for that reason. */
  unconfirmed?: true;
  detail: { required: boolean; min?: string; max?: string; default?: string; formatPlaceholder?: string } | null;
  description: Loc;
  facts: Loc;
  gaps: Loc;
  acs: ReadingAc[];
  questions: ReadingQuestion[];
  closedQuestions: number;
  /** Pieces of this card still shown only verbatim in an owned screen (design §5.3 "data:B4" case). */
  unrewritten: string[];
}

export interface SpecBundleReading {
  owned: boolean;
  source: { ref: string | null; commit: string | null; syncedAt: string; repoUrl: string | null } | null;
  counts: {
    acs: number;
    acsTestableNow: number;
    openQuestions: number;
    stale: number;
    notRewritten: number;
    notShown: number;
    acksWaitingReview: number;
  };
  warnings: { check: string; key: string; message: string }[];
  acContext: Loc | null;
  cards: ReadingCard[];
  screenGroup: { acs: ReadingAc[]; questions: ReadingQuestion[] };
  screenMeta: ReadingMeta;
  pieces: Record<string, ReadingPiece>;
}

export const EMPTY_META: ReadingMeta = { state: 'current', sources: [], added: null, changes: [], acks: [] };

/** Table's source filters, shared by the viewer options and the view page's `?filter=`. */
export type ReadFilter = 'stale' | 'notRewritten';
