// Restoring one HTML design to an older revision (spec §4): the revision's file is re-rendered,
// only its section, at its render width, and replaces this design through the part-1 replace core
// (rule B anchors, locks, revision) -- recorded as a 'reverted' revision. Sibling designs made
// from the same file are not touched. Charges nothing: the web route does it through beforeRender.
import 'server-only';
import { readFile } from 'node:fs/promises';
import { analyzeHtml, htmlDesignConfig } from '@/lib/design-ingest/html';
import { wholePageLabel } from '@/lib/design-ingest/html/create';
import { capLabel } from '@/lib/design-ingest/html/limits';
import { replaceDesignsFromHtml, type ReplaceHtmlDesignsResult } from '@/lib/design-ingest/html/replace';
import type { renderHtmlSections } from '@/lib/design-ingest/html/render';
import { IngestError } from '@/lib/design-ingest/errors';
import { poolOf } from '@/lib/design-history/record';
import { prisma } from '@/lib/prisma';
import type { ActorRef } from '@/lib/realtime/protocol';
import { designHtmlPath } from '@/lib/uploads-path';

const NOT_RESTORABLE = 'This version was recorded before history kept its render settings; it can be compared but not restored.';
const SOURCE_MISSING = 'The HTML file of this version is missing on the server; it cannot be restored.';

/** A revision keeps what a restore needs (section, render width, source file hash); one recorded
 * before history kept them (a backfill) does not. */
function hasRestoreFacts<T extends { sectionLabel: string | null; renderWidth: number | null; sourceHash: string | null }>(
  r: T,
): r is T & { sectionLabel: string; renderWidth: number; sourceHash: string } {
  return !!r.sectionLabel && r.renderWidth !== null && !!r.sourceHash;
}

/** Per html design: the revision numbers the web offers "Restore" on -- every one but the newest
 * that kept its render settings. A cheap pre-filter: the restore itself still refuses a missing
 * file, a section the file no longer has, or content equal to the newest. */
export async function restorableRevisionNumbers(designs: { id: string; source: string }[]): Promise<Record<string, number[]>> {
  const html = designs.filter((d) => d.source === 'html');
  const out: Record<string, number[]> = {};
  if (html.length === 0) return out;
  const revisions = await prisma.designRevision.findMany({
    where: { designId: { in: html.map((d) => d.id) } },
    orderBy: { number: 'desc' },
    select: { designId: true, number: true, sectionLabel: true, renderWidth: true, sourceHash: true },
  });
  for (const design of html) {
    const own = revisions.filter((r) => r.designId === design.id);
    out[design.id] = own.slice(1).filter(hasRestoreFacts).map((r) => r.number);
  }
  return out;
}

export async function restoreDesignRevision(
  input: { actor: ActorRef & { userId: string }; designId: string; number: number; expectedSourceHash?: string; dryRun?: boolean; beforeRender?: () => void },
  deps: { render?: typeof renderHtmlSections } = {},
): Promise<ReplaceHtmlDesignsResult & { revertedFrom: number }> {
  const design = await prisma.design.findUnique({ where: { id: input.designId }, select: { id: true, screenId: true, source: true, sourceHash: true } });
  if (!design) throw new IngestError('not_found', 'unknown design id');
  if (design.source !== 'html') throw new IngestError('not_html', `This design was not made from HTML (source: ${design.source}); only HTML designs can be restored.`);
  const revision = await prisma.designRevision.findUnique({
    where: { designId_number: { designId: design.id, number: input.number } },
    select: { number: true, sourceHash: true, sectionLabel: true, renderWidth: true, imageHash: true, width: true, height: true, pool: true },
  });
  if (!revision) throw new IngestError('revision_not_found', `This design has no version ${input.number}.`);
  const newest = await prisma.designRevision.findFirst({ where: { designId: design.id }, orderBy: { number: 'desc' } });
  if (newest?.number === revision.number) throw new IngestError('revision_is_current', `Version ${revision.number} is the current version; there is nothing to restore.`);
  // An older number whose content equals the newest (v1 = A, v2 = B, v3 = A) restores nothing.
  const sameAsNewest =
    newest !== null &&
    revision.imageHash === newest.imageHash &&
    revision.width === newest.width &&
    revision.height === newest.height &&
    JSON.stringify(poolOf(revision.pool as never)) === JSON.stringify(poolOf(newest.pool as never));
  if (sameAsNewest) throw new IngestError('revision_is_current', `This design already looks like version ${revision.number}.`);
  if (!hasRestoreFacts(revision)) throw new IngestError('revision_not_restorable', NOT_RESTORABLE);
  const { sectionLabel, renderWidth, sourceHash } = revision;

  let html: Buffer;
  try {
    html = await readFile(designHtmlPath(design.screenId, sourceHash));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new IngestError('source_missing', SOURCE_MISSING);
    throw error;
  }

  // Which section of the old file: the page itself, or the one whose exact render label matches.
  const analysis = analyzeHtml(html, { allowedHosts: htmlDesignConfig().allowedHosts });
  if (!analysis.ok) {
    const [first] = analysis.violations;
    const detail = first ? (first.line === null ? first.detail : `line ${first.line}: ${first.detail}`) : 'unknown reason';
    throw new IngestError('revision_not_restorable', `The stored HTML of this version no longer passes the design checks: ${detail}`);
  }
  let sectionIndex: number;
  let mapLabel: string;
  if (analysis.wholePage) {
    sectionIndex = 0;
    mapLabel = wholePageLabel(analysis.title, null);
  } else {
    const at = analysis.renderLabels.indexOf(sectionLabel);
    if (at === -1) throw new IngestError('revision_not_restorable', NOT_RESTORABLE);
    sectionIndex = analysis.sections[at].index;
    mapLabel = capLabel(sectionLabel);
  }

  const result = await replaceDesignsFromHtml(
    {
      actor: input.actor,
      screenId: design.screenId,
      html,
      fileName: null,
      width: renderWidth,
      sectionIndexes: [sectionIndex],
      map: { [mapLabel]: design.id },
      expectedSourceHash: input.expectedSourceHash ?? design.sourceHash ?? undefined,
      dryRun: input.dryRun,
      beforeRender: input.beforeRender,
      revision: { kind: 'reverted', revertedFrom: revision.number },
    },
    deps,
  );
  return { ...result, revertedFrom: revision.number };
}
