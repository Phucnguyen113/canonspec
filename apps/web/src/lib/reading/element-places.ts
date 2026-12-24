// Where in the source files a project part (shared spec, overview, actor, flow) comes from, for
// the links beside it on its page (design 2026-12-22-spec-rewrite §12, P10). A screen's elements
// get theirs from the reading block. The caller authorizes the project first.
import 'server-only';
import { sourceFileUrl, sourceUrl, stripMarkdown } from '@canonspec/shared';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { newestFinishedSync, piecePins } from './status';

export type SourcePlace = { label: string; lines: string; url: string };
export type SourceFilePlaces = {
  name: string;
  path: string;
  /** The whole file, at a commit that holds all of the element's text from it; null when no commit does. */
  url: string | null;
  places: SourcePlace[];
};

const HEADING_RE = /^#{1,6}\s+(.+)$/;

/** What a piece is called in a list of places: its heading, else the end of its key (`BR-1`). */
function placeLabel(piece: { key: string; text: string }): string {
  const heading = HEADING_RE.exec(piece.text.split('\n', 1)[0]);
  return heading ? stripMarkdown(heading[1]).trim() : piece.key.slice(piece.key.indexOf('#') + 1).replace(/^role:/, '');
}

/**
 * The source files of the elements `where` picks, by element row id, each file's places in line
 * order. An element nobody imported or wrote from the files (or one whose text no commit holds)
 * is not in the result.
 */
export async function loadElementPlaces(projectId: string, where: Prisma.SourceLinkWhereInput): Promise<Record<string, SourceFilePlaces[]>> {
  return prisma.$transaction(async (tx) => {
    const links = await tx.sourceLink.findMany({
      where: { AND: [{ projectId, pieceId: { not: null }, mode: { in: ['verbatim', 'rewritten'] } }, where] },
      select: {
        sharedSpecId: true,
        overviewId: true,
        actorId: true,
        flowId: true,
        piece: {
          select: { id: true, key: true, path: true, text: true, removedInSyncId: true, lastChangedSync: { select: { createdAt: true } } },
        },
      },
      orderBy: [{ piece: { path: 'asc' } }, { piece: { lineStart: 'asc' } }, { piece: { key: 'asc' } }],
    });
    if (!links.length) return {};
    const repoUrl = (await newestFinishedSync(tx, projectId))?.repoUrl ?? null;
    const pins = await piecePins(tx, [...new Set(links.map((l) => l.piece!.id))]);

    const elements = new Map<string, Map<string, (typeof links)[number]['piece'][]>>();
    for (const l of links) {
      const id = l.sharedSpecId ?? l.overviewId ?? l.actorId ?? l.flowId;
      if (!id) continue;
      const files = elements.get(id) ?? new Map<string, (typeof links)[number]['piece'][]>();
      files.set(l.piece!.path, [...(files.get(l.piece!.path) ?? []), l.piece]);
      elements.set(id, files);
    }

    const out: Record<string, SourceFilePlaces[]> = {};
    for (const [id, files] of elements) {
      const list: SourceFilePlaces[] = [];
      for (const [path, pieces] of files) {
        const places = pieces.flatMap((p) => {
          const pin = pins.get(p!.id)!;
          const url = sourceUrl({ repoUrl, commit: pin.commit, path, lineStart: pin.lineStart, lineEnd: pin.lineEnd });
          const lines = pin.lineStart === pin.lineEnd ? `L${pin.lineStart}` : `L${pin.lineStart}–L${pin.lineEnd}`;
          return url ? [{ label: placeLabel(p!), lines, url }] : [];
        });
        // The import that last changed one of the element's pieces read the whole file, so its
        // commit holds the current text of all of them; an older one does not.
        const newest = pieces
          .filter((p) => p!.removedInSyncId === null)
          .reduce<(typeof pieces)[number]>((a, b) => (a && a.lastChangedSync.createdAt >= b!.lastChangedSync.createdAt ? a : b), null);
        const url = newest ? sourceFileUrl({ repoUrl, commit: pins.get(newest.id)!.commit, path }) : null;
        if (places.length || url) list.push({ name: path.split('/').at(-1)!, path, url, places });
      }
      if (list.length) out[id] = list;
    }
    return out;
  });
}
