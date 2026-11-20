// SharedSpec core (2026-08-29-shared-spec-reuse, phase 2). Five operations: create / update
// (fan-out) / link / unlink / delete. Fan-out on write, not resolve-on-read -- `Spec.logic`
// always holds the resolved text; `sharedSpecId` is only a link, so every existing reader
// (buildBundle, viewer, export, MCP, agent-spec) needs zero changes. Central invariant every
// operation here protects: `sharedSpecId != null ⟹ Spec.logic == sharedSpec.logic`.
import 'server-only';
import { prisma, withSharedSpecCoreBypass, type PrismaTx } from '@/lib/prisma';
import { claimMembers, describeTarget, openMembershipFor, resolveOpenChangeRequestId, resolveOpenChangeRequestIds } from '@/lib/change-request/members';
import { joinCreatedMember, lockChangeRequestForCreate } from '@/lib/change-request/create-in';
import { ChangeRequestConflictError } from '@/lib/change-request/errors';
import { recordChangeRequestEvents } from '@/lib/change-request/events';
import { mergeReopenChangeRequests } from '@/lib/change-request/merge';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { assertScreenEditable, ScreenLockedError } from '@/lib/screen-editable';
import { toNodeDTO, toSpecDetailDTO, type NodeDTO, type SpecDetailDTO } from '@/lib/node-dto';
import {
  changeRequestCode, locHasText, mergeLoc, resolveChangeRequestAction, specLanguageLabel,
  type ChangeRequestStatus, type Loc, type SpecRevisionSnapshot, type LocMap,
} from '@canonspec/shared';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import type { ActionResult } from './action-result';
import { StaleSharedSpecVersionError } from '@/lib/mcp/write-guards';
import { assertNodeIncluded, BusinessError, SharedSpecLockedError, classifySpecWriteError } from './errors';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { viaOf } from '@/lib/realtime/publish';
import { versionContextOf, versionSourceOf, withScreenVersions } from '@/lib/screen-versions/record';

export interface SharedSpecDTO {
  id: string;
  projectId: string;
  code: string;
  name: string;
  logic: LocMap;
  updatedAt: string; // ISO -- Phase 7's optimistic-lock `expectedSharedSpecVersion` compares against this
}

function toSharedSpecDTO(row: { id: string; projectId: string; code: string; name: string; logic: unknown; updatedAt: Date }): SharedSpecDTO {
  return { id: row.id, projectId: row.projectId, code: row.code, name: row.name, logic: row.logic as Loc, updatedAt: row.updatedAt.toISOString() };
}

// ---- code generation ----------------------------------------------------------------------------

// max+1, never count+1 and never gap-filling.
//
// count+1 was outright broken, not merely untidy: after any delete the row count no longer
// matches the highest code, so it proposes one that is already taken -- and the retry loop below
// recomputed the SAME count, proposing the identical taken code on all 5 attempts before giving
// up with "could not generate a unique code". Nobody hit it while deleting required zero
// consumers AND there was no management UI; the shared-spec management screen makes
// create-delete-create routine.
//
// Gap-filling (smallest unused number) would be worse than broken. `code` is the handle people
// quote to each other ("use CS-02") and the one MCP hands agents as `sharedSpecCode`; it never
// reaches SpecBundle, so a gap costs nothing, while reissuing CS-02 for unrelated content
// silently invalidates every place the old one was written down.
//
// Parsed numerically rather than `orderBy: { code: 'desc' }`: the column is a string, and
// lexicographically "CS-100" sorts BELOW "CS-99".
const SHARED_SPEC_CODE_PATTERN = /^CS-(\d+)$/;

const SHARED_SPEC_CODE_UNPARSED = Number.MAX_SAFE_INTEGER;

/** The number inside a `CS-xx`, or MAX_SAFE_INTEGER for anything that isn't one -- so an
 *  unparseable code never raises the ceiling for the next code, and sorts last rather than
 *  jumping to the front of a list. */
function sharedSpecCodeNumber(code: string): number {
  const parsed = SHARED_SPEC_CODE_PATTERN.exec(code);
  return parsed ? Number.parseInt(parsed[1], 10) : SHARED_SPEC_CODE_UNPARSED;
}

async function nextSharedSpecCode(client: PrismaTx, projectId: string): Promise<string> {
  const rows = await client.sharedSpec.findMany({ where: { projectId }, select: { code: true } });
  let highest = 0;
  for (const { code } of rows) {
    const value = sharedSpecCodeNumber(code);
    if (value !== SHARED_SPEC_CODE_UNPARSED && value > highest) highest = value;
  }
  return `CS-${String(highest + 1).padStart(2, '0')}`;
}

// ---- createSharedSpecCore ---------------------------------------------------------------------

export interface CreateSharedSpecInput {
  projectId: string;
  name: string;
  logic: LocMap;
}

export interface CreateSharedSpecCoreData {
  sharedSpec: SharedSpecDTO;
}

const MAX_CODE_RETRIES = 5;

export async function createSharedSpecCore(
  actor: SessionUser,
  input: CreateSharedSpecInput,
  options: { via?: 'ui' | 'agent'; changeRequestId?: string } = {},
): Promise<ActionResult<CreateSharedSpecCoreData>> {
  // No revision history for a SharedSpec's own creation -- nothing to snapshot yet.
  try {
    const name = input.name.trim();
    if (!name) return { success: false, error: 'Name is required' };
    const primaryLanguage = await primaryLanguageFor(prisma, { projectId: input.projectId });
    if (!locHasText(input.logic, primaryLanguage)) {
      return { success: false, error: `Logic is required in ${specLanguageLabel(primaryLanguage)}` };
    }

    // @@unique([projectId, code]) makes the read-then-create below racy under concurrent
    // creates in the same project -- retry with a freshly recomputed ceiling rather than a
    // fixed increment, so a losing attempt always re-reads the winner's committed row. Unlike
    // the count+1 this replaced, the recomputation actually converges: the winner's row raised
    // the ceiling, so the next attempt proposes a genuinely different code.
    for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
      const code = await nextSharedSpecCode(prisma, input.projectId);
      try {
        const created = await prisma.$transaction(async (tx) => {
          if (options.changeRequestId) await lockChangeRequestForCreate(tx, actor, options.changeRequestId, input.projectId);
          const spec = await tx.sharedSpec.create({
            data: { projectId: input.projectId, code, name, logic: input.logic as unknown as Prisma.InputJsonValue },
          });
          if (options.changeRequestId) await joinCreatedMember(tx, actor, options.changeRequestId, { kind: 'shared_spec', targetId: spec.id }, options.via ?? 'ui');
          return spec;
        });
        return { success: true, data: { sharedSpec: toSharedSpecDTO(created) } };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
        throw err;
      }
    }
    return { success: false, error: 'Could not generate a unique code -- please retry' };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'createSharedSpecCore') };
  }
}

