// Read core for acceptance criteria: list, summary, per-node counts. No permission checks
// here -- the caller authorizes. Rules for coverage are the screen's included screen-scoped
// Nodes (uncoveredRules enforces scope/include).
import 'server-only';
import { prisma } from '@/lib/prisma';
import { acCodeLabel, itemCodeLabel, stripMarkdown, stripRefMarkdown, uncoveredRules, type LocMap } from '@canonspec/shared';
import { toDTO, withTargets, type AcDTO } from './ac-write-core';

type RuleRef = { id: string; code: string; name: LocMap };
export type AcListResult = {
  fixture: { body: string; updatedAt: string } | null;
  /** `specChangedAt`: when the spec of an item this criterion checks last changed, if that is after
   * the criterion's own last edit -- the criterion may no longer match the spec. null otherwise. */
  items: (AcDTO & { targets: RuleRef[]; specChangedAt: string | null })[];
  uncoveredRules: RuleRef[];
  lastEditedAt: string | null;
};

const nodeSelect = { id: true, badgeNumber: true, ruleNumber: true, externalKey: true, specScope: true, include: true, itemName: true } as const;
type NodeRow = { id: string; badgeNumber: number; ruleNumber: number | null; externalKey: string | null; specScope: string; include: boolean; itemName: unknown };

const ref = (n: NodeRow): RuleRef => ({
  id: n.id,
  code: itemCodeLabel({ specScope: n.specScope, badge: n.badgeNumber, ruleNumber: n.ruleNumber, externalKey: n.externalKey }),
  name: n.itemName as LocMap,
});

/** Latest spec revision time per item of the screen. */
export async function lastSpecChange(screenId: string): Promise<Map<string, Date>> {
  const rows = await prisma.specRevision.groupBy({ by: ['nodeId'], where: { node: { screenId } }, _max: { createdAt: true } });
  return new Map(rows.flatMap((r) => (r._max.createdAt ? [[r.nodeId, r._max.createdAt] as const] : [])));
}

/** When a target's spec changed after the criterion was last edited, else null. */
export function specChangedAfter(acUpdatedAt: Date, targetIds: string[], lastChange: Map<string, Date>): Date | null {
  let latest: Date | null = null;
  for (const id of targetIds) {
    const at = lastChange.get(id);
    if (at && at > acUpdatedAt && (!latest || at > latest)) latest = at;
  }
  return latest;
}

/** True when the criterion itself, or the spec of an item it checks, changed on a day after its last
 * test run: the recorded result was for something that no longer exists, so the case is run again.
 * A test date is a calendar day with no time, so a change on the test day itself is not counted --
 * it may have come before the run. No result, or a result with no date → false. */
export function needsRetest(lastTestedAt: Date | null, acUpdatedAt: Date, targetIds: string[], lastChange: Map<string, Date>): boolean {
  if (!lastTestedAt) return false;
  const dayAfter = new Date(lastTestedAt.getFullYear(), lastTestedAt.getMonth(), lastTestedAt.getDate() + 1);
  if (acUpdatedAt >= dayAfter) return true;
  return targetIds.some((id) => {
    const at = lastChange.get(id);
    return at !== undefined && at >= dayAfter;
  });
}

/** Codes of the screen's criteria whose targets' spec changed after them. */
export async function staleAcCodes(screenId: string): Promise<{ id: string; code: string }[]> {
  const [acs, lastChange] = await Promise.all([
    prisma.acceptanceCriterion.findMany({ where: { screenId }, select: { id: true, number: true, externalKey: true, updatedAt: true, targets: { select: { nodeId: true } } }, orderBy: { number: 'asc' } }),
    lastSpecChange(screenId),
  ]);
  return acs
    .filter((a) => specChangedAfter(a.updatedAt, a.targets.map((t) => t.nodeId), lastChange))
    .map((a) => ({ id: a.id, code: acCodeLabel(a) }));
}

async function uncovered(screenId: string): Promise<RuleRef[]> {
  const [nodes, targeted] = await Promise.all([
    prisma.node.findMany({ where: { screenId, specScope: 'screen', include: true }, select: nodeSelect, orderBy: [{ ruleNumber: 'asc' }, { badgeNumber: 'asc' }] }),
    prisma.acceptanceCriterionTarget.findMany({ where: { ac: { screenId } }, select: { nodeId: true } }),
  ]);
  return uncoveredRules(nodes, new Set(targeted.map((t) => t.nodeId))).map(ref);
}

// Section order, then `order`, then number; ACs without (or with a deleted) section last.
function sortAc<T extends { sectionId: string | null; order: number; number: number }>(rows: T[], sections: { id: string }[]): T[] {
  const rank = new Map(sections.map((s, i) => [s.id, i]));
  const key = (sid: string | null) => (sid && rank.has(sid) ? rank.get(sid)! : Number.MAX_SAFE_INTEGER);
  return [...rows].sort((a, b) => key(a.sectionId) - key(b.sectionId) || a.order - b.order || a.number - b.number);
}

