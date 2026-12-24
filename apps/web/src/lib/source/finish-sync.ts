// Closes one CLI run (design 2026-12-22-spec-rewrite §5.3): stamps its `SourceSync` with the
// report and, when the run read the whole folder, marks the pieces of the screens that are no
// longer in it as removed. Runs inside the caller's transaction.
import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import type { PrismaTx } from '@/lib/prisma';
import { applyPieces, previousCommit } from '@/lib/source/pieces';
import { ImportRefusedError } from '@/lib/spec-import/apply-screen';

export type FinishSyncInput = {
  projectId: string;
  runId: string;
  /** The run read the whole folder: a screen not in `screenIds` is gone from it. */
  complete: boolean;
  /** Every screen found in the folder, also those that failed or were blocked. */
  screenIds: string[];
  report: unknown;
};

export type FinishSyncResult = {
  syncId: string;
  commit: string | null;
  previousCommit: string | null;
  removedScreens: string[];
};

// The role is checked by the caller; `actor` is part of the signature every write core shares.
export async function finishSourceSync(tx: PrismaTx, _actor: SessionUser, input: FinishSyncInput): Promise<FinishSyncResult> {
  const { projectId, runId, complete, screenIds, report } = input;
  const sync = await tx.sourceSync.findUnique({ where: { projectId_runId: { projectId, runId } }, select: { id: true, commit: true } });
  // A sync row is made inside an import transaction, so none exists when every request of the run
  // failed (or was a dry run). Nothing was stored; removing screens on that evidence would be wrong.
  if (!sync) throw new ImportRefusedError('There is no import with this runId in this project, so there is nothing to finish.');

  const removedScreens: string[] = [];
  if (complete) {
    const gone = await tx.sourcePiece.findMany({
      // '' is the project scope; the project bundle removes its own pieces.
      where: { projectId, removedInSyncId: null, scope: { notIn: ['', ...screenIds] } },
      distinct: ['scope'],
      select: { scope: true },
      orderBy: { scope: 'asc' },
    });
    for (const { scope } of gone) {
      await applyPieces(tx, { projectId, scope, screenDbId: null, syncId: sync.id, pieces: [], remove: { kind: 'scope' } });
      removedScreens.push(scope);
    }
  }

  await tx.sourceSync.update({
    where: { id: sync.id },
    data: { finishedAt: new Date(), report: report == null ? Prisma.DbNull : (report as Prisma.InputJsonValue) },
  });
  return { syncId: sync.id, commit: sync.commit, previousCommit: await previousCommit(tx, projectId, sync.id), removedScreens };
}
