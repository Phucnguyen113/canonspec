// The reading layer's fixed vocabulary (design 2026-12-22-spec-rewrite).

/** Reserved keys of a screen's parts, in display order. A part is a `specScope: 'screen'` node. */
export const READING_PARTS = ['ROLES', 'DEFAULTS', 'COMMON', 'ERRORS', 'RELATED', 'GLOSSARY', 'HISTORY'] as const;
export type ReadingPart = (typeof READING_PARTS)[number];
/** The part that holds what every AC of the screen assumes. */
export const AC_CONTEXT = 'AC_CONTEXT';

/** One side of a spec issue: a quote, from a source piece (as it was then) or from a URL. */
export type ReadingIssueSide = { label: string; quote: string } & (
  | { piece: string; commit: string | null; path: string; lineStart: number; lineEnd: number; hash: string }
  | { url: string }
);

/** A problem in the source found while rewriting (stored in `Question.issue`). */
export interface ReadingIssue {
  title: string;
  box?: { designKey: string; x: number; y: number; w: number; h: number };
  context: string;
  sides: ReadingIssueSide[];
  impact: string;
}
