// Prisma-free error tokens of the spec-write cores, importable from client components
// (spec-write/errors.ts pulls in Prisma). Same pattern as lib/ac/ac-errors.ts.

/** Token returned (as `ActionResult.error`) when the UI saves spec content against a stale
 * `Node.contentVersion` -- someone else wrote the item since the form opened. */
export const SPEC_CONFLICT = 'SPEC_CONFLICT';