export async function listAcCore(
  screenId: string,
  filter?: { nodeId?: string; status?: 'suggested' | 'confirmed' },
): Promise<AcListResult> {
  const [rows, sections, fixture, nodes, unc, lastChange] = await Promise.all([
    prisma.acceptanceCriterion.findMany({
      where: {
        screenId,
        ...(filter?.status ? { status: filter.status } : {}),
        ...(filter?.nodeId ? { targets: { some: { nodeId: filter.nodeId } } } : {}),
      },
      include: withTargets,
    }),
    prisma.section.findMany({ where: { screenId }, select: { id: true, order: true }, orderBy: [{ order: 'asc' }, { id: 'asc' }] }),
    prisma.screenFixture.findUnique({ where: { screenId } }),
    prisma.node.findMany({ where: { screenId }, select: nodeSelect }),
    uncovered(screenId),
    lastSpecChange(screenId),
  ]);
  const sorted = sortAc(rows, sections);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const items = sorted.map((r) => ({
    ...toDTO(r),
    targets: r.targets.flatMap((t) => (byId.has(t.nodeId) ? [ref(byId.get(t.nodeId)!)] : [])),
    specChangedAt: specChangedAfter(r.updatedAt, r.targets.map((t) => t.nodeId), lastChange)?.toISOString() ?? null,
  }));
  const stamps = [fixture?.updatedAt, ...rows.map((r) => r.updatedAt)].filter((d): d is Date => !!d);
  // lastEditedAt covers the whole screen, not the filtered subset.
  const all = filter ? await prisma.acceptanceCriterion.aggregate({ where: { screenId }, _max: { updatedAt: true } }) : null;
  const maxMs = Math.max(0, ...stamps.map((d) => d.getTime()), all?._max.updatedAt?.getTime() ?? 0);
  return {
    fixture: fixture ? { body: fixture.body, updatedAt: fixture.updatedAt.toISOString() } : null,
    items,
    uncoveredRules: unc,
    lastEditedAt: maxMs > 0 ? new Date(maxMs).toISOString() : null,
  };
}

export async function acSummaryForScreen(
  screenId: string,
): Promise<{ total: number; suggested: number; uncoveredRules: RuleRef[]; failing: { id: string; code: string }[]; stale: { id: string; code: string }[] }> {
  const [total, suggested, unc, failing, stale] = await Promise.all([
    prisma.acceptanceCriterion.count({ where: { screenId } }),
    prisma.acceptanceCriterion.count({ where: { screenId, status: 'suggested' } }),
    uncovered(screenId),
    prisma.acceptanceCriterion.findMany({ where: { screenId, lastResult: 'ng' }, select: { id: true, number: true, externalKey: true }, orderBy: { number: 'asc' } }),
    staleAcCodes(screenId),
  ]);
  return { total, suggested, uncoveredRules: unc, failing: failing.map((a) => ({ id: a.id, code: acCodeLabel(a) })), stale };
}

export async function acCountsByNode(screenId: string): Promise<Map<string, number>> {
  const rows = await prisma.acceptanceCriterionTarget.groupBy({ by: ['nodeId'], where: { ac: { screenId } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.nodeId, r._count._all]));
}

const PREVIEW_THEN_MAX = 80;
const truncate = (s: string) => {
  const cps = [...s];
  return cps.length > PREVIEW_THEN_MAX ? `${cps.slice(0, PREVIEW_THEN_MAX).join('')}…` : s;
};

/** Spec Markdown on one line: its marks dropped, its lines (list items, table rows) joined by ` · `. */
const oneLine = (markdown: string) =>
  stripMarkdown(stripRefMarkdown(markdown))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' · ');

/** First `limit` ACs per target node, in the AC tab's order; nodes without AC have no key. */
export async function acPreviewByNode(screenId: string, limit = 5): Promise<Map<string, { code: string; then: string }[]>> {
  const [rows, sections] = await Promise.all([
    prisma.acceptanceCriterion.findMany({ where: { screenId }, include: withTargets }),
    prisma.section.findMany({ where: { screenId }, select: { id: true, order: true }, orderBy: [{ order: 'asc' }, { id: 'asc' }] }),
  ]);
  const out = new Map<string, { code: string; then: string }[]>();
  for (const r of sortAc(rows, sections)) {
    const entry = { code: acCodeLabel(r), then: truncate(oneLine(r.then)) };
    for (const t of r.targets) {
      const list = out.get(t.nodeId) ?? [];
      if (list.length < limit) out.set(t.nodeId, [...list, entry]);
    }
  }
  return out;
}
