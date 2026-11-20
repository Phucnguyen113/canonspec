// Change request lifecycle (CR design §7.2–7.6): propose scope -> maintainer approves scope (members
// reopen) -> edit -> submit all -> reviewer approves all / rejects all; plus scope expansion, member
// removal, title/reason edits and cancel. Plan 2 exposes these as MCP tools, plan 3 as UI.
//
// Authorization is the CR action's (resolveChangeRequestAction over the actor's project roles).
// Member transitions the core runs on the CR's behalf pass every project role to
// runReviewTransitionInTx with `changeRequest` set, so the subject hook only stamps the CR id.
//
// Every multi-member transition is ONE transaction. Lock order (deadlock argument):
//   member subject rows, sorted by (kind, targetId) -> ChangeRequest row -> Project row (create only)
// The single-subject paths lock subject -> Project (reopen) / subject -> ChangeRequest (mirror), so
// taking subjects first here never inverts either of them. shared_spec members never transition
// (they have no review status): they only hold the lock and the baseline, and are not row-locked.
//
// Screen approve and reopen stage design baselines on disk before the transaction and settle them
// after it (design-history/record.ts), exactly like transitionScreenStatusCore, per screen member.
import 'server-only';
import { Prisma, type ChangeRequest, type ChangeRequestMember } from '@/generated/prisma/client';
import {
  changeRequestCode, OPEN_CHANGE_REQUEST_STATUSES, resolveChangeRequestAction,
  type ChangeRequestAction, type ChangeRequestMemberKind, type ChangeRequestStatus, type ReviewAction,
} from '@canonspec/shared';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { AGENT_REOPEN_REFUSED_MESSAGE, effectiveAllowAgentReopen } from '@/lib/agent-reopen';
import type { SessionUser } from '@/lib/auth-guard';
import { getProjectAccess, ProjectNotFoundError } from '@/lib/project-access';
import type { ActionResult } from '@/lib/spec-write/action-result';
import { BusinessError, NOT_FOUND_ERROR, classifySpecWriteError } from '@/lib/spec-write/errors';
import { runReviewTransitionInTx, StaleTransitionError, SubmitGateError, type ReviewSubject } from '@/lib/spec-write/review-subject-core';
import { screenReviewSubject } from '@/lib/spec-write/review-core';
import { flowReviewSubject, overviewReviewSubject } from '@/lib/spec-write/narrative-review-core';
import { settleRevisionImages, stageApprovalBaselines, type RecordedRevision, type RevisionImage } from '@/lib/design-history/record';
import { changedInChangeRequest, changedSinceBaseline, designEditedInChangeRequest } from './baseline';
import { ChangeRequestHasChangesError, ChangeRequestNotFoundError, ChangeRequestSubmitError } from './errors';
import { recordChangeRequestEvents } from './events';
import { claimMembers, everApproved, releaseMembers, type MemberTarget } from './members';
import { allocateChangeRequestNumber } from './subject-hook';

type Via = 'ui' | 'agent';
export type ChangeRequestOptions = {
  via?: Via;
  /** Re-read the project's agent-reopen switch under the locks (an agent approving a scope,
   * cancelling, or removing a member it would approve again): a maintainer turning it off while
   * the call is in flight must win. On a member removal it applies only when the removal approves
   * the member again, and then also requires the maintainer AND editor roles. */
  requireAgentReopenAllowed?: boolean;
};

export type ChangeRequestMemberDTO = {
  id: string;
  kind: ChangeRequestMemberKind;
  targetId: string;
  targetCode: string;
  targetName: string;
  isNew: boolean;
  pending: boolean;
  /** The target's review status now; null for a shared spec (no review status) or a deleted target. */
  status: string | null;
  /** Content differs from the baseline taken when it joined -- or, for a screen, a design was edited
   * in this CR (changedInChangeRequest). Only computed while the CR is open:
   * once it is closed, later changes to the target are not this CR's. Always false from
   * listChangeRequestsCore unless it is asked `withChanged`. */
  changed: boolean;
};

export type ChangeRequestDTO = {
  id: string;
  code: string;
  projectId: string;
  title: string;
  reason: string;
  status: ChangeRequestStatus;
  kind: string;
  members: ChangeRequestMemberDTO[];
};

/** Member transitions run on the CR's behalf: the CR action was authorized already. */
const SYSTEM_ROLES = ['editor', 'reviewer', 'maintainer'] as const;
const OPEN: readonly string[] = OPEN_CHANGE_REQUEST_STATUSES;
const ROLE_ERROR = 'Your role does not allow this change request action.';
const CHANGED_MEANWHILE = 'This change request changed meanwhile. Reload it and try again.';

