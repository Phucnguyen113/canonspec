// NEW contract, not an extraction (2026-08-27-mcp-write-tools, phase 2) -- the real UI action
// (lib/actions/screens.ts) takes FormData, throws on validation, "succeeds" via a redirect()
// throw, leaves duplicate-screenCode (P2002) uncaught, and never handled a `description`
// field. None of that is adaptable into a shared core without inventing behavior the action
// never had, so the UI action stays UNTOUCHED and this is a small, deliberately parallel
// implementation for MCP's create_screen tool (phase 5) instead. No `expectedFingerprint`
// input -- a screen that doesn't exist yet has nothing to be stale against -- but the
// response always carries `newFingerprint` (of the fresh, empty screen) so an agent's very
// next content write can chain immediately without a redundant get_screen_spec round trip.
import 'server-only';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { recordScreenSnapshot } from '@/lib/agent-spec/snapshots';
import { publishScreenEvent, viaOf } from '@/lib/realtime/publish';
import { assertScreenEditable } from '@/lib/screen-editable';
import { recordScreenVersionInTx, versionContextOf, withScreenVersions } from '@/lib/screen-versions/record';
import { joinCreatedMember, lockChangeRequestForCreate } from '@/lib/change-request/create-in';
import type { ActionResult } from './action-result';
import { BusinessError, classifySpecWriteError } from './errors';

/** The one rule both write paths enforce, so a rename cannot quietly accept what a create
 * would have refused. Returns the trimmed pair, or the shared refusal. */
function readScreenIdentity(screenCode: string, name: string): { screenCode: string; name: string } {
  const trimmedCode = screenCode.trim();
  const trimmedName = name.trim();
  if (!trimmedCode || !trimmedName) {
    throw new BusinessError(SCREEN_IDENTITY_REQUIRED);
  }
  return { screenCode: trimmedCode, name: trimmedName };
}

/** Screen.@@unique([projectId, screenId]) is the only unique index either write path can hit,
 * so a P2002 from them always means the same thing. */
export const SCREEN_CODE_TAKEN = 'screenCode already exists in this project';

/** Exported alongside SCREEN_CODE_TAKEN for the same reason: a UI caller has to tell these
 * refusals apart to phrase them in the reader's language, and matching on a re-typed string
 * literal is a mapping that breaks silently. */
export const SCREEN_IDENTITY_REQUIRED = 'Screen ID and name are required';
export const SCREEN_NOT_FOUND = 'screen not found';

export interface CreateScreenInput {
  projectId: string;
  screenCode: string;
  name: string;
  designUrl?: string;
}

export interface CreateScreenCoreData {
  screenDbId: string;
  newFingerprint?: string;
}

export async function createScreenCore(
  actor: SessionUser,
  input: CreateScreenInput,
  options: { via?: 'ui' | 'agent'; versionReason?: string | null; changeRequestId?: string } = {},
): Promise<ActionResult<CreateScreenCoreData>> {
  try {
    const { screenCode, name } = readScreenIdentity(input.screenCode, input.name);

    // One transaction so the event never outlives a failed create. The server also forwards a
    // screen.changed to the project room (the screen list lives there).
    const screen = await prisma.$transaction(async (tx) => {
      // The CR is checked and locked before the create: a refused join creates nothing.
      if (options.changeRequestId) await lockChangeRequestForCreate(tx, actor, options.changeRequestId, input.projectId);
      const created = await tx.screen.create({
        data: { projectId: input.projectId, screenId: screenCode, name, designUrl: input.designUrl?.trim() || null },
      });
      if (options.changeRequestId) await joinCreatedMember(tx, actor, options.changeRequestId, { kind: 'screen', targetId: created.id }, viaOf(options));
      await publishScreenEvent(tx, { projectId: created.projectId, screenId: created.id, kind: 'screen.changed', actor: { userId: actor.id, via: viaOf(options) } });
      // A new screen has no "before" to baseline: the create itself is version 1.
      await recordScreenVersionInTx(tx, created.id, versionContextOf(actor.id, options));
      return created;
    });

    // The screen is already committed: a snapshot-recording failure must not turn a created
    // screen into `success: false`, and must not lose the fingerprint.
    const specInput = await buildAgentSpecInput(screen.id, prisma);
    const newFingerprint = specInput?.contentFingerprint;
    if (specInput) {
      try {
        await recordScreenSnapshot(prisma, specInput);
      } catch (err) {
        console.error('createScreenCore: recording the screen snapshot failed', err);
      }
    }
    return { success: true, data: { screenDbId: screen.id, newFingerprint } };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      // Screen.@@unique([projectId, screenId]) -- the real action never catches this (it just
      // throws the raw Prisma error), so this classification is new, deliberate coverage for
      // an agent's blind create rather than a preserved behavior.
      return { success: false, error: SCREEN_CODE_TAKEN };
    }
    return { success: false, error: classifySpecWriteError(err, 'createScreenCore') };
  }
}

export interface UpdateScreenInput {
  screenDbId: string;
  screenCode: string;
  name: string;
}

/**
 * Renames a screen -- its code and its display name, the two fields the create form asks for.
 * Until this existed there was no edit path at all: a typo in either was permanent.
 *
 * This is a content write, not a metadata one. Both columns are hashed into
 * `contentFingerprint` (agent-spec/build-input.ts), which puts them squarely inside
 * screen-editable.ts's lock-discipline invariant: take the row lock as the first statement in
 * the transaction, before the write. That is also what makes an approved screen refuse the
 * rename -- the same gate the rest of the spec-content writes sit behind, rather than a second
 * opinion about what "approved" means.
 *
 * No `expectedFingerprint` gate: the only caller is the UI form, where the person is looking at
 * the value they are replacing. An MCP `update_screen` tool would add one here, the way
 * sections-core does.
 */
export async function updateScreenCore(
  actor: SessionUser,
  input: UpdateScreenInput,
  options: { via?: 'ui' | 'agent'; versionReason?: string | null } = {},
): Promise<ActionResult<{ screenDbId: string }>> {
  try {
    const { screenCode, name } = readScreenIdentity(input.screenCode, input.name);

    // Existence is resolved before the transaction only to give the caller "screen not found"
    // instead of assertScreenEditable's internal sentinel, which its own header calls
    // not-expected-in-practice. It is not the guard: if the screen is deleted between here and
    // the lock, that same assertion throws and nothing is written.
    const existing = await prisma.screen.findUnique({ where: { id: input.screenDbId }, select: { id: true } });
    if (!existing) return { success: false, error: SCREEN_NOT_FOUND };

    await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, input.screenDbId);
      await withScreenVersions(tx, [input.screenDbId], versionContextOf(actor.id, options), async () => {
        const updated = await tx.screen.update({ where: { id: input.screenDbId }, data: { screenId: screenCode, name } });
        await publishScreenEvent(tx, { projectId: updated.projectId, screenId: updated.id, kind: 'screen.changed', actor: { userId: actor.id, via: viaOf(options) } });
      });
    });

    return { success: true, data: { screenDbId: input.screenDbId } };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { success: false, error: SCREEN_CODE_TAKEN };
    }
    return { success: false, error: classifySpecWriteError(err, 'updateScreenCore') };
  }
}
