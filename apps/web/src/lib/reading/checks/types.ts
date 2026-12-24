// The result of the reading checks (design 2026-12-22-spec-rewrite §5.7): deterministic findings
// about a screen's (or the project's) reading layer, and its counts. Returned by every reading write
// and by `check_reading`.

export const CHECK_IDS = [
  'own-pieces',
  'coverage',
  'one-target',
  'card-ac-or-gap',
  'split-numbering',
  'japanese-meaning',
  'bare-screen-ref',
  'duplicate-text',
  'item-box',
  'wait-question',
  'issue-quote',
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** `key`: the element (or piece) the finding is about. */
export type Finding = { check: CheckId; key: string; message: string };

export type CheckResult = {
  /** Errors refuse the write that would leave them. */
  errors: Finding[];
  warnings: Finding[];
  counts: {
    cards: number;
    parts: number;
    acs: number;
    acsTestableNow: number;
    issues: number;
    stale: number;
    /** Dropped pieces whose text changed since they were dropped (or that left the file). */
    staleDropped: number;
    notShown: number;
    notRewritten: number;
    acksWaitingReview: number;
  };
};

/** A reading text of an element: `field` (logic, facts, gaps, title, given, when, then, body, issue.title, …) in the primary language. */
export type ReadingText = { field: string; text: string };

/**
 * An element of the reading model. `owned`: a `rewritten` or (not part-1 kept) `added` link;
 * `rewritten`: the keys of the pieces its `rewritten` links name; `texts`: its reading text, only
 * read when it is owned.
 */
export type ModelElement = { key: string; owned: boolean; rewritten: string[]; texts: ReadingText[] };
export type ModelItem = ModelElement & { box: boolean; noBoxReason: string | null; gaps: string };
/** `section`: the section code (null: none); a target's likewise. `wait`: the question it waits on. */
export type ModelAc = ModelElement & {
  section: string | null;
  targets: { key: string; section: string | null }[];
  wait: { key: string; status: string } | null;
};
/** `sides`: the issue's piece sides, with the text of the piece revision at the side's hash (null when none is stored). */
export type ModelQuestion = ModelElement & { sides: { label: string; piece: string; hash: string; quote: string; text: string | null }[] };

/** What the checks read about one scope (a screen, or `''` for the project parts), in one load. */
export type ReadingModel = {
  scope: string;
  /** The scope has an owned element. */
  owned: boolean;
  notShown: string[];
  notRewritten: string[];
  /** Keys of the scope's pieces still in the file. */
  pieces: string[];
  /** The project's screens (for screen references). */
  screens: { id: string; name: string }[];
  items: ModelItem[];
  parts: ModelElement[];
  acs: ModelAc[];
  questions: ModelQuestion[];
  /** Project elements (shared specs, overview, actors, flows). */
  others: (ModelElement & { kind: string })[];
};
