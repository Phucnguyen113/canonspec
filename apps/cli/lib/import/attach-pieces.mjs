// Names, on every element of a bundle, the source pieces it came from (design
// docs/design/2026-12-22-spec-rewrite-design.md §5.2, "element -> pieces"). Only keys of pieces that exist are named;
// count.mjs `comparePieces` reports an element left without one. A `text:` piece belongs to no element,
// except to a MESSAGES / STATES rule whose section has no table.

/** @typedef {import('./pieces.mjs').Piece} Piece */

/**
 * Adds `formatVersion`-2 fields to a screen bundle: `pieces` and each element's `pieces`. Mutates and returns it.
 * `textOf` is the extractor's: the text piece of a table rule's heading, named when there is no row.
 */
export function attachScreenPieces(bundle, pieces, textOf = {}) {
  const have = new Set(pieces.map((p) => p.key));
  const only = (...keys) => keys.filter((k) => have.has(k));
  const every = (test) => pieces.map((p) => p.key).filter(test);
  const starting = (prefix) => every((k) => k.startsWith(prefix));

  bundle.pieces = pieces;
  bundle.screen.pieces = every((k) => k === 'meta' || k === 'meta:version' || k.startsWith('intro:'));
  for (const s of bundle.sections) s.pieces = only(`area:${s.code}`);
  // A repeated data / display row is `data:<ID>-2`; IDs hold no `-`, so the suffix is unambiguous.
  for (const i of bundle.items) {
    const rows = (kind) => every((k) => k === `${kind}:${i.key}` || k.startsWith(`${kind}:${i.key}-`));
    i.pieces = [...only(`item:${i.key}`), ...rows('data'), ...rows('display')];
  }
  const tableRule = (prefix, key) => {
    const rows = starting(prefix);
    return rows.length ? rows : only(...(textOf[key] ?? []));
  };
  for (const r of bundle.rules) {
    r.pieces = r.key === 'MESSAGES' ? tableRule('msg:', r.key) : r.key === 'STATES' ? tableRule('state:', r.key) : only(r.key);
  }
  for (const a of bundle.acs) a.pieces = only(a.key);
  for (const q of bundle.questions) {
    const id = q.key.replace(/^.*\//, '');
    q.pieces = only(id, `${id}#state`);
  }
  return bundle;
}

/**
 * The same for a project bundle. `overviewKey` is the shared key of the overview file; `roleLines[i]` the line (in
 * that file) of the roles-table row actor `i` was read from. Each actor names only its row's `#role:` piece.
 */
export function attachProjectPieces(bundle, pieces, { overviewKey, roleLines = [] } = {}) {
  const fileKeys = (sharedKey) => pieces.map((p) => p.key).filter((k) => k.startsWith(`${sharedKey}#`));
  bundle.pieces = pieces;
  for (const s of bundle.sharedSpecs) s.pieces = fileKeys(s.key);
  if (!bundle.overview) return bundle;
  bundle.overview.pieces = fileKeys(overviewKey);
  bundle.overview.actors.forEach((actor, i) => {
    const row = pieces.find((p) => p.key.startsWith(`${overviewKey}#role:`) && p.lineStart === roleLines[i]);
    actor.pieces = row ? [row.key] : [];
  });
  return bundle;
}
