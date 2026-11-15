'use server';

import { revalidatePath } from 'next/cache';
import { unlink } from 'node:fs/promises';
import { Prisma } from '@/generated/prisma/client';
import { removeUnusedHtml } from '@/lib/design-ingest/html/unused-source';
import { authorize } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { assertScreenEditable } from '@/lib/screen-editable';
import { designImagePath, designRevisionImagePath } from '@/lib/uploads';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

// Deleting the last design is allowed (validation session 1, plan.md) -- the screen just
// goes back to "not imported yet" (curate points at /import again, buildBundle refuses).
// Items are never deleted here, only unanchored: bbox/designId/anchorStatus reset
// explicitly in the same transaction as the Design row's delete, since Node.designId's
// onDelete: SetNull would leave a dangling bbox behind (it can't null a second column).
export const deleteDesign = withUsage('deleteDesign', async (designId: string): Promise<ActionResult<{ id: string; unanchoredCount: number }>> => {
  try {
    const { user } = await authorize({ designId }, ['editor']);

    const design = await prisma.design.findUniqueOrThrow({ where: { id: designId } });

    const { unanchoredCount, deletedRevisions } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, design.screenId);
      const { count } = await tx.node.updateMany({
        where: { designId },
        data: { bbox: Prisma.DbNull, designId: null, anchorStatus: 'none', anchorConfirmedVia: null, anchorReviewNote: null },
      });
      // Design history (spec §2): unpinned revisions go with the design; pinned ones stay, their
      // designId nulled by the FK, so the next review still sees the approved design was deleted.
      const deletedRevisions = await tx.designRevision.findMany({ where: { designId, pinned: false }, select: { id: true, sourceHash: true } });
      await tx.designRevision.deleteMany({ where: { id: { in: deletedRevisions.map((r) => r.id) } } });
      await tx.design.delete({ where: { id: designId } });
      await publishScreenChange(tx, design.screenId, 'design.changed', { userId: user.id, via: 'ui' });
      if (count > 0) await publishScreenChange(tx, design.screenId, 'nodes.bulk', { userId: user.id, via: 'ui' });
      return { unanchoredCount: count, deletedRevisions };
    });

    // Best-effort: a leftover file is a harmless orphan (DB is the source of truth for
    // what's "real"), unlike a missing file for a row that still claims to have one.
    await unlink(designImagePath(design.screenId, designId)).catch((err) => {
      console.error(`[deleteDesign] failed to unlink background image for ${designId}:`, err);
    });
    for (const { id } of deletedRevisions) {
      await unlink(designRevisionImagePath(design.screenId, id)).catch((err) => {
        console.error(`[deleteDesign] failed to unlink revision image ${id} of design ${designId}:`, err);
      });
    }
    // The HTML file behind an html design is shared by every design made from the same upload
    // on this screen and by their revisions: it goes with the last of them.
    await removeUnusedHtml(design.screenId, [design.sourceHash, ...deletedRevisions.map((r) => r.sourceHash)]);

    revalidatePath('/', 'layout');
    return { success: true, data: { id: designId, unanchoredCount } };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to delete design' };
  }
});

export const updateDesignLabel = withUsage('updateDesignLabel', async (designId: string, label: string): Promise<ActionResult<{ id: string }>> => {
  try {
    const { user } = await authorize({ designId }, ['editor']);

    const trimmed = label.trim();
    if (!trimmed) {
      return { success: false, error: 'Label is required' };
    }
    await prisma.$transaction(async (tx) => {
      const design = await tx.design.findUniqueOrThrow({ where: { id: designId }, select: { screenId: true } });
      await assertScreenEditable(tx, design.screenId);
      await tx.design.update({ where: { id: designId }, data: { label: trimmed } });
      await publishScreenChange(tx, design.screenId, 'design.changed', { userId: user.id, via: 'ui' });
    });
    revalidatePath('/', 'layout');
    return { success: true, data: { id: designId } };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to update label' };
  }
});

// Swaps this design's order with its immediate neighbor in that direction. A no-op (not an
// error) at either end of the list -- the UI disables the button there, but a stale click
// (list changed in another tab) should just do nothing rather than throw.
export const moveDesign = withUsage('moveDesign', async (designId: string, direction: 'up' | 'down'): Promise<ActionResult<{ id: string }>> => {
  try {
    const { user } = await authorize({ designId }, ['editor']);

    const design = await prisma.design.findUniqueOrThrow({ where: { id: designId } });
    const neighbor = await prisma.design.findFirst({
      where: {
        screenId: design.screenId,
        order: direction === 'up' ? { lt: design.order } : { gt: design.order },
      },
      orderBy: { order: direction === 'up' ? 'desc' : 'asc' },
    });
    if (!neighbor) {
      return { success: true, data: { id: designId } };
    }

    // The two writes below happen in one transaction (so a crash mid-swap can't leave one
    // row updated and the other not). There's no uniqueness constraint on (screenId, order)
    // to trip between them either way; a genuine concurrent moveDesign racing this one is
    // rare and self-corrects on retry (see phase-02 risk assessment).
    await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, design.screenId);
      await tx.design.update({ where: { id: design.id }, data: { order: neighbor.order } });
      await tx.design.update({ where: { id: neighbor.id }, data: { order: design.order } });
      await publishScreenChange(tx, design.screenId, 'design.changed', { userId: user.id, via: 'ui' });
    });

    revalidatePath('/', 'layout');
    return { success: true, data: { id: designId } };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to move design' };
  }
});
