// Member baselines for change requests: a content key (sha256 of stable JSON) taken when a
// target joins a CR, compared later to tell whether it changed since.
import 'server-only';
import { createHash } from 'node:crypto';
import type { ChangeRequestMemberKind } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { recordScreenSnapshot, snapshotContentOf } from '@/lib/agent-spec/snapshots';
import { BusinessError } from '@/lib/spec-write/errors';

/** An approved screen points at its pinned snapshot (the approved version, spec §7.1). Any other
 * screen keeps its content inline, like flows: a pinned row means "approved version" to
 * diff_screen_spec (sinceApproved / hasApproval), so a draft is never pinned here. */
export type MemberBaseline =
  | { kind: 'screen'; contentKey: string; snapshotId: string }
  | { kind: ChangeRequestMemberKind; contentKey: string; content: unknown };

// No stable stringify is exported from packages/shared, so sorted-keys JSON lives here.
function stable(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const rec = value as Record<string, unknown>;
  return `{${Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(rec[k])}`)
    .join(',')}}`;
}

const keyOf = (content: unknown) => createHash('sha256').update(stable(content)).digest('hex');

/** null when the screen no longer exists. */
async function screenContent(tx: PrismaTx, screenId: string) {
  const input = await buildAgentSpecInput(screenId, tx);
  if (!input) return null;
  const content = snapshotContentOf(input);
  const { status: _status, ...screen } = content.screen as typeof content.screen & { status?: unknown };
  return { input, content: { ...content, screen } };
}

/** null when the target no longer exists. */
async function narrativeContent(tx: PrismaTx, kind: 'flow' | 'overview' | 'shared_spec', targetId: string) {
  if (kind === 'flow') {
    const flow = await tx.flow.findUnique({
      where: { id: targetId },
      include: { steps: { orderBy: [{ order: 'asc' }, { id: 'asc' }], include: { actors: true } } },
    });
    if (!flow) return null;
    return {
      name: flow.name,
      purpose: flow.purpose,
      steps: flow.steps.map((s) => ({
        order: s.order,
        screenId: s.screenId,
        designId: s.designId,
        title: s.title,
        note: s.note,
        actorIds: s.actors.map((a) => a.actorId).sort(),
      })),
    };
  }
  if (kind === 'overview') {
    const ov = await tx.projectOverview.findUnique({
      where: { id: targetId },
      include: { actors: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
    if (!ov) return null;
    return { body: ov.body, actors: ov.actors.map((a) => ({ name: a.name, order: a.order })) };
  }
  const spec = await tx.sharedSpec.findUnique({ where: { id: targetId } });
  if (!spec) return null;
  return { name: spec.name, logic: spec.logic };
}

/** The target's content key now; null when the target no longer exists. */
export async function contentKeyFor(tx: PrismaTx, kind: ChangeRequestMemberKind, targetId: string): Promise<string | null> {
  if (kind === 'screen') {
    const screen = await screenContent(tx, targetId);
    return screen ? keyOf(screen.content) : null;
  }
  const content = await narrativeContent(tx, kind, targetId);
  return content === null ? null : keyOf(content);
}

const gone = (kind: ChangeRequestMemberKind) => new BusinessError(`This ${kind.replace('_', ' ')} no longer exists.`);

export async function captureBaseline(tx: PrismaTx, kind: ChangeRequestMemberKind, targetId: string): Promise<MemberBaseline> {
  if (kind === 'screen') {
    const screen = await screenContent(tx, targetId);
    if (!screen) throw gone(kind);
    const { input, content } = screen;
    if (input.screen.status !== 'approved') return { kind, contentKey: keyOf(content), content };
    // Approved: the current content IS the approved version; make sure it is pinned.
    await recordScreenSnapshot(tx, input, { pinned: true });
    const snap = await tx.screenSnapshot.findUniqueOrThrow({
      where: { screenId_fingerprint: { screenId: targetId, fingerprint: input.contentFingerprint } },
    });
    return { kind, contentKey: keyOf(content), snapshotId: snap.id };
  }
  const content = await narrativeContent(tx, kind, targetId);
  if (content === null) throw gone(kind);
  return { kind, contentKey: keyOf(content), content };
}

/** True when the target differs from its baseline -- also when the baseline is unknown or the
 * target was deleted: either way nothing shows the content is still what it was. */
export async function changedSinceBaseline(
  tx: PrismaTx,
  member: { kind: string; targetId: string; baseline: unknown },
): Promise<boolean> {
  const baseline = member.baseline as { contentKey?: string } | null;
  // Unknown baseline (rollout-backfilled members) = treat as changed, so unreviewed content is never re-approved.
  if (!baseline?.contentKey) return true;
  const now = await contentKeyFor(tx, member.kind as ChangeRequestMemberKind, member.targetId);
  return now === null || now !== baseline.contentKey;
}

/** What cancel and remove go by (and the `changed` a CR shows): changedSinceBaseline, plus -- for a
 * screen -- any design revision stamped with this change request. Design edits are reviewed with
 * the CR, never approved again unseen, even when they were reverted since. */
export async function changedInChangeRequest(
  tx: PrismaTx,
  member: { kind: string; targetId: string; baseline: unknown; changeRequestId: string },
): Promise<boolean> {
  if (member.kind === 'screen' && (await designEditedInChangeRequest(tx, member.targetId, member.changeRequestId))) return true;
  return changedSinceBaseline(tx, member);
}

/** A design revision on the screen is stamped with the change request. */
export async function designEditedInChangeRequest(tx: PrismaTx, screenId: string, changeRequestId: string): Promise<boolean> {
  return (await tx.designRevision.count({ where: { screenId, changeRequestId } })) > 0;
}
