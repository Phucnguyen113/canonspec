// Whole-screen spec versions (2026-11-20 screen versions). Every spec write wraps its changes in
// `withScreenVersions`: the screen's first write lazily stores a `baseline` version of the
// state before it, and the write itself lands as a new version -- or folds into the latest one
// when the same actor writes again from the same source, with no new reason, within
// VERSION_MERGE_MS, and no status event has closed it. Everything runs on the caller's
// transaction under the Screen row lock, so concurrent writers number versions one after the
// other and only one of them ever writes the baseline.
import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import type { PrismaTx } from '@/lib/prisma';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { snapshotContentOf } from '@/lib/agent-spec/snapshots';
import { specContentFingerprint } from '@/lib/agent-spec/content-fingerprint';
import { viaOf } from '@/lib/realtime/publish';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';

export const VERSION_MERGE_MS = 600_000;
const REASON_MAX = 500;

export type VersionSource = 'web' | 'mcp' | 'excel' | 'shared' | 'import' | 'rewrite';

export interface VersionContext {
  actorId: string | null;
  source: VersionSource;
  reason?: string | null;
  now?: Date;
}

export type ScreenStatusEventKind = 'submitted' | 'approved' | 'reopened' | 'rejected';

export interface ScreenStatusEvent {
  kind: ScreenStatusEventKind;
  actorId: string | null;
  note?: string | null;
  now?: Date;
}

/** What a write core's options say about its caller (see viaOf): the agent API is `mcp`, every
 * other call is the web app. Excel import, spec folder import and shared-spec fan-out set their source themselves. */
export function versionSourceOf(options: { expectedFingerprint?: string; machineWrite?: boolean; via?: 'ui' | 'agent' }): VersionSource {
  return viaOf(options) === 'agent' ? 'mcp' : 'web';
}

/** The version context of a write core call: its actor, `versionSourceOf(options)` and the
 * caller's `versionReason`. */
export function versionContextOf(
  actorId: string,
  options: { expectedFingerprint?: string; machineWrite?: boolean; via?: 'ui' | 'agent'; versionReason?: string | null },
): VersionContext {
  return { actorId, source: versionSourceOf(options), reason: options.versionReason ?? null };
}

/** One entry of ScreenVersion.events as stored (jsonb). */
interface StoredStatusEvent {
  kind: ScreenStatusEventKind;
  at: string;
  actorId: string | null;
  actorName: string | null;
  note?: string;
}

// MCP validates the length before it gets here; this guards every other caller.
function checkReason(reason: string | null | undefined): void {
  if (reason != null && reason.length > REASON_MAX) throw new Error(`reason must be at most ${REASON_MAX} characters`);
}

/** Locks the Screen row for the rest of the transaction; false when the screen does not exist. */
async function lockScreenRow(tx: PrismaTx, screenId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Screen" WHERE id = ${screenId} FOR UPDATE`;
  return rows.length > 0;
}

/** The screen's current spec content and its fingerprint, or null when the screen is gone. */
async function currentContent(tx: PrismaTx, screenId: string): Promise<{ data: Prisma.InputJsonValue; fingerprint: string } | null> {
  const input = await buildAgentSpecInput(screenId, tx);
  if (!input) return null;
  const content = snapshotContentOf(input);
  return { data: content as unknown as Prisma.InputJsonValue, fingerprint: specContentFingerprint(content) };
}

/** Display name kept on the row so history still reads after the user is deleted. */
async function actorNameOf(tx: PrismaTx, actorId: string | null): Promise<string | null> {
  if (!actorId) return null;
  const user = await tx.user.findUnique({ where: { id: actorId }, select: { name: true, githubLogin: true } });
  return user?.name ?? user?.githubLogin ?? null;
}

function latestVersion(tx: PrismaTx, screenId: string) {
  return tx.screenVersion.findFirst({ where: { screenId }, orderBy: { number: 'desc' } });
}

/** Takes the screen's next version number. Never reuses one: a version deleted by an undo
 * keeps its number taken (Screen.lastVersionNumber). Call under the Screen row lock. */
async function takeVersionNumber(tx: PrismaTx, screenId: string, latestNumber: number): Promise<number> {
  const screen = await tx.screen.findUniqueOrThrow({ where: { id: screenId }, select: { lastVersionNumber: true } });
  const number = Math.max(screen.lastVersionNumber, latestNumber) + 1;
  await tx.screen.update({ where: { id: screenId }, data: { lastVersionNumber: number } });
  return number;
}

/** A screen with no versions gets version 1 (`baseline`) from its current state. Call before
 * the write changes anything. No-op for an unknown screen or one that already has versions.
 * `now` is the triggering write's time (app clock, like every other version), so createdAt
 * rises with number even when the caller injects a time. */
