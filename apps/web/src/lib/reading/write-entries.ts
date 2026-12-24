// What both reading writes (write_reading_screen, write_reading_project) check about their entries
// (design 2026-12-22-spec-rewrite §5.6): each element gives `sources` or `added`, no key twice in
// a call, and every source and dropped piece resolved once before the first write.
import 'server-only';
import type { PrismaTx } from '@/lib/prisma';
import { BusinessError } from '@/lib/spec-write/errors';
import type { OwnedSource } from './owned-links';
import { resolveSources, type ResolvedPiece } from './resolve-sources';

/** An element's source part, as the write inputs give it. */
export type EntrySource = { sources?: string[]; added?: string };

/** The first entry (`[label, entry]`) that gives both `sources` and `added`, or neither; null when every one gives exactly one. */
export function entryShapeError(entries: [string, EntrySource][]): string | null {
  for (const [label, e] of entries) {
    if (e.sources && e.added !== undefined) return `${label}: give either sources or added, not both`;
    if (!e.sources && e.added === undefined) return `${label}: give sources (the piece keys it was written from) or added (why it is not in the source)`;
  }
  return null;
}

/** The first key used twice in the list (named by its second entry and the first), or null. */
export function firstDuplicateKey(list: { key: string; label: string }[]): string | null {
  const first = new Map<string, string>();
  for (const { key, label } of list) {
    const was = first.get(key);
    if (was) return `${label}: key "${key}" is already used by ${was} in this call`;
    first.set(key, label);
  }
  return null;
}

/**
 * Resolves every piece the call names, once, in `scope` (a screen id: its own pieces, then the
 * project's; `''`: the project's only). An error names the first entry that names the key
 * (`named` in input order, then `dropped[i]`). A dropped piece must be of `scope` itself and no
 * entry's source. `srcOf` turns an entry into the links it is written with; `sourceIds`: the pieces
 * the entries name as sources.
 */
export async function resolveNamedSources(
  tx: PrismaTx,
  args: { projectId: string; scope: string; named: { label: string; keys: string[] }[]; dropped: { piece: string }[] },
): Promise<{ pieces: Map<string, ResolvedPiece>; srcOf: (e: EntrySource) => OwnedSource; sourceIds: string[] }> {
  const { projectId, scope, named, dropped } = args;
  const all = [...named, ...dropped.map((d, i) => ({ label: `dropped[${i}]`, keys: [d.piece] }))];
  const labelOf = new Map<string, string>();
  for (const n of all) for (const k of n.keys) if (!labelOf.has(k)) labelOf.set(k, n.label);
  const pieces = await resolveSources(tx, projectId, scope, [...labelOf.keys()], (k) => labelOf.get(k)!);
  const sourceLabel = new Map<string, string>();
  for (const n of named) for (const k of n.keys) if (!sourceLabel.has(k)) sourceLabel.set(k, n.label);
  for (const [i, d] of dropped.entries()) {
    if (pieces.get(d.piece)!.scope !== scope) throw new BusinessError(`dropped[${i}]: "${d.piece}" is a project piece; drop it with write_reading_project`);
    const by = sourceLabel.get(d.piece);
    if (by) throw new BusinessError(`dropped[${i}]: "${d.piece}" is also a source of ${by}: a piece is either written or dropped`);
  }
  const srcOf = (e: EntrySource): OwnedSource => (e.sources ? { pieces: [...new Set(e.sources)].map((k) => pieces.get(k)!) } : { added: e.added! });
  return { pieces, srcOf, sourceIds: [...sourceLabel.keys()].map((k) => pieces.get(k)!.id) };
}
