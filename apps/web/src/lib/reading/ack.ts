// Acknowledging a source change (design 2026-12-22-spec-rewrite §5.4, §11): when a changed piece
// does not change what the reading text says (a typo fixed, the same meaning reworded), the agent or
// a person confirms the element's links instead of rewriting it. The links move to the piece's
// current text, the element is current again, and each confirmed link leaves a `SourceAck` with the
// note. An agent may do this on its own; its acks wait until a person marks them reviewed. Runs
// inside the caller's transaction.
import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import type { PrismaTx } from '@/lib/prisma';
import { lockScreen } from '@/lib/screen-editable';
import { linkColumn } from '@/lib/source/links';
import { lockProjectSource } from '@/lib/source/project-lock';
import { BusinessError } from '@/lib/spec-write/errors';
import { resolveElements, screenAckWhere, screenOf, type ElementKey } from './element-keys';
import { isOwningLink, newestFinishedSync } from './status';
import { NO_SYNC_ERROR } from './write-screen';

export const ACK_NOTE_MIN = 10;
export const ACK_NOTE_ERROR = 'Say in the note why the source change does not affect the text (at least 10 characters).';
/** `toHash` of an ack on a piece removed from the file. */
export const REMOVED_HASH = '';

export type AckInput = {
  projectId: string;
  /** The screen id; omit for the project's elements (and its dropped pieces). */
  screen?: string;
  elements?: ElementKey[];
  /** Piece keys whose `dropped` link is stale, in the screen's scope (the project's without `screen`). */
  dropped?: string[];
  note: string;
  via: 'agent' | 'ui';
};
export type AckResult = {
  /** One per confirmed link: the element as the call named it (`dropped` and the piece key for a dropped piece), and the piece. */
  acknowledged: { kind: string; key: string; piece: string }[];
  ackIds: string[];
};

type Piece = { id: string; key: string; hash: string; removedInSyncId: string | null };
const isStale = (l: { hashAtWrite: string | null }, p: Piece) => p.removedInSyncId !== null || l.hashAtWrite !== p.hash;

