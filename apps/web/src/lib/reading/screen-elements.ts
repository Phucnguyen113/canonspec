// A screen's reading elements as a whole (design 2026-12-22-spec-rewrite §5.6, §11): which ones the
// reading layer owns, which verbatim ones are now covered by others, and deleting them so the next
// import can bring their pieces back. Runs inside the caller's transaction.
import 'server-only';
import type { PrismaTx } from '@/lib/prisma';
import { coveredByOthers } from '@/lib/source/links';
import { rehashRowsLosingTargets } from '@/lib/spec-import/apply-ac-questions';
import { rehashNodesLeavingSections } from '@/lib/spec-import/apply-nodes';
import { screenHash } from '@/lib/spec-import/apply-sections';
import { allCovered } from '@/lib/spec-import/decide';
import { releaseOwnedLinks } from './owned-links';
import { OWNING_LINK as OWNING } from './status';

/** A reading element as the tool results name it (`key`: a question's as the call gives it, `Q3` / `I-2`). */
export type NamedElement = { kind: 'section' | 'item' | 'part' | 'ac' | 'question'; id: string; key: string };

const nodeKind = (specScope: string) => (specScope === 'screen' ? ('part' as const) : ('item' as const));

/** The command that brings deleted elements back verbatim: the newest sync's folder at its commit. */
export const reimportCommand = (sync: { folderPath: string | null; commit: string | null }) =>
  `canonspec import ${sync.folderPath ?? '<folder>'}${sync.commit ? ` --ref ${sync.commit.slice(0, 7)}` : ''}`;

/**
 * Gives the screen's own fields back to the file without touching the screen: its rewritten links
 * become verbatim, its added ones go, and its import hash is what it holds now, so the next import
 * writes the file's name and description.
 */
export async function releaseScreenFields(tx: PrismaTx, args: { syncId: string; screenDbId: string }): Promise<void> {
  const row = await tx.screen.findUniqueOrThrow({ where: { id: args.screenDbId }, select: { name: true, description: true, designUrl: true } });
  await releaseOwnedLinks(tx, { syncId: args.syncId, el: { kind: 'screen', id: args.screenDbId } });
  await tx.screen.update({ where: { id: args.screenDbId }, data: { importHash: screenHash(row) } });
}

