import { isHttpUrl, type ReadingCard, type ReadingMeta, type ReadingPiece, type SpecBundle } from '@canonspec/shared';

// Which places of the source files an element links to, for the small links that every mode shows
// (source-links.tsx). The server resolved the pieces and their URLs; this only orders and labels them.

export interface SourceRef {
  url: string;
  /** `L208`, with the file's name in front when it is not the first link's file. */
  label: string;
  /** `item:B17 · path:L208`: what the link opens, in full. */
  title: string;
}

/** `L5`, or `L5–L7`. */
export function pieceLines(piece: Pick<ReadingPiece, 'lineStart' | 'lineEnd'>): string {
  return piece.lineStart === piece.lineEnd ? `L${piece.lineStart}` : `L${piece.lineStart}–L${piece.lineEnd}`;
}

/**
 * The links of an element: the item's own row first, then its other pieces in file order. A piece
 * with no http(s) link (uncommitted files, no known repository) is left out, and pieces cut from
 * the same lines (`Q1`, `Q1#state`) give one link.
 */
export function sourceRefs(meta: ReadingMeta, pieces: Record<string, ReadingPiece>): SourceRef[] {
  const byUrl = new Map<string, ReadingPiece>();
  for (const { piece: id } of meta.sources) {
    const piece = pieces[id];
    if (piece && isHttpUrl(piece.url) && !byUrl.has(piece.url)) byUrl.set(piece.url, piece);
  }
  const own = (p: ReadingPiece) => (p.key.startsWith('item:') ? 0 : 1);
  const sorted = [...byUrl].sort(([, a], [, b]) => own(a) - own(b));
  return sorted.map(([url, piece]) => {
    const lines = pieceLines(piece);
    const sameFile = piece.path === sorted[0][1].path;
    return {
      url,
      label: sameFile ? lines : `${piece.path.split('/').at(-1)} ${lines}`,
      title: `${piece.key} · ${piece.path}:${lines}`,
    };
  });
}

/** The card of an item or rule, with its source state; null when the bundle has no reading block (a customer's export) or no card for it. */
export function cardMetaById(bundle: SpecBundle, id: string): ReadingCard | null {
  return bundle.reading?.cards.find((c) => c.id === id) ?? null;
}