export async function ackSourceChange(tx: PrismaTx, actor: SessionUser, input: AckInput): Promise<AckResult> {
  const { projectId, elements = [], dropped = [], via } = input;
  const note = input.note.trim();
  if (note.length < ACK_NOTE_MIN) throw new BusinessError(ACK_NOTE_ERROR);
  if (!elements.length && !dropped.length) throw new BusinessError('nothing to acknowledge: give elements or dropped');
  if (new Set(dropped).size !== dropped.length) throw new BusinessError('dropped: a piece is listed twice');
  // The project's elements and dropped pieces: the project import's lock, so it cannot write an old hash back over the ack.
  if (input.screen === undefined) await lockProjectSource(tx, projectId);
  const sync = await newestFinishedSync(tx, projectId);
  if (!sync) throw new BusinessError(NO_SYNC_ERROR);
  const screen = input.screen === undefined ? null : await screenOf(tx, projectId, input.screen);
  const resolved = await resolveElements(tx, projectId, screen, elements);
  // A screen import holds this row lock while it settles links from a snapshot it read under the
  // lock; without it, an import running alongside could write a link's old hash back over the ack.
  // Only the lock: an ack changes no content, so an approved screen is acknowledged too.
  const screenIds = [...new Set([...(screen ? [screen.id] : []), ...resolved.flatMap((el) => (el.screenDbId ? [el.screenDbId] : []))])].sort();
  for (const id of screenIds) await lockScreen(tx, id);

  const out: AckResult = { acknowledged: [], ackIds: [] };
  const record = async (data: Omit<Prisma.SourceAckUncheckedCreateInput, 'projectId' | 'syncId' | 'note' | 'actorId' | 'via'>) => {
    const row = await tx.sourceAck.create({ data: { ...data, projectId, syncId: sync.id, note, actorId: actor.id, via }, select: { id: true } });
    out.ackIds.push(row.id);
  };

  for (const el of resolved) {
    const column = linkColumn(el.ref.kind);
    const links = await tx.sourceLink.findMany({
      where: { [column]: el.ref.id },
      select: { id: true, mode: true, note: true, hashAtWrite: true, piece: { select: { id: true, key: true, hash: true, removedInSyncId: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const stale = links.filter((l) => l.mode === 'rewritten' && l.piece && isStale(l, l.piece));
    if (!stale.length) throw new BusinessError(`${el.kind} ${el.key} is not stale`);
    const removed = stale.filter((l) => l.piece!.removedInSyncId !== null).map((l) => l.id);
    for (const l of stale) {
      const piece = l.piece!;
      if (piece.removedInSyncId === null) await tx.sourceLink.update({ where: { id: l.id }, data: { hashAtWrite: piece.hash, syncId: sync.id } });
      await record({
        elementKind: el.kind,
        elementId: el.ref.id,
        elementKey: el.storedKey,
        pieceKey: piece.key,
        fromHash: l.hashAtWrite,
        toHash: piece.removedInSyncId === null ? piece.hash : REMOVED_HASH,
      });
      out.acknowledged.push({ kind: el.kind, key: el.key, piece: piece.key });
    }
    if (removed.length) {
      await tx.sourceLink.deleteMany({ where: { id: { in: removed } } });
      // The element stays the reading layer's: with no owning link left, an import would take it back.
      const gone = new Set(removed);
      if (!links.some((l) => !gone.has(l.id) && isOwningLink(l))) {
        await tx.sourceLink.create({ data: { projectId, pieceId: null, mode: 'added', hashAtWrite: null, note, syncId: sync.id, [column]: el.ref.id } });
      }
    }
  }

  const scope = screen?.screenId ?? '';
  for (const key of dropped) {
    const piece = await tx.sourcePiece.findUnique({
      where: { projectId_scope_key: { projectId, scope, key } },
      select: { id: true, key: true, hash: true, removedInSyncId: true },
    });
    if (!piece) throw new BusinessError(`dropped: unknown source piece "${key}"${screen ? ` on screen ${screen.screenId}` : ' in the project files'}`);
    const link = await tx.sourceLink.findFirst({ where: { pieceId: piece.id, mode: 'dropped' }, select: { id: true, hashAtWrite: true } });
    if (!link) throw new BusinessError(`piece ${key} is not dropped`);
    if (!isStale(link, piece)) throw new BusinessError(`dropped ${key} is not stale`);
    if (piece.removedInSyncId === null) await tx.sourceLink.update({ where: { id: link.id }, data: { hashAtWrite: piece.hash, syncId: sync.id } });
    else await tx.sourceLink.delete({ where: { id: link.id } });
    await record({
      elementKind: 'dropped',
      elementId: piece.id,
      elementKey: screen ? `${screen.screenId}/${key}` : key,
      pieceKey: key,
      fromHash: link.hashAtWrite,
      toHash: piece.removedInSyncId === null ? piece.hash : REMOVED_HASH,
    });
    out.acknowledged.push({ kind: 'dropped', key, piece: key });
  }
  return out;
}

export type SourceAckView = {
  id: string;
  elementKind: string;
  elementKey: string;
  pieceKey: string;
  fromHash: string | null;
  toHash: string;
  note: string;
  via: string;
  actorName: string | null;
  createdAt: string;
  reviewedAt: string | null;
};

/** The project's acks (a screen's with `screen`), oldest first; `waiting`: only those no person has reviewed. */
export async function listSourceAcks(tx: PrismaTx, args: { projectId: string; screen?: string; waiting?: boolean }): Promise<{ acks: SourceAckView[] }> {
  if (args.screen !== undefined) await screenOf(tx, args.projectId, args.screen);
  const rows = await tx.sourceAck.findMany({
    where: { projectId: args.projectId, ...(args.waiting ? { reviewedAt: null } : {}), ...(args.screen !== undefined ? screenAckWhere(args.screen) : {}) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const actorIds = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
  const names = new Map(
    actorIds.length ? (await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u.name ?? u.email]) : [],
  );
  return {
    acks: rows.map((r) => ({
      id: r.id,
      elementKind: r.elementKind,
      elementKey: r.elementKey,
      pieceKey: r.pieceKey,
      fromHash: r.fromHash,
      toHash: r.toHash,
      note: r.note,
      via: r.via,
      actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
    })),
  };
}

/** A person has read these acks. An ack already reviewed keeps who reviewed it and when. */
export async function markSourceAcksReviewed(tx: PrismaTx, actor: SessionUser, args: { projectId: string; ackIds: string[] }): Promise<{ reviewed: string[] }> {
  const ids = [...new Set(args.ackIds)];
  const rows = await tx.sourceAck.findMany({ where: { projectId: args.projectId, id: { in: ids } }, select: { id: true, reviewedAt: true } });
  const unknown = ids.find((id) => !rows.some((r) => r.id === id));
  if (unknown) throw new BusinessError(`unknown ack id "${unknown}": use an id from list_source_acks`);
  const reviewed = ids.filter((id) => rows.find((r) => r.id === id)!.reviewedAt === null);
  if (reviewed.length) await tx.sourceAck.updateMany({ where: { id: { in: reviewed }, reviewedAt: null }, data: { reviewedAt: new Date(), reviewedById: actor.id } });
  return { reviewed };
}
