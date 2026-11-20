// Member baselines for change requests: a content key (sha256 of stable JSON) taken when a
// target joins a CR, compared later to tell whether it changed since.
import 'server-only';
import { createHash } from 'node:crypto';
import type { ChangeRequestMemberKind } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { recordScreenSnapshot, snapshotContentOf } from '@/lib/agent-spec/snapshots';

export type MemberBaseline =
  | { kind: 'screen'; contentKey: string; snapshotId: string }
  | { kind: 'flow' | 'overview' | 'shared_spec'; contentKey: string; content: unknown };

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

async function screenContent(tx: PrismaTx, screenId: string) {
  const input = await buildAgentSpecInput(screenId, tx);
  if (!input) throw new Error(`screen ${screenId} not found`);
  const content = snapshotContentOf(input);
  const { status: _status, ...screen } = content.screen as typeof content.screen & { status?: unknown };
  return { input, content: { ...content, screen } };
}

async function narrativeContent(tx: PrismaTx, kind: 'flow' | 'overview' | 'shared_spec', targetId: string) {
  if (kind === 'flow') {
    const flow = await tx.flow.findUniqueOrThrow({
      where: { id: targetId },
      include: { steps: { orderBy: [{ order: 'asc' }, { id: 'asc' }], include: { actors: true } } },
    });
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
    const ov = await tx.projectOverview.findUniqueOrThrow({
      where: { id: targetId },
      include: { actors: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
    return { body: ov.body, actors: ov.actors.map((a) => ({ name: a.name, order: a.order })) };
  }
  const spec = await tx.sharedSpec.findUniqueOrThrow({ where: { id: targetId } });
  return { name: spec.name, logic: spec.logic };
}

export async function contentKeyFor(tx: PrismaTx, kind: ChangeRequestMemberKind, targetId: string): Promise<string> {
  if (kind === 'screen') return keyOf((await screenContent(tx, targetId)).content);
  return keyOf(await narrativeContent(tx, kind, targetId));
}

export async function captureBaseline(tx: PrismaTx, kind: ChangeRequestMemberKind, targetId: string): Promise<MemberBaseline> {
  if (kind === 'screen') {
    const { input, content } = await screenContent(tx, targetId);
    await recordScreenSnapshot(tx, input, { pinned: true });
    const snap = await tx.screenSnapshot.findUniqueOrThrow({
      where: { screenId_fingerprint: { screenId: targetId, fingerprint: input.contentFingerprint } },
    });
    return { kind, contentKey: keyOf(content), snapshotId: snap.id };
  }
  const content = await narrativeContent(tx, kind, targetId);
  return { kind, contentKey: keyOf(content), content };
}

export async function changedSinceBaseline(
  tx: PrismaTx,
  member: { kind: string; targetId: string; baseline: unknown },
): Promise<boolean> {
  const baseline = member.baseline as { contentKey?: string } | null;
  // Unknown baseline (rollout-backfilled members) = treat as changed, so unreviewed content is never re-approved.
  if (!baseline?.contentKey) return true;
  return (await contentKeyFor(tx, member.kind as ChangeRequestMemberKind, member.targetId)) !== baseline.contentKey;
}