// ---- linkSpecToSharedCore --------------------------------------------------------------------

export interface LinkSpecToSharedCoreData {
  node: NodeDTO;
  spec: SpecDetailDTO;
}

export interface LinkSpecToSharedCoreOptions {
  /** MCP-only opt-in (UI never passes this -- curation legitimately links excluded nodes),
   * same posture as every other node-targeted core's `requireIncluded`. Checked against the
   * node's CURRENT `include` state inside the transaction, not the pre-tx read, so a node
   * excluded by a concurrent curation edit between request and commit is still caught. */
  requireIncluded?: boolean;
  /** MCP passes 'agent' so realtime events attribute the write correctly (see viaOf). */
  via?: 'ui' | 'agent';
  /** Why this write happened, stored on the screen version it lands in (MCP's `reason`). */
  versionReason?: string | null;
}

export async function linkSpecToSharedCore(
  actor: SessionUser,
  nodeId: string,
  sharedSpecId: string,
  options: LinkSpecToSharedCoreOptions = {},
): Promise<ActionResult<LinkSpecToSharedCoreData>> {
  try {
    const existingNode = await prisma.node.findUniqueOrThrow({ where: { id: nodeId } });
    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: existingNode.screenId } });
    // Pre-tx: fail fast on a bad id/cross-project link before paying for a transaction.
    // `projectId` is immutable once a SharedSpec is created (no update path ever changes it),
    // so this check doesn't need to be repeated under the lock below -- unlike `.logic`, which
    // very much does (see the re-read inside the tx).
    const sharedSpec = await prisma.sharedSpec.findUnique({ where: { id: sharedSpecId } });
    if (!sharedSpec) return { success: false, error: 'Shared spec not found' };
    // FK doesn't enforce this -- same class of guard as spec-detail-core's cross-screen
    // sectionId check, just one level up (cross-project instead of cross-screen).
    if (sharedSpec.projectId !== screen.projectId) {
      return { success: false, error: 'That shared spec belongs to a different project.' };
    }

    const { node, spec } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, existingNode.screenId);
      // Before the SharedSpec row lock below: the lock order stays screen -> SharedSpec.
      return withScreenVersions(tx, [existingNode.screenId], versionContextOf(actor.id, options), async () => {
        const currentNode = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
        assertNodeIncluded(currentNode, options.requireIncluded);
        const currentSpec = await tx.spec.findUnique({ where: { nodeId } });

        // Re-read (and lock) the SharedSpec's logic HERE, under the tx -- not the pre-tx
        // `sharedSpec` read above, which only exists to validate cross-project linkage before
        // paying for a transaction. Same posture as spec-detail-core.ts's currentNode: "the
        // authoritative read used for merging happens AFTER the lock, inside the tx". Without
        // this, a concurrent updateSharedSpecCore committing a new logic value between the
        // pre-tx read and this transaction's commit would leave this Spec row's logic
        // permanently stale -- silently violating sharedSpecId != null ⟹ Spec.logic ==
        // sharedSpec.logic, the one invariant this phase exists to protect. `FOR UPDATE`
        // serializes against updateSharedSpecCore's own `tx.sharedSpec.update`, which takes the
        // same row lock as an ordinary UPDATE.
        const lockedRows = await tx.$queryRaw<{ logic: unknown; code: string; name: string }[]>`
          SELECT logic, code, name FROM "SharedSpec" WHERE id = ${sharedSpecId} FOR UPDATE
        `;
        const lockedSharedSpec = lockedRows[0];
        if (!lockedSharedSpec) throw new BusinessError('Shared spec not found');
        const logic = lockedSharedSpec.logic as Prisma.InputJsonValue;

        // Only logic + the link move -- required/min/max/default/formatPlaceholder stay
        // whatever they already were (or their defaults on a node with no Spec row yet):
        // those fields are deliberately never shared (plan.md's locked scope).
        //
        // withSharedSpecCoreBypass (phase 4): this write sets `logic` together with a non-null
        // `sharedSpecId` -- exactly the shape lib/prisma.ts's structural guard exists to block
        // for every OTHER caller. This is the one legitimate place it happens: `logic` was just
        // read from the locked SharedSpec row above, so it's guaranteed to match.
        const updatedSpec = await withSharedSpecCoreBypass(() =>
          tx.spec.upsert({
            where: { nodeId },
            create: {
              nodeId,
              required: currentSpec?.required ?? false,
              min: currentSpec?.min ?? null,
              max: currentSpec?.max ?? null,
              default: currentSpec?.default ?? null,
              formatPlaceholder: currentSpec?.formatPlaceholder ?? null,
              logic,
              sharedSpecId,
            },
            update: { logic, sharedSpecId },
          }),
        );

        // Linking replaces the node's logic with the shared text -- a content write.
        const bumpedNode = await tx.node.update({ where: { id: nodeId }, data: { contentVersion: { increment: 1 } } });

        const revisionSnapshot: SpecRevisionSnapshot = {
          itemName: currentNode.itemName as unknown as Loc,
          itemType: currentNode.itemType,
          sectionId: currentNode.sectionId,
          status: currentNode.status,
          specScope: currentNode.specScope,
          spec: {
            required: updatedSpec.required,
            min: updatedSpec.min,
            max: updatedSpec.max,
            default: updatedSpec.default,
            formatPlaceholder: updatedSpec.formatPlaceholder,
            logic: updatedSpec.logic as unknown as Loc,
          },
        };
        const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: existingNode.screenId });
        await tx.specRevision.create({
          data: { nodeId, actorId: actor.id, changeRequestId, data: revisionSnapshot as unknown as Prisma.InputJsonValue },
        });

        await publishScreenChange(tx, existingNode.screenId, 'node.updated', { userId: actor.id, via: viaOf(options) }, [nodeId]);

        return {
          node: toNodeDTO(bumpedNode),
          spec: toSpecDetailDTO({ ...updatedSpec, sharedSpec: { id: sharedSpecId, code: lockedSharedSpec.code, name: lockedSharedSpec.name } }),
        };
      });
    });

    return { success: true, data: { node, spec } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'linkSpecToSharedCore') };
  }
}

