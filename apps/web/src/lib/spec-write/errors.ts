// Error classification for every spec-write core (2026-08-27-mcp-write-tools, phase 2, red-team
// finding #10/#19). Cores collapse every failure into `ActionResult<T>`'s plain
// `{success:false, error: string}` shape -- never an Error instance -- so this module is the
// one place that decides which thrown errors become a curated, caller-facing string and which
// become the generic `'unexpected'` marker. The distinction matters most for MCP: piping a raw
// Prisma error's `.message` to a client leaks schema/host/path internals (see tools.ts's own
// posture, mirrored here); UI callers get the exact same classification, which is an
// intentional, plan-locked change from today's actions (which do leak `err.message`) -- not
// leaking internals to the browser either is a deliberate improvement, not a regression.
import { Prisma } from '@/generated/prisma/client';
import { ForbiddenError } from '@/lib/auth-guard';
import { ScreenLockedError } from '@/lib/screen-editable';
import { StaleFingerprintError, StaleSharedSpecVersionError } from '@/lib/mcp/write-guards';

import { SPEC_CONFLICT } from './spec-errors';

// Re-exported so server code keeps one import site; the token itself lives in a Prisma-free module
// the client board can import.
export { SPEC_CONFLICT };

export class SpecConflictError extends Error {
  constructor() {
    super(SPEC_CONFLICT);
    this.name = 'SpecConflictError';
  }
}

/** Curated, caller-safe validation/business failure -- its `.message` is always safe to
 * return verbatim from a core (same posture as ScreenLockedError/StaleFingerprintError). */
export class BusinessError extends Error {}

/** The fingerprint hashes only `include=true` nodes (build-input.ts) -- writing through a
 * stale nodeId pointing at an excluded node would be invisible to the staleness gate. Every
 * node-targeted core throws this when its caller opts into the `requireIncluded` guard
 * (MCP always does; UI never does -- curation needs to write excluded nodes). */
export class ExcludedNodeError extends Error {
  constructor() {
    super('that item is excluded from the spec and cannot be written through the agent API');
    this.name = 'ExcludedNodeError';
  }
}

/** Thrown by shared-spec-core.ts's updateSharedSpecCore when any consumer's screen is
 * approved -- names every approved screen (not just the first found) so the caller doesn't
 * have to retry once per screen to discover the full list. `.message` is caller-safe, same
 * posture as ScreenLockedError. `suggestChangeRequest`: only where the write then joins the
 * consumers' change request (a shared spec content edit); bulk-link never does, so no hint there. */
export class SharedSpecLockedError extends Error {
  constructor(approvedScreenNames: string[], opts: { suggestChangeRequest?: boolean } = {}) {
    super(
      `Cannot edit -- the following approved screen(s) use this shared spec and must be reopened first: ${approvedScreenNames.join(', ')}${
        opts.suggestChangeRequest ? ' -- or put them in one change request.' : ''
      }`,
    );
    this.name = 'SharedSpecLockedError';
  }
}

/** Thrown by saveSpecDetailCore.ts (2026-08-29-shared-spec-reuse, phase 3) when a patch tries
 * to overwrite `logic` on a node linked to a SharedSpec, without opting into `unlinkSharedSpec`.
 * Excel re-import does NOT go through this -- it silently skips `logic` instead (a bulk,
 * usually-unrelated re-import is not the place to force a link/unlink decision); this error is
 * specifically for the editor's single-item, human-intentional save. */
export class SharedSpecEditBlockedError extends Error {
  constructor() {
    super(
      'This item\'s logic is shared -- edit it via the shared spec, or unlink this item first if it needs its own text.',
    );
    this.name = 'SharedSpecEditBlockedError';
  }
}

/**
 * Node-targeted cores already fetch the node's current row inside their locked transaction
 * (for their own merge/read purposes) -- this checks that same row rather than re-querying.
 * `requireIncluded` is the MCP-only opt-in (UI callers pass `undefined`/`false`; curation
 * legitimately writes excluded nodes).
 */
export function assertNodeIncluded(node: { include: boolean }, requireIncluded: boolean | undefined): void {
  if (requireIncluded && !node.include) throw new ExcludedNodeError();
}

/**
 * A screen-scoped item is a business rule with nothing on the design to point at, so every
 * anchoring path must refuse it -- rejecting, never silently skipping, or an author clicks the
 * design and watches nothing happen with no reason given.
 *
 * Lives here rather than inside a core because `confirmAnchor` is the one anchoring path with
 * no core at all (it stays in lib/actions/spec-items.ts by an explicit earlier decision: MCP
 * never calls it, so there was nothing to extract it FOR). A guard written only in the cores
 * would leave the board's one-click confirm able to set anchorStatus 'confirmed' on a
 * screen-scoped item, which then satisfies build-bundle's node filter and ships as both an
 * image hotspot and a logic-panel row in the same export.
 */
