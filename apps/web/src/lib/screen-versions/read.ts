// Reads of whole-screen spec versions (2026-11-20 screen versions): a newest-first list with
// per-version change counts, and a single version by number or by time.
import 'server-only';
import { changeRequestCode, diffAgentSpecInputs, type AgentSpecContent } from '@canonspec/shared';
import type { ScreenVersion } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { ensureScreenBaselineInTx } from '@/lib/screen-versions/record';

export type ScreenVersionRow = ScreenVersion;

export interface ScreenVersionSummary {
  number: number;
  createdAt: string;
  updatedAt: string;
  actorName: string | null;
  source: string;
  reason: string | null;
  /** Code of the change request that produced the version (e.g. CR-3); absent for baseline or no CR. */
  changeRequestCode?: string;
  events: { kind: string; at: string; actorName: string | null; note?: string | null }[];
  changes: { itemsAdded: number; itemsRemoved: number; itemsChanged: number; sectionsChanged: number } | null;
}

// Fields of an item that are anchors or design links, not spec content: a version that only
// moved an anchor changes nothing a reader of the spec would see.
const ANCHOR_FIELDS = new Set(['bbox', 'figmaNodeId', 'anchorStatus', 'designId']);

function changeCounts(before: AgentSpecContent, after: AgentSpecContent): NonNullable<ScreenVersionSummary['changes']> {
  const diff = diffAgentSpecInputs(before, after, after.project.primaryLanguage);
  return {
    itemsAdded: diff.items.addedIds.length,
    itemsRemoved: diff.items.removed.length,
    itemsChanged: diff.items.changed.filter((i) => i.fields.some((f) => !ANCHOR_FIELDS.has(f.field))).length,
    sectionsChanged: diff.sections.added.length + diff.sections.removed.length + diff.sections.changed.length,
  };
}

function eventsOf(value: unknown): ScreenVersionSummary['events'] {
  if (!Array.isArray(value)) return [];
  return (value as { kind: string; at: string; actorName?: string | null; note?: string | null }[]).map((e) => ({
    kind: e.kind,
    at: e.at,
    actorName: e.actorName ?? null,
    ...(e.note != null ? { note: e.note } : {}),
  }));
}

/** A screen with no versions gets its baseline, in its own transaction. Reading history is not
 * a spec write, so no editability check: an approved screen gets one too. */
export async function ensureScreenHistory(screenId: string): Promise<void> {
  if ((await prisma.screenVersion.count({ where: { screenId } })) === 0) {
    await prisma.$transaction((tx) => ensureScreenBaselineInTx(tx, screenId));
  }
}

/** Versions newest first (at most `limit`) and the total count. A screen with none gets its
 * baseline first (ensureScreenHistory). */
export async function listScreenVersions(
  screenId: string,
  { limit = 20 }: { limit?: number } = {},
): Promise<{ versions: ScreenVersionSummary[]; total: number }> {
  await ensureScreenHistory(screenId);
  const [total, rows] = await Promise.all([
    prisma.screenVersion.count({ where: { screenId } }),
    // One extra row: the oldest shown version is diffed against the one before it.
    prisma.screenVersion.findMany({ where: { screenId }, orderBy: { number: 'desc' }, take: limit + 1 }),
  ]);
  const crIds = [...new Set(rows.slice(0, limit).flatMap((r) => (r.changeRequestId ? [r.changeRequestId] : [])))];
  const crs = crIds.length
    ? await prisma.changeRequest.findMany({ where: { id: { in: crIds } }, select: { id: true, number: true } })
    : [];
  const crNumber = new Map(crs.map((c) => [c.id, c.number]));
  const versions = rows.slice(0, limit).map((row, i): ScreenVersionSummary => {
    const previous = rows[i + 1];
    return {
      number: row.number,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      actorName: row.actorName,
      source: row.source,
      reason: row.reason,
      ...(row.changeRequestId && crNumber.has(row.changeRequestId)
        ? { changeRequestCode: changeRequestCode(crNumber.get(row.changeRequestId)!) }
        : {}),
      events: eventsOf(row.events),
      changes: previous
        ? changeCounts(previous.data as unknown as AgentSpecContent, row.data as unknown as AgentSpecContent)
        : null,
    };
  });
  return { versions, total };
}

/** One version by number, or the latest one at or before a time. */
export async function getScreenVersion(
  screenId: string,
  by: { number: number } | { at: Date },
): Promise<{ version: ScreenVersionRow } | { error: 'not_found' | 'before_history'; earliest?: string }> {
  if ('number' in by) {
    const version = await prisma.screenVersion.findUnique({ where: { screenId_number: { screenId, number: by.number } } });
    return version ? { version } : { error: 'not_found' };
  }
  const version = await prisma.screenVersion.findFirst({
    where: { screenId, createdAt: { lte: by.at } },
    orderBy: { number: 'desc' },
  });
  if (version) return { version };
  const first = await prisma.screenVersion.findFirst({ where: { screenId }, orderBy: { number: 'asc' } });
  return first ? { error: 'before_history', earliest: first.createdAt.toISOString() } : { error: 'not_found' };
}