// ---- unlinkSpecCore -------------------------------------------------------------------------

export interface UnlinkSpecCoreData {
  node: NodeDTO;
  spec: SpecDetailDTO;
}

export async function unlinkSpecCore(
  actor: SessionUser,
  nodeId: string,
  options: { versionReason?: string | null } = {},
): Promise<ActionResult<UnlinkSpecCoreData>> {
  try {
    const existingNode = await prisma.node.findUniqueOrThrow({ where: { id: nodeId }, select: { screenId: true } });

    const { node, spec } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, existingNode.screenId);
      return withScreenVersions(tx, [existingNode.screenId], versionContextOf(actor.id, options), async () => {
        const currentNode = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
        const currentSpec = await tx.spec.findUnique({ where: { nodeId } });
        if (!currentSpec || !currentSpec.sharedSpecId) {
          throw new BusinessError('This item is not linked to a shared spec.');
        }

        const updatedSpec = await tx.spec.update({ where: { nodeId }, data: { sharedSpecId: null } });
        await publishScreenChange(tx, existingNode.screenId, 'node.updated', { userId: actor.id, via: 'ui' }, [nodeId]);
        return { node: toNodeDTO(currentNode), spec: toSpecDetailDTO(updatedSpec) };
      });
    });

    return { success: true, data: { node, spec } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'unlinkSpecCore') };
  }
}

// ---- deleteSharedSpecCore -------------------------------------------------------------------

export interface DeleteSharedSpecCoreData {
  id: string;
}

/**
 * Requires zero consumers -- deliberately, not just as a simplification. The alternative
 * (allow delete, rely on `onDelete: SetNull`) is safe re: the fingerprint gate (it hashes only
 * 6 content fields, never `sharedSpecId`), but that argument reads narrower than the
 * lock-discipline invariant, which is stated at the TABLE level ("every write to Spec"), not
 * per-column. Requiring zero consumers removes the argument instead of relying on it: with no
 * consumer there is no Spec write, no screen to lock, nothing to reconcile with edit's
 * approved-screen policy. Wanting to delete a SharedSpec that still has consumers means
 * unlinking them first -- which is already gated per-screen like every other mutation.
 *
 * Known race, accepted: the `count` check below and the `delete` are not one atomic
 * operation, so a `linkSpecToSharedCore` call could commit a brand-new consumer in the
 * window between them. No data is lost either way -- `onDelete: SetNull` means that
 * freshly-linked Spec row just loses its `sharedSpecId` (its `logic` was already copied at
 * link time), silently, with no error to either caller. Accepted rather than closed with a
 * lock: closing it would mean locking a screen this operation has no other reason to touch.
 */
export async function deleteSharedSpecCore(actor: SessionUser, sharedSpecId: string): Promise<ActionResult<DeleteSharedSpecCoreData>> {
  void actor;
  try {
    const consumerCount = await prisma.spec.count({ where: { sharedSpecId } });
    if (consumerCount > 0) {
      return {
        success: false,
        error: `Cannot delete: ${consumerCount} item(s) are still linked to this shared spec. Unlink them first.`,
      };
    }
    // Same race as above, same verdict: the change request lifecycle tolerates a member deleted
    // in that window (it counts as changed), this check only keeps the normal path clean.
    const held = await openMembershipFor(prisma, { kind: 'shared_spec', targetId: sharedSpecId });
    if (held) {
      return { success: false, error: `Cannot delete: this shared spec is part of ${held.code} -- remove it from the change request (or finish ${held.code}) first.` };
    }
    await prisma.sharedSpec.delete({ where: { id: sharedSpecId } });
    return { success: true, data: { id: sharedSpecId } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'deleteSharedSpecCore') };
  }
}

// ---- updateSharedSpecCore -------------------------------------------------------------------

/** The shared spec joins its consumers' CR on its first content edit (§7.4), under the same status
 * rule as adding a member by hand (add_members: proposed / open only) and with the same event.
 * Lock order: the caller holds the consumer screens; the CR row comes next. */