/**
 * A business-logic item has no anchor to confirm, so `Node.status` off 'draft' is what puts it
 * in a customer's exported artifact (build-bundle.ts). That makes status a publish gate -- and
 * a gate the gated party can open is not a gate.
 *
 * Anchor confirmation is a separate, narrower thing: over MCP an agent can reach
 * `anchorStatus: 'confirmed'` only through confirm_anchors, which is limited to draft screens,
 * needs the project's allowAgentAnchorConfirm switch, records a reviewer note, and marks the
 * item 'agent' so curate shows it and export warns about it. `status` has no such protection --
 * update_spec_item writes it, legitimately, as ordinary authoring for design items. So the
 * restriction is expressed here instead: a machine may write a business-logic item's content
 * freely, and may retract one to 'draft', but only a human may publish it.
 */
export function assertMayPublishScope(
  node: { specScope: string },
  nextStatus: string | undefined,
  machineWrite: boolean | undefined,
): void {
  if (!machineWrite || node.specScope !== 'screen') return;
  if (nextStatus === undefined || nextStatus === 'draft') return;
  throw new BusinessError(
    'A business-logic item can only be published by a person: leave `status` at "draft" and ask ' +
      'a human to move it on once they have read it.',
  );
}

/**
 * Re-anchoring writes `figmaNodeId: figmaNodeId ?? null` -- omitting it DROPS an existing link
 * to the Figma candidate pool, along with figmaName/textContent/figmaComponentId. For the UI
 * that is correct and intended: a person dragging a fresh box over a Figma-anchored item is
 * deliberately converting it to a hand-drawn anchor, and they can see what they did.
 *
 * A machine has no such moment. It re-anchors to nudge a bbox, the link disappears silently,
 * and from then on resync never refreshes that item's position (reconcile.ts branches on
 * `figmaNodeId === null`) and drift check files it under manualNeedsReview -- a loss that
 * surfaces weeks later as "why didn't this item move when the designer moved it?".
 *
 * So this is the MCP-only opt-in (UI callers pass `undefined`/`false`, exactly like
 * `requireIncluded`): dropping a link stays possible, it just has to be said out loud, either
 * by passing a `figmaNodeId` or by calling unanchor first.
 */
export function assertFigmaLinkNotDroppedSilently(
  node: { figmaNodeId: string | null },
  requestedFigmaNodeId: string | undefined,
  requireExplicitFigmaLink: boolean | undefined,
): void {
  if (!requireExplicitFigmaLink || !node.figmaNodeId || requestedFigmaNodeId) return;
  throw new BusinessError(
    `This item is anchored to Figma node "${node.figmaNodeId}"; re-anchoring without \`figmaNodeId\` would ` +
      'drop that link, and a hand-drawn anchor is never refreshed by a Figma resync. Pass `figmaNodeId` ' +
      '(the same one to keep the link, or another from list_design_candidates to move it), or call ' +
      'unanchor_spec_item first if dropping the link is what you intend.',
  );
}

export function assertNodeAnchorable(node: { specScope: string }): void {
  if (node.specScope === 'screen') {
    throw new BusinessError(
      'This is a business-logic item, which has no place on the design to anchor to. ' +
        'Change its scope back to a design item first.',
    );
  }
}

const PRISMA_TX_TIMEOUT_CODE = 'P2028';

/** Prisma's interactive-transaction timeout: a problem with the whole transaction, not with
 * whatever statement happened to be running when it hit. */
export function isTxTimeout(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === PRISMA_TX_TIMEOUT_CODE;
}

// Prisma's "record required but not found" (findUniqueOrThrow / update / delete on a missing
// row). Reported as a business error: an agent receiving 'internal error' for a stale id would
// rationally retry -- exactly wrong for a delete.
export const NOT_FOUND_ERROR = 'not found -- that id does not exist (it may have been deleted); re-read before retrying';
const PRISMA_NOT_FOUND_CODE = 'P2025';

/**
 * Turns anything a core's `$transaction` callback (or the code around it) threw into the
 * curated string an `ActionResult<T>`'s `error` field should carry. `logContext` is a short
 * `module:function` tag for the server-side console.error on the unexpected path -- the one
 * place the real error detail is allowed to go.
 */
export function classifySpecWriteError(err: unknown, logContext: string): string {
  if (err instanceof ScreenLockedError) return err.message;
  if (err instanceof StaleFingerprintError) return err.message; // the 'stale_fingerprint' token
  if (err instanceof StaleSharedSpecVersionError) return err.message; // the 'stale_shared_spec_version' token
  if (err instanceof SpecConflictError) return err.message; // the 'SPEC_CONFLICT' token
  if (err instanceof ExcludedNodeError) return err.message;
  if (err instanceof SharedSpecLockedError) return err.message;
  if (err instanceof SharedSpecEditBlockedError) return err.message;
  if (err instanceof BusinessError) return err.message;
  // Per-project access refusal thrown by `authorize` inside a try whose catch lands here (the
  // not-found refusal, ProjectNotFoundError, is a BusinessError and is already covered above).
  if (err instanceof ForbiddenError) return err.message;
  if (isTxTimeout(err)) {
    return 'write conflict -- retry';
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === PRISMA_NOT_FOUND_CODE) {
    return NOT_FOUND_ERROR;
  }
  console.error(`[spec-write:${logContext}] unexpected error`, err);
  return 'unexpected';
}