export async function ensureScreenBaselineInTx(tx: PrismaTx, screenId: string, now: Date = new Date()): Promise<void> {
  if (!(await lockScreenRow(tx, screenId))) return;
  if (await tx.screenVersion.findFirst({ where: { screenId }, select: { id: true } })) return;
  const current = await currentContent(tx, screenId);
  if (!current) return;
  const number = await takeVersionNumber(tx, screenId, 0);
  await tx.screenVersion.create({
    data: {
      screenId,
      number,
      data: current.data,
      fingerprint: current.fingerprint,
      startedFromFingerprint: null,
      actorId: null,
      actorName: null,
      source: 'baseline',
      reason: 'baseline',
      changeRequestId: null, // pre-CR content
      createdAt: now,
      updatedAt: now,
    },
  });
}

/** Records the screen's current spec as a version after a write. Null when the screen is
 * unknown, its spec equals the latest version, or the write undid the open latest version
 * (that version is deleted); `merged` when it folded into the latest one. A screen with no
 * versions (created in this transaction) gets version 1 from this write. */
export async function recordScreenVersionInTx(
  tx: PrismaTx,
  screenId: string,
  ctx: VersionContext,
): Promise<{ number: number; merged: boolean } | null> {
  checkReason(ctx.reason);
  if (!(await lockScreenRow(tx, screenId))) return null;
  const current = await currentContent(tx, screenId);
  if (!current) return null;
  const now = ctx.now ?? new Date();
  const latest = await latestVersion(tx, screenId);

  if (latest && latest.fingerprint === current.fingerprint) return null;
  // Resolved once: the fold check and a new row's stamp must agree.
  const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screenId });

  const mergeable =
    latest !== null &&
    latest.source === ctx.source &&
    latest.actorId === ctx.actorId &&
    (ctx.reason == null || ctx.reason === latest.reason) &&
    now.getTime() - latest.updatedAt.getTime() < VERSION_MERGE_MS &&
    latest.closedAt === null &&
    // A screen can join a CR without a status event: edits then start a version of their own.
    latest.changeRequestId === changeRequestId;
  if (latest && mergeable) {
    // The write undid everything this open version changed (A -> B -> A): a version that
    // changes nothing is noise, so drop it. Safe: a mergeable version has no events and
    // nothing newer.
    if (current.fingerprint === latest.startedFromFingerprint) {
      await tx.screenVersion.delete({ where: { id: latest.id } });
      return null;
    }
    // Keeps reason and startedFromFingerprint: the version still starts where it started.
    await tx.screenVersion.update({
      where: { id: latest.id },
      data: { data: current.data, fingerprint: current.fingerprint, updatedAt: now },
    });
    return { number: latest.number, merged: true };
  }

  const number = await takeVersionNumber(tx, screenId, latest?.number ?? 0);
  await tx.screenVersion.create({
    data: {
      screenId,
      number,
      data: current.data,
      fingerprint: current.fingerprint,
      startedFromFingerprint: latest?.fingerprint ?? null,
      actorId: ctx.actorId,
      actorName: await actorNameOf(tx, ctx.actorId),
      source: ctx.source,
      reason: ctx.reason ?? null,
      changeRequestId,
      createdAt: now,
      updatedAt: now,
    },
  });
  return { number, merged: false };
}

/** Appends a status change (submit/approve/reopen/reject) to the latest version and closes it,
 * so the next write starts a new version. Creates the baseline first when there is none. */
export async function recordScreenStatusEventInTx(tx: PrismaTx, screenId: string, event: ScreenStatusEvent): Promise<void> {
  const now = event.now ?? new Date();
  await ensureScreenBaselineInTx(tx, screenId, now);
  const latest = await latestVersion(tx, screenId);
  if (!latest) return;
  const entry: StoredStatusEvent = {
    kind: event.kind,
    at: now.toISOString(),
    actorId: event.actorId,
    actorName: await actorNameOf(tx, event.actorId),
    ...(event.note != null ? { note: event.note } : {}),
  };
  const events = Array.isArray(latest.events) ? (latest.events as unknown as StoredStatusEvent[]) : [];
  await tx.screenVersion.update({
    where: { id: latest.id },
    data: {
      events: [...events, entry] as unknown as Prisma.InputJsonValue,
      closedAt: latest.closedAt ?? now,
    },
  });
}

/** Runs a spec write and versions every screen it touches: baselines before `fn`, versions
 * after. Screens are locked in sorted id order, so two writers never deadlock. Pass a function
 * as `ctx` to give fan-out screens (e.g. a shared rule's copies) their own source. */
export async function withScreenVersions<T>(
  tx: PrismaTx,
  screenIds: string[],
  ctx: VersionContext | ((screenId: string) => VersionContext),
  fn: () => Promise<T>,
): Promise<T> {
  const ids = [...new Set(screenIds)].sort();
  const contextOf = typeof ctx === 'function' ? ctx : () => ctx;
  const contexts = new Map(ids.map((id) => [id, contextOf(id)]));
  for (const c of contexts.values()) checkReason(c.reason);
  for (const id of ids) await ensureScreenBaselineInTx(tx, id, contexts.get(id)!.now);
  const result = await fn();
  for (const id of ids) await recordScreenVersionInTx(tx, id, contexts.get(id)!);
  return result;
}