/** The screen's elements the reading layer owns (sections, items, parts, ACs, questions), and whether it owns the screen's own fields. */
export async function ownedElements(tx: PrismaTx, args: { projectId: string; screenDbId: string }): Promise<{ elements: NamedElement[]; screen: boolean }> {
  const { projectId, screenDbId } = args;
  const links = await tx.sourceLink.findMany({
    where: {
      projectId,
      AND: [
        OWNING,
        { OR: [{ node: { screenId: screenDbId } }, { section: { screenId: screenDbId } }, { ac: { screenId: screenDbId } }, { question: { screenId: screenDbId } }, { screenDbId }] },
      ],
    },
    select: {
      screenDbId: true,
      node: { select: { id: true, externalKey: true, specScope: true } },
      section: { select: { id: true, code: true } },
      ac: { select: { id: true, externalKey: true } },
      question: { select: { id: true, externalKey: true } },
    },
  });
  const byId = new Map<string, NamedElement>();
  let screen = false;
  for (const l of links) {
    if (l.node) byId.set(l.node.id, { kind: nodeKind(l.node.specScope), id: l.node.id, key: l.node.externalKey ?? l.node.id });
    else if (l.section) byId.set(l.section.id, { kind: 'section', id: l.section.id, key: l.section.code });
    else if (l.ac) byId.set(l.ac.id, { kind: 'ac', id: l.ac.id, key: l.ac.externalKey ?? l.ac.id });
    else if (l.question) byId.set(l.question.id, { kind: 'question', id: l.question.id, key: l.question.externalKey?.replace(/^.*\//, '') ?? l.question.id });
    else if (l.screenDbId) screen = true;
  }
  return { elements: [...byId.values()], screen };
}

/**
 * The screen's verbatim sections, items, parts and ACs (no owning link, at least one verbatim link)
 * every piece of which another element now covers (a `rewritten` or `dropped` link): part 1's rule,
 * a partly covered one stays whole. Questions are never among them (their `Qn#state` stays theirs).
 */
export async function coveredVerbatimElements(tx: PrismaTx, args: { projectId: string; screenDbId: string }): Promise<NamedElement[]> {
  const { projectId, screenDbId } = args;
  const links = await tx.sourceLink.findMany({
    where: { projectId, OR: [{ node: { screenId: screenDbId } }, { section: { screenId: screenDbId } }, { ac: { screenId: screenDbId } }] },
    select: {
      mode: true,
      pieceId: true,
      node: { select: { id: true, externalKey: true, specScope: true } },
      section: { select: { id: true, code: true } },
      ac: { select: { id: true, externalKey: true } },
    },
  });
  const byId = new Map<string, { el: NamedElement; pieces: string[]; owned: boolean }>();
  for (const l of links) {
    const el: NamedElement | null = l.node
      ? { kind: nodeKind(l.node.specScope), id: l.node.id, key: l.node.externalKey ?? l.node.id }
      : l.section
        ? { kind: 'section', id: l.section.id, key: l.section.code }
        : l.ac
          ? { kind: 'ac', id: l.ac.id, key: l.ac.externalKey ?? l.ac.id }
          : null;
    if (!el) continue;
    const entry = byId.get(el.id) ?? { el, pieces: [], owned: false };
    // Any `added` link counts: a part-1 kept row is not verbatim either.
    if (l.mode === 'rewritten' || l.mode === 'added') entry.owned = true;
    if (l.mode === 'verbatim' && l.pieceId) entry.pieces.push(l.pieceId);
    byId.set(el.id, entry);
  }
  const candidates = [...byId.values()].filter((e) => !e.owned && e.pieces.length);
  if (!candidates.length) return [];
  // A verbatim element has no covering link of its own, so "by others" needs no element to leave out.
  const covered = await coveredByOthers(tx, projectId, [...new Set(candidates.flatMap((e) => e.pieces))], null);
  return candidates.filter((e) => allCovered(e.pieces, covered)).map((e) => e.el);
}

/**
 * Deletes these elements of the screen and returns the pieces they were linked to. First, the rows that depend on them and still hold what
 * their last import wrote (an AC targeting a deleted item, a question about one, a row in a deleted
 * section) get the import hash of what the delete leaves, so the next import, which brings the
 * pieces back, writes them from the file instead of finding them edited.
 */
export async function deleteScreenElements(
  tx: PrismaTx,
  args: { projectId: string; screenDbId: string; elements: NamedElement[] },
): Promise<{ scope: string; key: string }[]> {
  const { projectId, screenDbId, elements } = args;
  if (!elements.length) return [];
  const ids = (kinds: NamedElement['kind'][]) => elements.filter((e) => kinds.includes(e.kind)).map((e) => e.id);
  const nodeIds = ids(['item', 'part']);
  const sectionIds = ids(['section']);
  const acIds = ids(['ac']);
  const questionIds = ids(['question']);
  const linked = await tx.sourceLink.findMany({
    where: { OR: [{ nodeId: { in: nodeIds } }, { sectionId: { in: sectionIds } }, { acId: { in: acIds } }, { questionId: { in: questionIds } }], pieceId: { not: null } },
    select: { piece: { select: { scope: true, key: true } } },
  });
  await rehashNodesLeavingSections(tx, { screenDbId, sectionIds, skip: new Set(nodeIds) });
  await rehashRowsLosingTargets(tx, { projectId, screenDbId, nodeIds, sectionIds, skipAcs: new Set(acIds) });
  if (questionIds.length) await tx.question.deleteMany({ where: { id: { in: questionIds }, projectId } });
  if (acIds.length) await tx.acceptanceCriterion.deleteMany({ where: { id: { in: acIds }, screenId: screenDbId } });
  if (nodeIds.length) await tx.node.deleteMany({ where: { id: { in: nodeIds }, screenId: screenDbId } });
  if (sectionIds.length) await tx.section.deleteMany({ where: { id: { in: sectionIds }, screenId: screenDbId } });
  return linked.map((l) => l.piece!);
}
