// Review-gate lock (Phase 5, 2026-08-13-audit-collaboration). Every action that mutates a
// Screen's spec content (Node/Spec/Section/Design/candidate-pool writes) must call this as
// the first statement inside its own `prisma.$transaction`, before any of that transaction's
// writes -- not as a pre-check before opening the transaction. A pre-check is
// check-then-act: `transitionScreenStatus`'s approve could commit in the window between the
// check and this action's own write, letting an approved screen's content change without
// ever being un-approved (see review.ts for the other half of this race).
//
// `SELECT ... FOR UPDATE` takes a row lock on Screen that is held for the rest of THIS
// transaction. approve/reject/reopen (review.ts) write that same Screen row via a plain
// `updateMany`, which under Postgres also takes a row lock to perform the write -- so the two
// serialize against each other automatically: whichever transaction reaches the row first
// makes the other wait until it commits or rolls back, at which point the waiter sees the
// post-commit status. No explicit lock is needed on the review.ts side for this to work.
//
// Lock-discipline invariant (2026-08-27-mcp-write-tools, phase 6): this same requirement,
// restated precisely against what the MCP fingerprint gate depends on -- every write to a
// table that feeds `contentFingerprint` (Node, Spec, Section, Design, plus Screen.name/
// description/status) must take this lock inside its own transaction, BEFORE that transaction's
// writes. The write-tool fingerprint gate (lib/spec-write/fingerprint-gate.ts) computes the
// hash under this same lock; a writer that skips it could commit a content change the gate
// never saw, silently reopening the last-write-wins race the whole gate exists to close.
// Known exception: `Project.name` writes cannot lock per-screen (there is no Screen to lock
// against yet) -- today only `createProject` writes it, and that action predates any Screen
// existing at all, so the exception is inert in practice. Verified compliant as of this date:
// spec-detail-core.ts, spec-items-core.ts, sections-core.ts all call this before their writes;
// review-core.ts and comments-core.ts are the two documented, deliberate non-lock cores (see
// their own file headers for why); screens-core.ts/projects-core.ts are plain creates with
// nothing pre-existing to lock.
import type { PrismaTx } from '@/lib/prisma';

/** Exported so a caller can recognise this refusal by identity rather than by re-typing the
 * sentence -- the UI needs to tell "approved, reopen it" apart from every other write failure
 * in order to say so in the reader's own language. */
export const SCREEN_LOCKED_MESSAGE = 'This screen is approved -- reopen it to make changes.';

/** What an MCP client sees instead of SCREEN_LOCKED_MESSAGE (2026-11-18-agent-reopen-screen).
 * "reopen it" read as an instruction once reopen_screen existed; an agent must ask the person
 * first, and without a yes the change goes in a comment. The UI keeps the sentence above. */
export const SCREEN_LOCKED_MCP_MESSAGE =
  'This screen is approved and locked. Do not reopen it on your own: ask the person first ' +
  '(reopen_screen needs their yes, the maintainer and editor roles, and a project that allows agents to reopen: list_projects `allowAgentReopen`, which a maintainer turns on in the project settings); otherwise leave a comment with add_node_comment. ' +
  'If the change touches several approved screens, flows or shared specs, propose one change request instead (`create_change_request`).';

export class ScreenLockedError extends Error {
  constructor() {
    super(SCREEN_LOCKED_MESSAGE);
    this.name = 'ScreenLockedError';
  }
}

/** Takes the Screen row lock (held until this transaction ends) and returns the status, without
 * judging it. For writers that must serialize against the review gate but stay allowed on an
 * approved screen (acceptance criteria, fixtures). */
export async function lockScreen(tx: PrismaTx, screenId: string): Promise<{ status: string }> {
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT status FROM "Screen" WHERE id = ${screenId} FOR UPDATE
  `;
  const screen = rows[0];
  // Not expected in practice -- every call site resolves screenId from a row it just read
  // (or a Node whose FK guarantees its Screen exists) -- but a raw query has no
  // findUniqueOrThrow to fall back on, so this stays explicit rather than silently
  // continuing with `screen` undefined.
  if (!screen) throw new Error(`Screen ${screenId} not found`);
  return screen;
}

export async function assertScreenEditable(tx: PrismaTx, screenId: string): Promise<void> {
  const screen = await lockScreen(tx, screenId);
  if (screen.status === 'approved') throw new ScreenLockedError();
}
