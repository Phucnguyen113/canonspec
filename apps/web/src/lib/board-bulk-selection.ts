import type { NodeStatus } from '@/lib/node-dto';

// Which rows in a bulk selection a given press would actually change.
//
// The board's checkbox selection is shared across every group in the list, so a press always
// arrives carrying rows the action has nothing to do with. Narrowing here does two jobs: it keeps
// the button's count honest (it promises exactly the work that will happen), and it keeps the
// server from writing rows that are already correct -- a no-op update that still stamps a
// SpecRevision on each one, which is how a history panel fills with entries recording no change.
//
// Pure and dependency-free so the counting can be tested directly; the board holds the state and
// renders the result. The scope-conversion counterpart (idsForScopeChange) still lives inline in
// authoring-board.tsx -- it predates this module and has no second caller to extract it for.

/** The fields these selectors read. Structural, so NodeDTO satisfies it without being imported. */
export interface BulkSelectableItem {
  id: string;
  status: string;
  specScope: string;
  anchorStatus: string;
  anchorConfirmedVia?: string | null;
}

type ItemLookup = Pick<Map<string, BulkSelectableItem>, 'get'>;

function resolve(selectedIds: Iterable<string>, itemsById: ItemLookup): BulkSelectableItem[] {
  const rows: BulkSelectableItem[] = [];
  for (const id of selectedIds) {
    // A selected id with no row is a stale entry (the item was deleted while selected). Dropping
    // it here keeps the count truthful; the server would reject the whole batch over it.
    const item = itemsById.get(id);
    if (item != null) rows.push(item);
  }
  return rows;
}

/**
 * Rows a bulk anchor-confirm would promote.
 *
 * Screen-scoped rows are excluded even though the server rejects the entire batch over one: a
 * count that included them would promise work that cannot happen, and the author would press the
 * button only to be told no. The server guard stays regardless -- this is presentation, not
 * enforcement.
 */
export function idsForAnchorConfirm(selectedIds: Iterable<string>, itemsById: ItemLookup): string[] {
  return resolve(selectedIds, itemsById)
    .filter((item) => item.specScope !== 'screen' && item.anchorStatus === 'suggested')
    .map((item) => item.id);
}

/** Rows an acknowledge press would clear: selected, anchor confirmed, and confirmed by an agent. */
export function idsForAgentAck(selectedIds: Iterable<string>, itemsById: ItemLookup): string[] {
  return resolve(selectedIds, itemsById)
    .filter((item) => item.anchorStatus === 'confirmed' && item.anchorConfirmedVia === 'agent')
    .map((item) => item.id);
}

/** Rows a bulk status change would move -- those not already at the target. */
export function idsForStatusChange(
  selectedIds: Iterable<string>,
  itemsById: ItemLookup,
  status: NodeStatus,
): string[] {
  return resolve(selectedIds, itemsById)
    .filter((item) => item.status !== status)
    .map((item) => item.id);
}