const ACTION_TEXT: Record<ChangeRequestAction, string> = {
  create: 'create it',
  add_members: 'add members to it',
  remove_member: 'remove members from it',
  edit_text: 'edit it',
  approve_scope: 'approve its scope',
  approve_expansion: 'approve its scope expansion',
  submit: 'submit it',
  approve: 'approve it',
  reject: 'reject it',
  cancel: 'cancel it',
};

type CrWithMembers = ChangeRequest & { members: ChangeRequestMember[] };

const isTransitionable = (m: { kind: string }) => m.kind !== 'shared_spec';
const label = (m: { targetName: string; targetCode: string }) => `${m.targetName} (${m.targetCode})`;
const memberKeys = (members: { kind: string; targetId: string }[]) => members.map((m) => `${m.kind}:${m.targetId}`).join('|');

function loadChangeRequest(db: PrismaTx | typeof prisma, id: string): Promise<CrWithMembers | null> {
  return db.changeRequest.findUnique({ where: { id }, include: { members: { orderBy: [{ kind: 'asc' }, { targetId: 'asc' }] } } });
}

export function assertAllowed(action: ChangeRequestAction, roles: Iterable<string>, cr: { number: number; status: string }): void {
  const verdict = resolveChangeRequestAction(action, roles, cr.status as ChangeRequestStatus);
  if (verdict.allowed) return;
  if (verdict.reason === 'role') throw new BusinessError(ROLE_ERROR);
  throw new BusinessError(`${changeRequestCode(cr.number)} is ${cr.status.replace('_', ' ')}: you cannot ${ACTION_TEXT[action]} now.`);
}

function errorText(err: unknown, logContext: string): string {
  if (err instanceof SubmitGateError || err instanceof StaleTransitionError) return err.message;
  return classifySpecWriteError(err, logContext);
}

/** Interactive-transaction timeout: per-screen work (snapshots, design pins) dominates. */
const timeoutFor = (screenCount: number) => Math.min(120_000, 20_000 * Math.max(1, screenCount));

/** Row locks on the subjects, sorted by (kind, targetId) -- the order every multi-member transition
 * takes them in. Screens like claimMembers (one sorted SELECT … FOR UPDATE). Shared specs: none. */
async function lockTargets(tx: PrismaTx, targets: MemberTarget[]): Promise<void> {
  const idsOf = (kind: ChangeRequestMemberKind) => [...new Set(targets.filter((t) => t.kind === kind).map((t) => t.targetId))].sort();
  const flows = idsOf('flow');
  if (flows.length > 0) await tx.$queryRaw`SELECT id FROM "Flow" WHERE id IN (${Prisma.join(flows)}) ORDER BY id FOR UPDATE`;
  const overviews = idsOf('overview');
  if (overviews.length > 0) await tx.$queryRaw`SELECT id FROM "ProjectOverview" WHERE id IN (${Prisma.join(overviews)}) ORDER BY id FOR UPDATE`;
  const screens = idsOf('screen');
  if (screens.length > 0) await tx.$queryRaw`SELECT id FROM "Screen" WHERE id IN (${Prisma.join(screens)}) ORDER BY id FOR UPDATE`;
}

type Db = PrismaTx | typeof prisma;

/** Distinct screens among the targets: the per-screen work that sizes the transaction timeout. */
const screenCountOf = (targets: { kind: string; targetId: string }[]) => new Set(targets.filter((t) => t.kind === 'screen').map((t) => t.targetId)).size;

/** Every target must exist in the CR's project (no claiming another project's screen). */
async function assertTargetsInProject(tx: Db, projectId: string, targets: MemberTarget[]): Promise<void> {
  const idsOf = (kind: ChangeRequestMemberKind) => [...new Set(targets.filter((t) => t.kind === kind).map((t) => t.targetId))];
  const where = (ids: string[]) => ({ id: { in: ids }, projectId });
  // One at a time: `tx` may be an interactive transaction, which runs one query at a time.
  const counts = [
    await tx.screen.count({ where: where(idsOf('screen')) }),
    await tx.flow.count({ where: where(idsOf('flow')) }),
    await tx.projectOverview.count({ where: where(idsOf('overview')) }),
    await tx.sharedSpec.count({ where: where(idsOf('shared_spec')) }),
  ];
  const wanted = (['screen', 'flow', 'overview', 'shared_spec'] as const).map((k) => idsOf(k).length);
  if (counts.some((c, i) => c !== wanted[i])) throw new BusinessError(NOT_FOUND_ERROR);
}

/** The targets claimMembers will lock: the given ones plus each shared spec's consumer screens. */
async function targetsToLock(tx: Db, targets: MemberTarget[]): Promise<MemberTarget[]> {
  const sharedIds = targets.filter((t) => t.kind === 'shared_spec').map((t) => t.targetId);
  if (sharedIds.length === 0) return targets;
  const specs = await tx.spec.findMany({ where: { sharedSpecId: { in: sharedIds } }, select: { node: { select: { screenId: true } } } });
  return [...targets, ...specs.map((s) => ({ kind: 'screen' as const, targetId: s.node.screenId }))];
}