async function autoJoinChangeRequest(
  tx: PrismaTx,
  actor: SessionUser,
  crId: string,
  target: { kind: 'shared_spec'; targetId: string },
  via: 'ui' | 'agent',
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "ChangeRequest" WHERE id = ${crId} FOR UPDATE`;
  const cr = await tx.changeRequest.findUniqueOrThrow({ where: { id: crId }, select: { number: true, status: true } });
  const verdict = resolveChangeRequestAction('add_members', ['editor', 'reviewer', 'maintainer'], cr.status as ChangeRequestStatus);
  if (!verdict.allowed) {
    const code = changeRequestCode(cr.number);
    throw new BusinessError(`${code} is ${cr.status.replace('_', ' ')}: this shared spec cannot join it now -- approve or reject ${code} first.`);
  }
  const inserted = await claimMembers(tx, crId, [target], { actorId: actor.id, via, pending: false });
  if (inserted.length === 0) return;
  await recordChangeRequestEvents(tx, crId, [
    {
      action: 'members_added',
      data: { auto: true, members: inserted.map((m) => ({ id: m.id, kind: m.kind, targetId: m.targetId, pending: m.pending })) },
      actorId: actor.id,
      via,
    },
  ]);
}

export interface UpdateSharedSpecInput {
  name?: string;
  logic?: LocMap;
}

export interface UpdateSharedSpecCoreData {
  sharedSpec: SharedSpecDTO;
  updatedNodeIds: string[];
}

export interface UpdateSharedSpecCoreOptions {
  /**
   * Optimistic-lock axis for MCP (2026-08-29-shared-spec-reuse, phase 7) -- `undefined` (the
   * UI's own `updateSharedSpec` action never passes one) skips the check entirely, zero extra
   * cost, exactly like `expectedFingerprint`'s own posture. This is a SEPARATE axis from
   * `expectedFingerprint`, deliberately: that one hashes a single screen's content, but this
   * update fans out across N screens -- the fingerprint of whichever ONE screen an agent last
   * read never covered the other N-1, so it cannot stand in for this. Compare against
   * `SharedSpec.updatedAt` (ISO string, same value `SharedSpecDTO.updatedAt` already carries).
   */
  expectedSharedSpecVersion?: string;
  /** MCP passes 'agent' so realtime events attribute the write correctly (see viaOf). */
  via?: 'ui' | 'agent';
  /** Stored on every consumer screen's version (MCP's `reason`). */
  versionReason?: string | null;
  /** The screen the edit was made from, if any: its version takes the caller's source (web or
   * mcp); every other consumer screen's version is `shared`. Unset (the shared spec's own page)
   * makes every consumer `shared`. */
  editedScreenId?: string | null;
}

/**
 * Fans `logic` out to every linked Spec row and the SharedSpec's own row, in one transaction,
 * and rejects the entire update if ANY consumer's screen is approved.
 *
 * The approved-screen lock guards CONTENT, not the row. A patch carrying `logic` is rejected
 * wholesale (a mixed name+logic patch included -- the name must not slip through on a rejected
 * write); a patch carrying only `name` goes through regardless of consumer screen status. Two
 * reasons, and both have to hold: `name` never reaches SpecBundle -- it is the label that helps
 * an author pick the right shared spec, nothing the customer ever sees -- and a patch without
 * `logic` touches no Spec row and writes no SpecRevision, so there is no approved content for
 * the lock to protect. This supersedes the phase-2 policy ("Chặn sửa nếu có bất kỳ consumer nào
 * approved", explicitly not conditioned on which field changed), which left a typo in a name
 * unfixable for the life of the project. MCP's `update_shared_spec` calls straight into here,
 * so it inherits this without its own change.
 *
 * `updatedNodeIds` reports what this call actually rewrote, so a name-only patch returns an
 * empty array rather than the consumer list: callers use it to patch client-side node state,
 * and naming nodes that were never written would both churn the UI and misreport a rename as a
 * content fan-out to anything reading it.
 *
 * Lock order (content patches only): every consumer's distinct screenId, SORTED before locking,
 * THEN the SharedSpec's own row -- same relative order as `bulkLinkNodesCore` below (screens
 * first, target-resolution second), so two callers that each lock some overlapping set of
 * screens plus a SharedSpec can never deadlock against each other. A name-only patch locks a
 * strict subset (the SharedSpec row alone, and only when optimistic-locking), so it cannot
 * introduce a cycle either.
 */
export async function updateSharedSpecCore(
  actor: SessionUser,
  sharedSpecId: string,
  input: UpdateSharedSpecInput,
  options: UpdateSharedSpecCoreOptions = {},
): Promise<ActionResult<UpdateSharedSpecCoreData>> {
  try {
    if (input.name === undefined && input.logic === undefined) {
      return { success: false, error: 'patch contains no fields to update' };
    }
    const name = input.name !== undefined ? input.name.trim() : undefined;
    if (name !== undefined && !name) return { success: false, error: 'Name is required' };
    if (input.logic) {
      // Against the merged result, not the patch -- see saveSpecDetailCore for why a patch that
      // names only a translation is a legitimate edit.
      const primaryLanguage = await primaryLanguageFor(prisma, { sharedSpecId });
      const existing = await prisma.sharedSpec.findUniqueOrThrow({ where: { id: sharedSpecId }, select: { logic: true } });
      if (!locHasText(mergeLoc(existing.logic as unknown as LocMap, input.logic), primaryLanguage)) {
        return { success: false, error: `Logic is required in ${specLanguageLabel(primaryLanguage)}` };
      }
    }

    const result = await prisma.$transaction(
      async (tx) => {
        // A name-only patch needs neither the consumer list nor the screen locks: it writes no
        // Spec row, so there is nothing to fan out to and no approved content to protect.
        // Skipping the read is not just an optimisation -- taking row locks on screens this
        // transaction will never write would widen the lock footprint of a rename for no reason.
        const consumers = input.logic
          ? await tx.spec.findMany({
              where: { sharedSpecId },
              select: { nodeId: true, node: { select: { screenId: true, screen: { select: { name: true } } } } },
            })
          : [];

        const screenIdToConsumer = new Map(consumers.map((c) => [c.node.screenId, c]));
        const screenIds = [...screenIdToConsumer.keys()].sort();

        // Lock every consumer screen (sorted order, see doc comment above), collecting EVERY
        // approved one before deciding whether to reject -- assertScreenEditable's SELECT ...
        // FOR UPDATE has already taken the row lock by the time it throws, so continuing past
        // a hit costs nothing and lets the rejection name every approved screen at once
        // instead of forcing the caller to retry once per screen to discover the full list.
        const approvedScreenNames: string[] = [];
        for (const screenId of screenIds) {
          try {
            await assertScreenEditable(tx, screenId);
          } catch (err) {
            if (!(err instanceof ScreenLockedError)) throw err;
            approvedScreenNames.push(screenIdToConsumer.get(screenId)?.node.screen.name ?? screenId);
          }
        }
        if (approvedScreenNames.length > 0) {
          // The CR suggestion fits here: putting the consumers in one CR is what lets this edit
          // through (the shared spec then joins it below).
          throw new SharedSpecLockedError(approvedScreenNames, { suggestChangeRequest: true });
        }

        // Change requests: a logic edit follows the consumers' CR, so the fan-out history rows
        // below carry its id. Must happen before any fan-out write.
        if (input.logic && screenIds.length > 0) {
          const via = options.via ?? 'ui';
          const crByScreen = await resolveOpenChangeRequestIds(tx, 'screen', screenIds);
          const distinct = new Set([...crByScreen.values()].filter((v): v is string => v !== null));
          let crId: string | undefined;
          if (distinct.size > 1) {
            // Several plain reopen CRs fold into the oldest (ruling R10); anything else is refused.
            crId = (await mergeReopenChangeRequests(tx, actor, [...distinct], via)) ?? undefined;
            if (!crId) {
              const numbers = await tx.changeRequest.findMany({ where: { id: { in: [...distinct] } }, select: { id: true, number: true } });
              const codeOf = new Map(numbers.map((n) => [n.id, changeRequestCode(n.number)]));
              throw new ChangeRequestConflictError(
                screenIds
                  .filter((id) => crByScreen.get(id))
                  .map((id) => ({ targetName: screenIdToConsumer.get(id)?.node.screen.name ?? id, code: codeOf.get(crByScreen.get(id)!)! })),
              );
            }
          } else {
            [crId] = [...distinct];
          }
          if (crId) {
            const target = { kind: 'shared_spec' as const, targetId: sharedSpecId };
            const held = await openMembershipFor(tx, target);
            if (held && held.changeRequestId !== crId) {
              const { name: sharedName } = await describeTarget(tx, 'shared_spec', sharedSpecId);
              throw new ChangeRequestConflictError([{ targetName: sharedName, code: held.code }]);
            }
            if (!held) await autoJoinChangeRequest(tx, actor, crId, target, via);
          }
        }

        // expectedSharedSpecVersion check: locks the SharedSpec row (same discipline as
        // runFingerprintGatedMutation -- check under lock, then mutate, all before commit) and
        // compares BEFORE any write below. Runs after the screen locks above, matching
        // bulkLinkNodesCore's own screens-then-target lock order.
        if (options.expectedSharedSpecVersion !== undefined) {
          const lockedRows = await tx.$queryRaw<{ updatedAt: Date }[]>`
            SELECT "updatedAt" FROM "SharedSpec" WHERE id = ${sharedSpecId} FOR UPDATE
          `;
          const locked = lockedRows[0];
          if (!locked) throw new BusinessError('Shared spec not found');
          if (locked.updatedAt.toISOString() !== options.expectedSharedSpecVersion) {
            throw new StaleSharedSpecVersionError();
          }
        }

        // Every consumer screen is locked above (sorted), then the SharedSpec row: the versions
        // only re-lock those screens, so the lock order stays as it was.
        const source = versionSourceOf(options);
        const versionContext = (screenId: string) => ({
          actorId: actor.id,
          source: screenId === options.editedScreenId ? source : ('shared' as const),
          reason: options.versionReason ?? null,
        });
        return withScreenVersions(tx, screenIds, versionContext, async () => {
          // Read inside the transaction, not before it: the merge below has to compose the patch
          // onto the value this write is actually replacing.
          const current = input.logic
            ? await tx.sharedSpec.findUniqueOrThrow({ where: { id: sharedSpecId }, select: { logic: true } })
            : null;

          // The patch is merged into the stored value, not written over it: an editor renders one
          // field per configured language, so it is silent about any language the project has
          // dropped, and replacing would delete that text. Today the dialog happens to seed its
          // state from the full stored map, which hides the problem -- but that makes a component
          // the thing standing between a project and its own content, and MCP does not go through
          // it at all.
          const mergedLogic = input.logic ? mergeLoc(current?.logic as unknown as LocMap, input.logic) : undefined;
          const updatedSharedSpec = await tx.sharedSpec.update({
            where: { id: sharedSpecId },
            data: {
              ...(name !== undefined ? { name } : {}),
              ...(mergedLogic ? { logic: mergedLogic as unknown as Prisma.InputJsonValue } : {}),
            },
          });

          if (input.logic && consumers.length > 0) {
            const nodeIds = consumers.map((c) => c.nodeId);
            // withSharedSpecCoreBypass (phase 4): this fan-out writes `logic` without touching
            // `sharedSpecId` at all (the link doesn't change, only the shared content does) --
            // exactly the "leave the link as-is while changing logic" shape lib/prisma.ts's
            // guard would otherwise have to treat as suspicious for every other caller.
            //
            // Scoped to `nodeId: { in: nodeIds }` -- the exact snapshot locked/approval-checked
            // above -- NOT `where: { sharedSpecId }` (code review finding, phase 7): under
            // Postgres's default READ COMMITTED isolation, a bare `sharedSpecId` filter would
            // also catch any row a DIFFERENT, concurrent transaction links to this SharedSpec
            // between the `consumers` snapshot above and this statement. That row's screen was
            // never in `screenIds`/the approval check, and it would get silently updated with no
            // `SpecRevision` (the revision step below is also keyed off this same `nodeIds`
            // snapshot) and no entry in `updatedNodeIds` -- a real drift for an unbounded time and
            // a real evasion of the approved-screen guarantee. Scoping to the snapshot means any
            // node linked after it simply isn't part of THIS update at all (it already has
            // whatever `logic` its own concurrent `linkSpecToSharedCore` call read, consistent
            // with that transaction's own view); it picks up this new text the next time this
            // SharedSpec is updated instead of being touched invisibly by this one.
            await withSharedSpecCoreBypass(() =>
              tx.spec.updateMany({ where: { nodeId: { in: nodeIds } }, data: { logic: mergedLogic as unknown as Prisma.InputJsonValue } }),
            );

            // updateMany() doesn't return rows, and the repo convention (spec-items-core.ts's
            // setSpecScopeCore) is to snapshot the POST-update row -- a pre-update snapshot here
            // would be byte-identical to the PREVIOUS revision and render as "no changes".
            await tx.node.updateMany({ where: { id: { in: nodeIds } }, data: { contentVersion: { increment: 1 } } });
            const updatedNodes = await tx.node.findMany({ where: { id: { in: nodeIds } } });
            const updatedSpecs = await tx.spec.findMany({ where: { nodeId: { in: nodeIds } } });
            const specByNodeId = new Map(updatedSpecs.map((sp) => [sp.nodeId, sp]));

            const changeRequestIds = await resolveOpenChangeRequestIds(tx, 'screen', [...new Set(updatedNodes.map((n) => n.screenId))]);
            await tx.specRevision.createMany({
              data: updatedNodes.map((node) => {
                const spec = specByNodeId.get(node.id)!;
                const snapshot: SpecRevisionSnapshot = {
                  itemName: node.itemName as unknown as Loc,
                  itemType: node.itemType,
                  sectionId: node.sectionId,
                  status: node.status,
                  specScope: node.specScope,
                  spec: {
                    required: spec.required,
                    min: spec.min,
                    max: spec.max,
                    default: spec.default,
                    formatPlaceholder: spec.formatPlaceholder,
                    logic: spec.logic as unknown as Loc,
                  },
                };
                return { nodeId: node.id, actorId: actor.id, changeRequestId: changeRequestIds.get(node.screenId) ?? null, data: snapshot as unknown as Prisma.InputJsonValue };
              }),
            });

            // One event per consuming screen, carrying only that screen's nodes.
            const nodeIdsByScreen = new Map<string, string[]>();
            for (const c of consumers) {
              const list = nodeIdsByScreen.get(c.node.screenId) ?? [];
              list.push(c.nodeId);
              nodeIdsByScreen.set(c.node.screenId, list);
            }
            for (const [screenId, ids] of nodeIdsByScreen) {
              await publishScreenChange(tx, screenId, 'node.updated', { userId: actor.id, via: viaOf(options) }, ids);
            }
          }

          return { sharedSpec: updatedSharedSpec, updatedNodeIds: consumers.map((c) => c.nodeId) };
        });
      },
      { timeout: 20_000 }, // same order of magnitude fan-out as excel/import.ts (~50-100 rows)
    );

    return { success: true, data: { sharedSpec: toSharedSpecDTO(result.sharedSpec), updatedNodeIds: result.updatedNodeIds } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'updateSharedSpecCore') };
  }
}

// ---- listSharedSpecsCore --------------------------------------------------------------------

export interface ListSharedSpecsCoreData {
  sharedSpecs: SharedSpecDTO[];
}

/** For the editor's "use a shared spec..." picker (Phase 5) -- every SharedSpec in one project,
 * ordered by code. Read-only, no role gate at this layer (matches listSpecRevisions's posture:
 * viewing is safe for any signed-in role, the action wrapper decides who may call it). */
export async function listSharedSpecsCore(projectId: string): Promise<ActionResult<ListSharedSpecsCoreData>> {
  try {
    const unordered = await prisma.sharedSpec.findMany({ where: { projectId } });
    // Same string-column trap as listSharedSpecsWithUsageCore below: `orderBy: { code: 'asc' }`
    // puts CS-100 BEFORE CS-99, so the order is sorted in memory instead. One project's shared
    // specs, already fully materialised for the DTO map on the next line.
    const rows = [...unordered].sort((a, b) => sharedSpecCodeNumber(a.code) - sharedSpecCodeNumber(b.code) || a.code.localeCompare(b.code));
    return { success: true, data: { sharedSpecs: rows.map(toSharedSpecDTO) } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'listSharedSpecsCore') };
  }
}

// ---- listSharedSpecsWithUsageCore ------------------------------------------------------------

export interface SharedSpecUsageDTO extends SharedSpecDTO {
  /** Consumer spec items across the whole project. */
  itemCount: number;
  /** DISTINCT screens those items live on -- never derivable from itemCount, since one screen
   *  routinely carries several items linked to the same shared spec. */
  screenCount: number;
  /** How many of those screens are approved. Non-zero means a `logic` edit will be rejected,
   *  which is the one thing worth knowing BEFORE opening a shared spec. */
  approvedScreenCount: number;
}

export interface ListSharedSpecsWithUsageCoreData {
  sharedSpecs: SharedSpecUsageDTO[];
}

/**
 * The shared-spec management screen's list query (2026-09-03). Deliberately a SECOND function
 * beside listSharedSpecsCore rather than a widening of it: the editor's picker and MCP's
 * list_shared_specs both read that one and neither wants usage counts, so changing its shape
 * would push cost and churn onto two callers that asked for nothing.
 *
 * Two queries, constant in the number of shared specs -- never one per row. Not a `groupBy`:
 * Postgres can group by sharedSpecId to count items, but `screenCount` needs COUNT(DISTINCT
 * screenId) and `approvedScreenCount` needs that distinct-count filtered by a status living
 * two joins away, which Prisma's groupBy cannot express. Pulling one narrow row per consumer
 * and folding them here is one round trip either way, and it keeps all three counts derived
 * from the same snapshot -- separate aggregate queries could disagree with each other.
 */
export async function listSharedSpecsWithUsageCore(projectId: string): Promise<ActionResult<ListSharedSpecsWithUsageCoreData>> {
  try {
    const [unordered, consumers] = await Promise.all([
      prisma.sharedSpec.findMany({ where: { projectId } }),
      prisma.spec.findMany({
        where: { sharedSpec: { projectId } },
        select: { sharedSpecId: true, node: { select: { screenId: true, screen: { select: { status: true } } } } },
      }),
    ]);

    // Sorted here, not by SQL `ORDER BY code`: the column is a string, so Postgres puts CS-100
    // BEFORE CS-99 -- the same trap nextSharedSpecCode above avoids when reading the ceiling.
    // Every row is already in memory for the usage fold below, so this costs nothing extra.
    const rows = [...unordered].sort((a, b) => sharedSpecCodeNumber(a.code) - sharedSpecCodeNumber(b.code) || a.code.localeCompare(b.code));

    const usage = new Map<string, { itemCount: number; screens: Map<string, string> }>();
    for (const consumer of consumers) {
      if (!consumer.sharedSpecId) continue; // unreachable given the where-clause; keeps the types honest
      let entry = usage.get(consumer.sharedSpecId);
      if (!entry) {
        entry = { itemCount: 0, screens: new Map() };
        usage.set(consumer.sharedSpecId, entry);
      }
      entry.itemCount += 1;
      entry.screens.set(consumer.node.screenId, consumer.node.screen.status);
    }

    return {
      success: true,
      data: {
        sharedSpecs: rows.map((row) => {
          const entry = usage.get(row.id);
          const statuses = entry ? [...entry.screens.values()] : [];
          return {
            ...toSharedSpecDTO(row),
            itemCount: entry?.itemCount ?? 0,
            screenCount: statuses.length,
            approvedScreenCount: statuses.filter((status) => status === 'approved').length,
          };
        }),
      },
    };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'listSharedSpecsWithUsageCore') };
  }
}

// ---- getSharedSpecConsumersCore --------------------------------------------------------------

export interface SharedSpecConsumerScreen {
  id: string;
  name: string;
  status: string;
  // How many of this SharedSpec's consumer nodes live on this screen -- lets the edit
  // dialog's "unlink all" preview say exactly how many nodes will unlink vs. how many are
  // blocked by an approved screen, not just how many SCREENS are blocked.
  nodeCount: number;
}

export interface SharedSpecConsumersCoreData {
  nodeCount: number;
  screens: SharedSpecConsumerScreen[];
}

/**
 * For the "edit shared spec" dialog (Phase 5) -- how many nodes and which screens would a
 * `logic`/`name` change fan out to, and which of those screens are already approved. This is a
 * UX preview only: it lets the dialog block Save and name the approved screens BEFORE the user
 * submits, instead of only after a server rejection. The real enforcement stays
 * `updateSharedSpecCore`'s own lock -- this query can go stale the instant after it's read (a
 * screen could be approved a moment later), so a rejection from the actual save is still
 * possible and must still be shown verbatim, not treated as a bug.
 */
export async function getSharedSpecConsumersCore(sharedSpecId: string): Promise<ActionResult<SharedSpecConsumersCoreData>> {
  try {
    const specs = await prisma.spec.findMany({
      where: { sharedSpecId },
      select: { node: { select: { screen: { select: { id: true, name: true, status: true } } } } },
    });
    const screenById = new Map<string, SharedSpecConsumerScreen>();
    for (const s of specs) {
      const existing = screenById.get(s.node.screen.id);
      if (existing) existing.nodeCount += 1;
      else screenById.set(s.node.screen.id, { ...s.node.screen, nodeCount: 1 });
    }
    return { success: true, data: { nodeCount: specs.length, screens: [...screenById.values()] } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'getSharedSpecConsumersCore') };
  }
}

// ---- unlinkAllConsumersCore -----------------------------------------------------------------

export interface UnlinkAllConsumersCoreData {
  unlinkedNodeIds: string[];
  // Screens that blocked at least one consumer's unlink (approved, almost always) -- named so
  // the caller can show exactly what stands between "some unlinked" and "zero consumers,
  // deletable".
  blockedScreens: { id: string; name: string }[];
}

/**
 * Unlinks EVERY consumer of a SharedSpec, one `unlinkSpecCore` call per node -- not one giant
 * transaction. Matches the plan's own model for bulk unlink: each node is gated per-screen
 * exactly like any other single unlink, so a screen that's approved simply fails its own
 * consumers while every other screen's consumers still succeed, rather than one locked screen
 * blocking the entire batch. This is also the only way today's UI can ever drive a SharedSpec's
 * consumer count to zero without visiting every consumer's node individually.
 */
export async function unlinkAllConsumersCore(actor: SessionUser, sharedSpecId: string): Promise<ActionResult<UnlinkAllConsumersCoreData>> {
  try {
    const consumers = await prisma.spec.findMany({ where: { sharedSpecId }, select: { nodeId: true } });
    const unlinkedNodeIds: string[] = [];
    const blockedScreenById = new Map<string, { id: string; name: string }>();

    for (const consumer of consumers) {
      const result = await unlinkSpecCore(actor, consumer.nodeId);
      if (result.success) {
        unlinkedNodeIds.push(consumer.nodeId);
        continue;
      }
      // Best-effort attribution: look up which screen blocked this one so it can be named,
      // same posture as updateSharedSpecCore's approved-screen error -- a generic "some items
      // couldn't be unlinked" tells the caller nothing they can act on.
      const node = await prisma.node.findUnique({ where: { id: consumer.nodeId }, select: { screen: { select: { id: true, name: true } } } });
      if (node) blockedScreenById.set(node.screen.id, node.screen);
    }

    return { success: true, data: { unlinkedNodeIds, blockedScreens: [...blockedScreenById.values()] } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'unlinkAllConsumersCore') };
  }
}

// ---- bulk link (Phase 6: duplicate-detection panel) -------------------------------------------

export interface BulkLinkCoreData {
  sharedSpec: SharedSpecDTO;
  linkedNodeIds: string[];
}

type ResolvedSharedSpecTarget = { id: string; projectId: string; code: string; name: string; logic: unknown; updatedAt: Date };

/**
 * Shared engine behind createSharedSpecFromGroupCore and linkManyToSharedCore -- both are "link
 * N not-yet-linked nodes to a SharedSpec" in one transaction, differing only in whether that
 * SharedSpec already exists or needs creating first. `resolveTarget` runs INSIDE the
 * transaction, after every consumer screen is locked and confirmed editable -- for the create
 * case this means a screen-approval rejection rolls back the just-created SharedSpec row too
 * (Prisma's interactive transaction rolls back entirely on a thrown error), so a rejected batch
 * never leaves an orphan SharedSpec behind.
 *
 * Same lock-order discipline as updateSharedSpecCore: every touched screen, sorted by id,
 * locked before any write -- two concurrent bulk-links whose node sets share a screen can't
 * deadlock against each other.
 */
async function bulkLinkNodesCore(
  actor: SessionUser,
  projectId: string,
  nodeIds: string[],
  resolveTarget: (tx: PrismaTx) => Promise<ResolvedSharedSpecTarget>,
  logContext: string,
  options: { versionReason?: string | null } = {},
): Promise<ActionResult<BulkLinkCoreData>> {
  try {
    const uniqueNodeIds = [...new Set(nodeIds)];
    if (uniqueNodeIds.length === 0) return { success: false, error: 'No items selected' };

    const precheckNodes = await prisma.node.findMany({
      // Scoped to the project: a node of another project reads exactly like a missing id.
      where: { id: { in: uniqueNodeIds }, screen: { projectId } },
      select: { id: true, screenId: true },
    });
    if (precheckNodes.length !== uniqueNodeIds.length) {
      return { success: false, error: 'One or more items were not found' };
    }

    const result = await prisma.$transaction(
      async (tx) => {
        const screenIds = [...new Set(precheckNodes.map((n) => n.screenId))].sort();
        const approvedScreenNames: string[] = [];
        for (const screenId of screenIds) {
          try {
            await assertScreenEditable(tx, screenId);
          } catch (err) {
            if (!(err instanceof ScreenLockedError)) throw err;
            const screen = await tx.screen.findUnique({ where: { id: screenId }, select: { name: true } });
            approvedScreenNames.push(screen?.name ?? screenId);
          }
        }
        if (approvedScreenNames.length > 0) throw new SharedSpecLockedError(approvedScreenNames);

        // After the sorted screen locks, before resolveTarget's SharedSpec lock: the versions only
        // re-lock those screens, so the lock order stays screens -> SharedSpec.
        return withScreenVersions(tx, screenIds, versionContextOf(actor.id, options), async () => {
          const target = await resolveTarget(tx);
          const logic = target.logic as Prisma.InputJsonValue;

          const nodes = await tx.node.findMany({ where: { id: { in: uniqueNodeIds } } });
          const existingSpecs = await tx.spec.findMany({ where: { nodeId: { in: uniqueNodeIds } } });
          const specByNodeId = new Map(existingSpecs.map((s) => [s.nodeId, s]));

          const linkedNodeIds: string[] = [];
          for (const node of nodes) {
            const currentSpec = specByNodeId.get(node.id);
            // withSharedSpecCoreBypass (phase 4): same legitimate shape as linkSpecToSharedCore's
            // own upsert -- `logic` was just read from the (now locked, for the existing-target
            // case) SharedSpec row above, so it's guaranteed to match.
            const updatedSpec = await withSharedSpecCoreBypass(() =>
              tx.spec.upsert({
                where: { nodeId: node.id },
                create: {
                  nodeId: node.id,
                  required: currentSpec?.required ?? false,
                  min: currentSpec?.min ?? null,
                  max: currentSpec?.max ?? null,
                  default: currentSpec?.default ?? null,
                  formatPlaceholder: currentSpec?.formatPlaceholder ?? null,
                  logic,
                  sharedSpecId: target.id,
                },
                update: { logic, sharedSpecId: target.id },
              }),
            );

            await tx.node.update({ where: { id: node.id }, data: { contentVersion: { increment: 1 } } });

            const revisionSnapshot: SpecRevisionSnapshot = {
              itemName: node.itemName as unknown as Loc,
              itemType: node.itemType,
              sectionId: node.sectionId,
              status: node.status,
              specScope: node.specScope,
              spec: {
                required: updatedSpec.required,
                min: updatedSpec.min,
                max: updatedSpec.max,
                default: updatedSpec.default,
                formatPlaceholder: updatedSpec.formatPlaceholder,
                logic: updatedSpec.logic as unknown as Loc,
              },
            };
            const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: node.screenId });
            await tx.specRevision.create({
              data: { nodeId: node.id, actorId: actor.id, changeRequestId, data: revisionSnapshot as unknown as Prisma.InputJsonValue },
            });
            linkedNodeIds.push(node.id);
          }

          const nodeIdsByScreen = new Map<string, string[]>();
          for (const n of nodes) {
            const list = nodeIdsByScreen.get(n.screenId) ?? [];
            list.push(n.id);
            nodeIdsByScreen.set(n.screenId, list);
          }
          for (const [screenId, ids] of nodeIdsByScreen) {
            await publishScreenChange(tx, screenId, 'node.updated', { userId: actor.id, via: 'ui' }, ids);
          }

          return { sharedSpec: target, linkedNodeIds };
        });
      },
      { timeout: 20_000 }, // same fan-out order of magnitude as updateSharedSpecCore/excel import
    );

    return { success: true, data: { sharedSpec: toSharedSpecDTO(result.sharedSpec), linkedNodeIds: result.linkedNodeIds } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, logContext) };
  }
}

/** "Tạo CS-xx từ nhóm này và link cả N" (Phase 6 duplicate panel). Code generation here is a
 * single attempt, not createSharedSpecCore's read-then-retry loop: retrying a second `create`
 * after a Postgres unique-violation on the first would run against an ABORTED transaction
 * (Postgres refuses any further statement in a tx after an error, short of a savepoint) -- a
 * collision here just fails the whole batch with a caller-safe "please retry", the same message
 * createSharedSpecCore gives after exhausting its own retries. */
export async function createSharedSpecFromGroupCore(
  actor: SessionUser,
  projectId: string,
  name: string,
  logic: LocMap,
  nodeIds: string[],
  options: { versionReason?: string | null } = {},
): Promise<ActionResult<BulkLinkCoreData>> {
  const trimmedName = name.trim();
  if (!trimmedName) return { success: false, error: 'Name is required' };
  // Used to sit deliberately below createSharedSpecCore's bar, because that one demanded all
  // three languages and real project data routinely runs one behind on translation -- promoting
  // such a group would have been impossible from a card with no per-language editor. Both bars
  // are now "written in the primary language", so the exception has nothing left to protect and
  // the two paths accept exactly the same content. A group written only in a language that is
  // not the primary one can no longer be promoted; it has to be written first, which is the same
  // thing every other authoring surface now asks for.
  const primaryLanguage = await primaryLanguageFor(prisma, { projectId });
  if (!locHasText(logic, primaryLanguage)) {
    return { success: false, error: `Logic is required in ${specLanguageLabel(primaryLanguage)}` };
  }

  return bulkLinkNodesCore(
    actor,
    projectId,
    nodeIds,
    async (tx) => {
      const code = await nextSharedSpecCode(tx, projectId);
      try {
        return await tx.sharedSpec.create({ data: { projectId, code, name: trimmedName, logic: logic as unknown as Prisma.InputJsonValue } });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new BusinessError('Could not generate a unique code -- please retry');
        }
        throw err;
      }
    },
    'createSharedSpecFromGroupCore',
    options,
  );
}

/** "Link N node vào CS-03 sẵn có" (Phase 6 duplicate panel, both the content-group flow's "use
 * an existing SharedSpec instead" and the figmaComponentId suggestion's "assign now"). */
export async function linkManyToSharedCore(
  actor: SessionUser,
  projectId: string,
  sharedSpecId: string,
  nodeIds: string[],
  options: { versionReason?: string | null } = {},
): Promise<ActionResult<BulkLinkCoreData>> {
  const existing = await prisma.sharedSpec.findUnique({ where: { id: sharedSpecId } });
  if (!existing) return { success: false, error: 'Shared spec not found' };
  // Same class of guard as linkSpecToSharedCore's own pre-tx check -- FK doesn't enforce this.
  if (existing.projectId !== projectId) return { success: false, error: 'That shared spec belongs to a different project.' };

  return bulkLinkNodesCore(
    actor,
    projectId,
    nodeIds,
    async (tx) => {
      // Lock the row first (this is the one place the SELECT's own columns don't matter --
      // only the lock does), THEN read it normally: same race linkSpecToSharedCore guards
      // against, a concurrent updateSharedSpecCore must not be able to land a new `logic`
      // between our read and this transaction's commit.
      await tx.$queryRaw`SELECT 1 FROM "SharedSpec" WHERE id = ${sharedSpecId} FOR UPDATE`;
      const locked = await tx.sharedSpec.findUnique({ where: { id: sharedSpecId } });
      if (!locked) throw new BusinessError('Shared spec not found');
      return locked;
    },
    'linkManyToSharedCore',
    options,
  );
}
