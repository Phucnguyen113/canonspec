// The HTML file behind html designs (uploads/<screenId>/html/<sha256>.html) is shared by every
// design made from the same upload on a screen and by every design revision recorded from it. It
// goes when the last of them stops referencing it (spec §1). Called after commit; best-effort.
import 'server-only';
import { unlink } from 'node:fs/promises';
import { prisma } from '@/lib/prisma';
import { designHtmlPath } from '@/lib/uploads';

/** Unlinks the HTML file of each hash no design and no revision of the screen references. */
export async function removeUnusedHtml(screenId: string, hashes: Iterable<string | null>): Promise<void> {
  for (const hash of new Set(hashes)) {
    if (hash === null) continue;
    const where = { screenId, sourceHash: hash };
    if ((await prisma.design.count({ where })) > 0 || (await prisma.designRevision.count({ where })) > 0) continue;
    // A leftover file is a harmless orphan (the DB is the source of truth), unlike a missing file
    // for a row that still claims to have one.
    await unlink(designHtmlPath(screenId, hash)).catch((err) => {
      console.error(`[html-source] failed to unlink HTML source ${hash} of screen ${screenId}:`, err);
    });
  }
}