async function statusOf(tx: PrismaTx, m: { kind: string; targetId: string }): Promise<string | null> {
  if (m.kind === 'screen') return (await tx.screen.findUnique({ where: { id: m.targetId }, select: { status: true } }))?.status ?? null;
  if (m.kind === 'flow') return (await tx.flow.findUnique({ where: { id: m.targetId }, select: { status: true } }))?.status ?? null;
  if (m.kind === 'overview') return (await tx.projectOverview.findUnique({ where: { id: m.targetId }, select: { status: true } }))?.status ?? null;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Read side

/** `withChanged: false` leaves every `changed` false: computing it reads each member's full content. */
async function toDTO(db: PrismaTx | typeof prisma, cr: CrWithMembers, { withChanged = true }: { withChanged?: boolean } = {}): Promise<ChangeRequestDTO> {
  const idsOf = (kind: string) => cr.members.filter((m) => m.kind === kind).map((m) => m.targetId);
  const [screens, flows, overviews, shared] = await Promise.all([
    db.screen.findMany({ where: { id: { in: idsOf('screen') } }, select: { id: true, status: true } }),
    db.flow.findMany({ where: { id: { in: idsOf('flow') } }, select: { id: true, status: true } }),
    db.projectOverview.findMany({ where: { id: { in: idsOf('overview') } }, select: { id: true, status: true } }),
    db.sharedSpec.findMany({ where: { id: { in: idsOf('shared_spec') } }, select: { id: true } }),
  ]);
  const status = new Map<string, string | null>([...screens, ...flows, ...overviews].map((r) => [r.id, r.status]));
  for (const s of shared) status.set(s.id, null);
  const isOpen = withChanged && OPEN.includes(cr.status);
  const members: ChangeRequestMemberDTO[] = [];
  for (const m of cr.members) {
    const exists = status.has(m.targetId);
    members.push({
      id: m.id,
      kind: m.kind as ChangeRequestMemberKind,
      targetId: m.targetId,
      targetCode: m.targetCode,
      targetName: m.targetName,
      isNew: m.isNew,
      pending: m.pending,
      status: status.get(m.targetId) ?? null,
      // A deleted target has changed by definition.
      changed: isOpen && (!exists || (await changedInChangeRequest(db as PrismaTx, m))),
    });
  }
  return {
    id: cr.id,
    code: changeRequestCode(cr.number),
    projectId: cr.projectId,
    title: cr.title,
    reason: cr.reason,
    status: cr.status as ChangeRequestStatus,
    kind: cr.kind,
    members,
  };
}

/** No access check: callers (MCP tool, page) authorize on the project first. */
export async function getChangeRequestCore(crId: string): Promise<ActionResult<ChangeRequestDTO>> {
  try {
    const cr = await loadChangeRequest(prisma, crId);
    if (!cr) throw new ChangeRequestNotFoundError();
    return { success: true, data: await toDTO(prisma, cr) };
  } catch (err) {
    return { success: false, error: errorText(err, 'getChangeRequestCore') };
  }
}

/** Newest first. No access check: callers authorize on the project first. Members' `changed` is
 * computed only with `withChanged` (it reads every member's content); getChangeRequestCore always does. */
export async function listChangeRequestsCore(
  projectId: string,
  status?: ChangeRequestStatus,
  opts: { withChanged?: boolean } = {},
): Promise<ActionResult<ChangeRequestDTO[]>> {
  try {
    const crs = await prisma.changeRequest.findMany({
      where: { projectId, ...(status ? { status } : {}) },
      orderBy: { number: 'desc' },
      include: { members: { orderBy: [{ kind: 'asc' }, { targetId: 'asc' }] } },
    });
    const data: ChangeRequestDTO[] = [];
    for (const cr of crs) data.push(await toDTO(prisma, cr, { withChanged: opts.withChanged ?? false }));
    return { success: true, data };
  } catch (err) {
    return { success: false, error: errorText(err, 'listChangeRequestsCore') };
  }
}

// ---------------------------------------------------------------------------------------------
// Write side: one runner for every action on an existing CR

type MemberRow = ChangeRequestMember;

interface ActionContext {
  tx: PrismaTx;
  actor: SessionUser;
  via: Via;
  cr: CrWithMembers;
  code: string;
  /** Runs one member's review transition on the CR's behalf (stamped with the CR id). */
  transition(member: MemberRow, action: ReviewAction, note: string | null, extra?: { acknowledgeIncomplete?: boolean; skipReadiness?: boolean }): Promise<void>;
  subjectFor(member: MemberRow): ReviewSubject;
  /** The agent gate for an action that may or may not approve a member again (remove): a no-op
   * unless the call passed requireAgentReopenAllowed; then the maintainer AND editor roles and the
   * project's agent-reopen switch, read under the locks. `what` names what needs it. */
  agentReopenGate(what: string): Promise<void>;
  event(action: string, note?: string | null, data?: Prisma.InputJsonValue): Promise<void>;
}

interface ActionPlan {
  action: ChangeRequestAction;
  logContext: string;
  /** Targets to row-lock (before the CR row). Default: every screen/flow/overview member. Also run
   * once before the transaction (unlocked) to size its timeout. */
  lock?(db: Db, cr: CrWithMembers): Promise<MemberTarget[]> | MemberTarget[];
  /** Screen members whose design baselines to stage before the transaction (approve / reopen). */
  stage?(cr: CrWithMembers): string[];
  /** 'body': requireAgentReopenAllowed is not checked up front; the body calls ctx.agentReopenGate
   * when it needs it. Default: checked up front (approve scope / expansion, cancel). */
  agentReopenCheck?: 'body';
  body(ctx: ActionContext): Promise<void>;
}

async function runChangeRequestAction(actor: SessionUser, crId: string, opts: ChangeRequestOptions, plan: ActionPlan): Promise<ActionResult<ChangeRequestDTO>> {
  const via = opts.via ?? 'ui';
  const staged = new Map<string, Map<string, RevisionImage>>();
  const backfills: (() => RecordedRevision[])[] = [];
  let committed = false;
  try {
    const before = await loadChangeRequest(prisma, crId);
    if (!before) throw new ChangeRequestNotFoundError();
    const access = await getProjectAccess(actor, before.projectId);
    if (!access) throw new ChangeRequestNotFoundError();
    assertAllowed(plan.action, access.roles, before);

    const lockSet = (db: Db) => (plan.lock ? plan.lock(db, before) : before.members.filter(isTransitionable).map(targetOf));
    const screenCount = screenCountOf([...before.members, ...(await lockSet(prisma))]);
    for (const screenId of plan.stage?.(before) ?? []) staged.set(screenId, await stageApprovalBaselines(screenId));

    await prisma.$transaction(
      async (tx) => {
        await lockTargets(tx, await lockSet(tx));
        await tx.$queryRaw`SELECT id FROM "ChangeRequest" WHERE id = ${crId} FOR UPDATE`;
        const cr = await loadChangeRequest(tx, crId);
        if (!cr) throw new ChangeRequestNotFoundError();
        if (opts.requireAgentReopenAllowed && plan.agentReopenCheck !== 'body') await assertAgentReopenAllowedInTx(tx, cr.projectId);
        assertAllowed(plan.action, access.roles, cr);
        // What was staged and locked was planned from `before`: a concurrent add/remove or status
        // change (e.g. proposed -> open under a cancel that staged nothing) voids it.
        if (cr.status !== before.status || memberKeys(cr.members) !== memberKeys(before.members)) throw new BusinessError(CHANGED_MEANWHILE);
        // A flow submitted with its CR counts the CR's screens as approved: they are approved with it.
        const approvedTogether = new Set(cr.members.filter((m) => m.kind === 'screen' && !m.pending).map((m) => m.targetId));

        const subjects = new Map<string, ReviewSubject>();
        const subjectFor = (m: MemberRow): ReviewSubject => {
          let subject = subjects.get(m.id);
          if (subject) return subject;
          if (m.kind === 'screen') {
            const s = screenReviewSubject(m.targetId, cr.projectId, { via }, staged.get(m.targetId) ?? new Map());
            backfills.push(s.backfilled);
            subject = s.subject;
          } else if (m.kind === 'flow') {
            subject = flowReviewSubject(m.targetId, cr.projectId, { approvedTogether });
          } else if (m.kind === 'overview') {
            subject = overviewReviewSubject(m.targetId, cr.projectId);
          } else {
            throw new Error(`a ${m.kind} member has no review status`);
          }
          subjects.set(m.id, subject);
          return subject;
        };
        await plan.body({
          tx,
          actor,
          via,
          cr,
          code: changeRequestCode(cr.number),
          subjectFor,
          agentReopenGate: async (what) => {
            if (!opts.requireAgentReopenAllowed) return;
            if (!access.roles.has('maintainer') || !access.roles.has('editor')) {
              throw new BusinessError(`${what}: that needs the maintainer role AND the editor role on this project.`);
            }
            await assertAgentReopenAllowedInTx(tx, cr.projectId);
          },
          transition: async (m, action, note, extra = {}) => {
            await runReviewTransitionInTx(tx, actor, SYSTEM_ROLES, subjectFor(m), action, note, {
              via,
              acknowledgeIncomplete: extra.acknowledgeIncomplete,
              skipReadiness: extra.skipReadiness,
              changeRequest: { changeRequestId: cr.id },
            });
          },
          event: (action, note = null, data) => recordChangeRequestEvents(tx, cr.id, [{ action, note, data, actorId: actor.id, via }]),
        });
      },
      { timeout: timeoutFor(screenCount) },
    );
    committed = true;
  } catch (err) {
    return { success: false, error: errorText(err, plan.logContext) };
  } finally {
    // A failed transaction rolled every backfill back: its staged copies are only removed.
    const images = [...staged.values()].flatMap((m) => [...m.values()]);
    if (images.length > 0) await settleRevisionImages(images, committed ? backfills.flatMap((b) => b()) : []);
  }
  return getChangeRequestCore(crId);
}

/** The project's agent-reopen switch, read under the subject and CR locks (lock order targets ->
 * CR -> Project). NO KEY UPDATE, not SHARE: a reopen in the same transaction may allocate a CR
 * number on this row, and two share-lockers upgrading would deadlock (as in review-core.ts). */
async function assertAgentReopenAllowedInTx(tx: PrismaTx, projectId: string): Promise<void> {
  const project = await tx.$queryRaw<{ allowAgentReopen: boolean }[]>`SELECT "allowAgentReopen" FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
  if (!project[0] || !effectiveAllowAgentReopen({ allowAgentReopen: project[0].allowAgentReopen })) {
    throw new BusinessError(AGENT_REOPEN_REFUSED_MESSAGE);
  }
}

const screenIdsOf = (members: MemberRow[]) => members.filter((m) => m.kind === 'screen').map((m) => m.targetId);
const targetOf = (m: MemberRow): MemberTarget => ({ kind: m.kind as ChangeRequestMemberKind, targetId: m.targetId });

/** Scope approve / expansion approve: every approved member reopens; a draft is left as it is. A
 * target in review is refused when it is claimed (claimMembers); one found here anyway refuses the
 * whole step, naming it. */
async function reopenApproved(ctx: ActionContext, members: MemberRow[], note: string | null): Promise<void> {
  const subjects = members.filter(isTransitionable);
  const statuses = new Map<string, string | null>();
  for (const m of subjects) statuses.set(m.id, await statusOf(ctx.tx, m));
  const inReview = subjects.filter((m) => statuses.get(m.id) === 'review');
  if (inReview.length > 0) {
    throw new BusinessError(`Still in review -- remove it from ${ctx.code} to settle that review first: ${inReview.map(label).join(', ')}`);
  }
  for (const m of subjects) if (statuses.get(m.id) === 'approved') await ctx.transition(m, 'reopen', note);
}

/** An unchanged, reopened member goes back to approved (cancel, remove member): submit + approve on
 * the CR's behalf. The content is the one approved before, so today's readiness rules (which may
 * have moved since, e.g. a new primary language) do not re-gate it. Any refusal names the member. */
async function reapprove(ctx: ActionContext, m: MemberRow): Promise<void> {
  try {
    await ctx.transition(m, 'submit', null, { skipReadiness: true });
    await ctx.transition(m, 'approve', null);
  } catch (err) {
    if (err instanceof SubmitGateError || err instanceof StaleTransitionError || err instanceof BusinessError) {
      throw new BusinessError(`Could not approve ${label(m)} again: ${err.message}`);
    }
    throw err;
  }
}

/** A draft that was approved before: this CR reopened it, so leaving the CR (cancel, remove)
 * approves it again. */
async function wouldReapprove(db: Db, m: { kind: string; targetId: string }): Promise<boolean> {
  if (!isTransitionable(m)) return false;
  return (await statusOf(db as PrismaTx, m)) === 'draft' && (await everApproved(db as PrismaTx, targetOf(m as MemberRow)));
}

/** Whether removing this member would approve it again (unlocked read): the MCP tool gates such a
 * removal like a cancel before calling removeChangeRequestMemberCore, which re-checks under the
 * locks. False for an unknown member. */
export async function memberRemovalReapproves(crId: string, memberId: string): Promise<boolean> {
  const m = await prisma.changeRequestMember.findFirst({ where: { id: memberId, changeRequestId: crId }, select: { kind: true, targetId: true } });
  return !!m && (await wouldReapprove(prisma, m));
}

/** The members approve / reject move. A deleted target (status null) has nothing to move: it is
 * skipped, so the CR can still be completed. */
async function requireAllInReview(ctx: ActionContext): Promise<MemberRow[]> {
  const subjects: MemberRow[] = [];
  const notInReview: MemberRow[] = [];
  for (const m of ctx.cr.members.filter(isTransitionable)) {
    const status = await statusOf(ctx.tx, m);
    if (status === null) continue;
    if (status === 'review') subjects.push(m);
    else notInReview.push(m);
  }
  if (notInReview.length > 0) throw new BusinessError(`Not in review: ${notInReview.map(label).join(', ')}`);
  return subjects;
}

/** The member's target still exists. */
async function targetExists(tx: PrismaTx, m: MemberRow): Promise<boolean> {
  if (m.kind === 'shared_spec') return (await tx.sharedSpec.count({ where: { id: m.targetId } })) > 0;
  return (await statusOf(tx, m)) !== null;
}

// ---------------------------------------------------------------------------------------------
// Actions

export async function createChangeRequestCore(
  actor: SessionUser,
  input: { projectId: string; title: string; reason: string; members: MemberTarget[] },
  opts: ChangeRequestOptions = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  const via = opts.via ?? 'ui';
  try {
    const access = await getProjectAccess(actor, input.projectId);
    if (!access) throw new ProjectNotFoundError();
    assertAllowed('create', access.roles, { number: 0, status: 'proposed' });
    const title = input.title.trim();
    if (!title) throw new BusinessError('A change request needs a title.');
    if (input.members.length === 0) throw new BusinessError('A change request needs at least one member.');
    const reason = input.reason.trim();
    // Sized by what will be claimed (a shared spec's consumers included); recomputed under the locks.
    const screenCount = screenCountOf(await targetsToLock(prisma, input.members));

    const id = await prisma.$transaction(
      async (tx) => {
        await assertTargetsInProject(tx, input.projectId, input.members);
        // Subjects (incl. a shared spec's consumers) before the Project row the number comes from.
        await lockTargets(tx, await targetsToLock(tx, input.members));
        const number = await allocateChangeRequestNumber(tx, input.projectId);
        const cr = await tx.changeRequest.create({
          data: { projectId: input.projectId, number, title, reason, status: 'proposed', kind: 'explicit', createdById: actor.id, createdVia: via },
          select: { id: true },
        });
        await claimMembers(tx, cr.id, input.members, { actorId: actor.id, via, pending: false });
        await recordChangeRequestEvents(tx, cr.id, [{ action: 'created', note: reason || null, actorId: actor.id, via }]);
        return cr.id;
      },
      { timeout: timeoutFor(screenCount) },
    );
    return getChangeRequestCore(id);
  } catch (err) {
    return { success: false, error: errorText(err, 'createChangeRequestCore') };
  }
}

/** Members added while the CR is `open` are pending: a maintainer approves the expansion
 * (approveChangeRequestExpansionCore), which reopens them. `isNew` members are never pending:
 * nothing to reopen, they are approved with the CR. */
export async function addChangeRequestMembersCore(
  actor: SessionUser,
  crId: string,
  members: (MemberTarget & { isNew?: boolean })[],
  opts: ChangeRequestOptions = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  if (members.length === 0) return { success: false, error: 'Nothing to add.' };
  return runChangeRequestAction(actor, crId, opts, {
    action: 'add_members',
    logContext: 'addChangeRequestMembersCore',
    lock: async (tx, cr) => {
      await assertTargetsInProject(tx, cr.projectId, members);
      return targetsToLock(tx, members);
    },
    body: async (ctx) => {
      const pending = ctx.cr.status === 'open';
      const inserted = await claimMembers(ctx.tx, ctx.cr.id, members, { actorId: ctx.actor.id, via: ctx.via, pending });
      if (inserted.length === 0) return;
      await ctx.event('members_added', null, { members: inserted.map((m) => ({ id: m.id, kind: m.kind, targetId: m.targetId, pending: m.pending })) });
    },
  });
}

export async function approveChangeRequestScopeCore(
  actor: SessionUser,
  crId: string,
  note: string | undefined,
  opts: ChangeRequestOptions = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  const trimmed = note?.trim() || null;
  return runChangeRequestAction(actor, crId, opts, {
    action: 'approve_scope',
    logContext: 'approveChangeRequestScopeCore',
    stage: (cr) => screenIdsOf(cr.members),
    body: async (ctx) => {
      await reopenApproved(ctx, ctx.cr.members, trimmed);
      await ctx.tx.changeRequest.update({
        where: { id: ctx.cr.id },
        data: { status: 'open', scopeApprovedById: ctx.actor.id, scopeApprovedAt: new Date() },
      });
      await ctx.event('scope_approved', trimmed);
    },
  });
}

export async function approveChangeRequestExpansionCore(
  actor: SessionUser,
  crId: string,
  memberIds: string[],
  opts: ChangeRequestOptions & { note?: string } = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  if (memberIds.length === 0) return { success: false, error: 'No members to approve.' };
  const note = opts.note?.trim() || null;
  const wanted = new Set(memberIds);
  const chosen = (cr: CrWithMembers) => cr.members.filter((m) => wanted.has(m.id));
  return runChangeRequestAction(actor, crId, opts, {
    action: 'approve_expansion',
    logContext: 'approveChangeRequestExpansionCore',
    lock: (_tx, cr) => chosen(cr).filter(isTransitionable).map(targetOf),
    stage: (cr) => screenIdsOf(chosen(cr)),
    body: async (ctx) => {
      const members = chosen(ctx.cr);
      if (members.length !== wanted.size || members.some((m) => !m.pending)) {
        throw new BusinessError(`Only members waiting for scope approval in ${ctx.code} can be approved.`);
      }
      await reopenApproved(ctx, members, note);
      await ctx.tx.changeRequestMember.updateMany({ where: { id: { in: members.map((m) => m.id) } }, data: { pending: false } });
      await ctx.event('expansion_approved', note, { members: members.map((m) => ({ id: m.id, kind: m.kind, targetId: m.targetId })) });
    },
  });
}

/** Only an unchanged member can leave (nothing of this CR's is left behind on it; for a screen, no
 * design edited in the CR either). A member reopened by this CR is approved again on the way out --
 * for an agent (requireAgentReopenAllowed) only with the maintainer AND editor roles and the
 * project's agent-reopen switch on, like a cancel. */
export async function removeChangeRequestMemberCore(
  actor: SessionUser,
  crId: string,
  memberId: string,
  opts: ChangeRequestOptions = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  const memberOf = (cr: CrWithMembers) => cr.members.find((m) => m.id === memberId);
  return runChangeRequestAction(actor, crId, opts, {
    action: 'remove_member',
    logContext: 'removeChangeRequestMemberCore',
    lock: (_tx, cr) => {
      const m = memberOf(cr);
      return m && isTransitionable(m) ? [targetOf(m)] : [];
    },
    stage: (cr) => {
      const m = memberOf(cr);
      return m?.kind === 'screen' ? [m.targetId] : [];
    },
    agentReopenCheck: 'body',
    body: async (ctx) => {
      const m = memberOf(ctx.cr);
      if (!m) throw new BusinessError(`Not a member of ${ctx.code}.`);
      if (ctx.cr.members.length === 1) {
        throw new BusinessError(`${label(m)} is the only member of ${ctx.code} -- cancel the change request instead.`);
      }
      if (!(await targetExists(ctx.tx, m))) {
        throw new BusinessError(`Cannot remove ${label(m)}: it was deleted while in ${ctx.code}, which counts as a change -- complete ${ctx.code} instead.`);
      }
      if (m.kind === 'screen' && (await designEditedInChangeRequest(ctx.tx, m.targetId, ctx.cr.id))) {
        throw new BusinessError(`Cannot remove ${label(m)}: a design on it was edited in ${ctx.code}, which is reviewed with it -- complete ${ctx.code} instead.`);
      }
      if (await changedSinceBaseline(ctx.tx, m)) {
        throw new BusinessError(`Cannot remove ${label(m)}: it changed since it joined ${ctx.code} -- restore it to its baseline first.`);
      }
      if (await wouldReapprove(ctx.tx, m)) {
        await ctx.agentReopenGate(`Removing ${label(m)} approves it again`);
        await reapprove(ctx, m);
      }
      await ctx.tx.changeRequestMember.delete({ where: { id: m.id } });
      await ctx.event('member_removed', null, { memberId: m.id, kind: m.kind, targetId: m.targetId, targetName: m.targetName });
    },
  });
}

export async function updateChangeRequestTextCore(
  actor: SessionUser,
  crId: string,
  patch: { title?: string; reason?: string },
  opts: ChangeRequestOptions = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  const title = patch.title?.trim();
  const reason = patch.reason?.trim();
  if (title === '') return { success: false, error: 'A change request needs a title.' };
  if (title === undefined && reason === undefined) return { success: false, error: 'Nothing to change.' };
  return runChangeRequestAction(actor, crId, opts, {
    action: 'edit_text',
    logContext: 'updateChangeRequestTextCore',
    lock: () => [],
    body: async (ctx) => {
      const data: { title?: string; reason?: string } = {};
      const diff: Record<string, { from: string; to: string }> = {};
      if (title !== undefined && title !== ctx.cr.title) {
        data.title = title;
        diff.title = { from: ctx.cr.title, to: title };
      }
      if (reason !== undefined && reason !== ctx.cr.reason) {
        data.reason = reason;
        diff.reason = { from: ctx.cr.reason, to: reason };
      }
      if (Object.keys(data).length === 0) return;
      await ctx.tx.changeRequest.update({ where: { id: ctx.cr.id }, data });
      await ctx.event('text_edited', null, diff);
    },
  });
}

/** Every draft member to review, or none: readiness is evaluated for all of them first and one error
 * names every member that is blocked / needs an acknowledgement. */
export async function submitChangeRequestCore(
  actor: SessionUser,
  crId: string,
  opts: ChangeRequestOptions & { acknowledgeIncomplete?: boolean } = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  return runChangeRequestAction(actor, crId, opts, {
    action: 'submit',
    logContext: 'submitChangeRequestCore',
    body: async (ctx) => {
      const pending = ctx.cr.members.filter((m) => m.pending).map(label);
      const drafts: MemberRow[] = [];
      const blocked: string[] = [];
      const needsAck: string[] = [];
      for (const m of ctx.cr.members.filter(isTransitionable)) {
        if (m.pending || (await statusOf(ctx.tx, m)) !== 'draft') continue;
        drafts.push(m);
        const verdict = await ctx.subjectFor(m).readinessVerdict(ctx.tx);
        if (verdict === 'blocked' || verdict === null) blocked.push(label(m));
        else if (verdict === 'needs-ack' && !opts.acknowledgeIncomplete) needsAck.push(label(m));
      }
      // One error for everything in the way: readiness of each draft and pending members.
      if (blocked.length > 0 || needsAck.length > 0 || pending.length > 0) throw new ChangeRequestSubmitError(blocked, needsAck, pending);
      for (const m of drafts) await ctx.transition(m, 'submit', null, { acknowledgeIncomplete: opts.acknowledgeIncomplete });
      await ctx.tx.changeRequest.update({ where: { id: ctx.cr.id }, data: { status: 'in_review' } });
      await ctx.event('submitted');
    },
  });
}

export async function approveChangeRequestCore(actor: SessionUser, crId: string, opts: ChangeRequestOptions = {}): Promise<ActionResult<ChangeRequestDTO>> {
  return runChangeRequestAction(actor, crId, opts, {
    action: 'approve',
    logContext: 'approveChangeRequestCore',
    stage: (cr) => screenIdsOf(cr.members),
    body: async (ctx) => {
      for (const m of await requireAllInReview(ctx)) await ctx.transition(m, 'approve', null);
      await ctx.tx.changeRequest.update({ where: { id: ctx.cr.id }, data: { status: 'approved', closedById: ctx.actor.id, closedAt: new Date() } });
      await releaseMembers(ctx.tx, ctx.cr.id);
      await ctx.event('approved');
    },
  });
}

/** Every member back to draft; `memberNotes` (by member id) overrides the overall note per member. */
export async function rejectChangeRequestCore(
  actor: SessionUser,
  crId: string,
  input: { note: string; memberNotes?: Record<string, string> },
  opts: ChangeRequestOptions = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  const note = input.note?.trim();
  if (!note) return { success: false, error: 'A note is required to reject.' };
  return runChangeRequestAction(actor, crId, opts, {
    action: 'reject',
    logContext: 'rejectChangeRequestCore',
    body: async (ctx) => {
      const memberNotes: Record<string, string> = {};
      for (const m of ctx.cr.members) {
        const own = input.memberNotes?.[m.id]?.trim();
        if (own) memberNotes[m.id] = own;
      }
      for (const m of await requireAllInReview(ctx)) await ctx.transition(m, 'reject', memberNotes[m.id] ?? note);
      await ctx.tx.changeRequest.update({ where: { id: ctx.cr.id }, data: { status: 'open' } });
      await ctx.event('rejected', note, Object.keys(memberNotes).length > 0 ? { memberNotes } : undefined);
    },
  });
}

/** From proposed: release. From open: refused while a member that was approved before (or a shared
 * spec, whose consumers would be re-approved on its edited content) changed -- there is no automatic
 * revert (§7.6); otherwise every reopened member is approved again, then release. `isNew` and
 * never-approved members stay draft, changed or not, like any unapproved screen. */
export async function cancelChangeRequestCore(
  actor: SessionUser,
  crId: string,
  note: string | undefined,
  opts: ChangeRequestOptions = {},
): Promise<ActionResult<ChangeRequestDTO>> {
  const trimmed = note?.trim() || null;
  return runChangeRequestAction(actor, crId, opts, {
    action: 'cancel',
    logContext: 'cancelChangeRequestCore',
    stage: (cr) => (cr.status === 'open' ? screenIdsOf(cr.members) : []),
    body: async (ctx) => {
      if (ctx.cr.status === 'open') {
        const changed: string[] = [];
        for (const m of ctx.cr.members) {
          if (m.isNew) continue;
          // Deleted (its review history went with it): nothing can restore it, so it blocks.
          if (!(await targetExists(ctx.tx, m))) {
            changed.push(label(m));
            continue;
          }
          if (m.kind !== 'shared_spec' && !(await everApproved(ctx.tx, targetOf(m)))) continue;
          if (await changedInChangeRequest(ctx.tx, m)) changed.push(label(m));
        }
        if (changed.length > 0) throw new ChangeRequestHasChangesError(changed);
        for (const m of ctx.cr.members.filter(isTransitionable)) {
          if (await wouldReapprove(ctx.tx, m)) await reapprove(ctx, m);
        }
      }
      await ctx.tx.changeRequest.update({ where: { id: ctx.cr.id }, data: { status: 'cancelled', closedById: ctx.actor.id, closedAt: new Date() } });
      await releaseMembers(ctx.tx, ctx.cr.id);
      await ctx.event('cancelled', trimmed);
    },
  });
}
