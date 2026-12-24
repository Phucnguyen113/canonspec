// Applies one imported screen bundle in one transaction (design 7.3, 7.6). The parts are in
// apply-designs.ts, apply-sections.ts (and the screen's own fields), apply-nodes.ts (items and
// rules) and apply-ac-questions.ts.
//
// Shape of the work:
//   importScreenBundle   before the transaction: decode and stage the design images (files go to
//                        disk first and are removed again if the transaction fails), then run
//                        applyScreenBundle inside writeFilesThenTransact; after commit: settle.
//   applyScreenBundle    the DB part: stores the source pieces, then decides each row by its
//                        links to them (decide.ts) and keeps the links (source/links.ts).
import 'server-only';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { settleRevisionImages, type RecordedRevision } from '@/lib/design-history/record';
import { IngestError } from '@/lib/design-ingest/errors';
import { writeFilesThenTransact } from '@/lib/design-ingest/persist';
import type { PrismaTx } from '@/lib/prisma';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { assertScreenEditable } from '@/lib/screen-editable';
import { withScreenVersions } from '@/lib/screen-versions/record';
import { languageConfigFor } from '@/lib/spec-write/project-language';
import { LinkIndex, type ElementRef, type StaleRef } from '@/lib/source/links';
import { applyPieces, upsertSync } from '@/lib/source/pieces';
import { importSourceReport } from '@/lib/reading/status';
import type { ScreenBundle } from './bundle-schema';
import { applyAcs, applyQuestions } from './apply-ac-questions';
import { applyDesigns, prepareImport, type PreparedImport } from './apply-designs';
import { applyNodes, nodeInclude, removeVanishedNodes } from './apply-nodes';
import { applyScreenFields, applySections } from './apply-sections';
import { allCovered, decideRow, type RowVerdict } from './decide';
import type { ImportRowRef } from './hash';

export type { PreparedImport } from './apply-designs';
export { IMPORTED_NODE_STATUS } from './apply-nodes';

export type ImportKind = 'designs' | 'sections' | 'items' | 'rules' | 'acs' | 'questions';
export interface KindCounts {
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
}

/**
 * - `counts`: per kind. Rows left as they are because they were edited in Canonspec (rewritten)
 *   count as `unchanged`; rows covered by another element's rewritten links count as `deleted`
 *   (also when they were not created).
 * - `deleted`: keyed items and rules that were removed (gone from the file, or covered), and ACs.
 * - `sectionsRenamed`: sections whose name the file changed.
 * - `designsNotInFile`: keyed designs the file no longer has (kept).
 * - `rulesByPrefix`: rules of the bundle now present in the screen, by key prefix: `BR`, `UI`,
 *   `MESSAGES`, `STATES`. Compare `BR` + `UI` with the BR/UI count in the file; `MESSAGES` and
 *   `STATES` are tables, one row each.
 * - `source`: what the sync did to the screen's pieces. `newlyRewritten`: rows this import found
 *   edited in Canonspec (their links became rewritten). `stale`, `uncovered`, `notRewritten`,
 *   `staleDropped`: the screen's reading status after the import (`importSourceReport`; design
 *   2026-12-22-spec-rewrite §5.3, §5.10).
 */
export interface ScreenImportResult {
  screenDbId: string;
  screenId: string;
  counts: Record<ImportKind, KindCounts>;
  deleted: ImportRowRef[];
  sectionsRenamed: { code: string; from: string; to: string }[];
  designsNotInFile: string[];
  handMade: number;
  unresolved: string[];
  designsReplaced: string[];
  rulesByPrefix: Record<string, number>;
  source: { added: string[]; changed: string[]; removed: string[]; restored: string[]; unchanged: number };
  newlyRewritten: ImportRowRef[];
  stale: StaleRef[];
  uncovered: string[];
  notRewritten: string[];
  staleDropped: string[];
  previousCommit: string | null;
  commit: string | null;
}

/** A refusal the caller should show as is (not a crash). */
export class ImportRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportRefusedError';
  }
}

const zeroCounts = (): KindCounts => ({ created: 0, updated: 0, deleted: 0, unchanged: 0 });
export const emptyCounts = (): Record<ImportKind, KindCounts> => ({
  designs: zeroCounts(),
  sections: zeroCounts(),
  items: zeroCounts(),
  rules: zeroCounts(),
  acs: zeroCounts(),
  questions: zeroCounts(),
});

/** The sync rule for one row (`el` null: not created yet). */
export type Decide = (
  el: ElementRef | null,
  pieceKeys: string[],
  hashes: { rowHash: string | null; wantHash: string; importHash: string | null; legacyWantHash?: string },
) => { verdict: RowVerdict; pieces: { id: string; hash: string }[]; legacyFileUnchanged: boolean };
/** Keeps a row's source links after the verdict; `alwaysVerbatim`: piece ids linked verbatim whatever it is. */
export type Settle = (el: ElementRef, d: ReturnType<Decide>, alwaysVerbatim?: ReadonlySet<string>) => Promise<void>;

/** Rolls the transaction back after a full run (`dryRun`). */
class DryRunRollback extends Error {
  constructor(readonly result: ScreenImportResult) {
    super('dry run');
  }
}

export async function importScreenBundle(
  actor: SessionUser,
  projectId: string,
  bundle: ScreenBundle,
  opts: { force: boolean; dryRun?: boolean },
): Promise<ScreenImportResult> {
  const prepared = await prepareImport(projectId, bundle);
  const recorded: RecordedRevision[] = [];
  let result: ScreenImportResult;
  try {
    result = await writeFilesThenTransact(prepared.files, async (tx) => {
      const out = await applyScreenBundle(tx, actor, projectId, bundle, opts, prepared, recorded);
      if (opts.dryRun) throw new DryRunRollback(out);
      return out;
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return err.result;
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && String(JSON.stringify(err.meta ?? {})).includes('externalKey')) {
      throw new ImportRefusedError('Another import of this screen ran at the same time. Run it again.');
    }
    throw err;
  }
  const staged = [...prepared.designs.values()].flatMap((d) => (d.revisionImage ? [d.revisionImage, ...(d.baseline ? [d.baseline] : [])] : []));
  await settleRevisionImages(staged, recorded);
  for (const d of prepared.designs.values()) {
    if (d.action !== 'replace' || !d.tmpPath || !d.finalPath) continue;
    try {
      await rename(d.tmpPath, d.finalPath);
    } catch (err) {
      console.error('[spec-import] swapping in the new design image failed', err);
      throw new IngestError('image_swap_failed', 'Import saved, but swapping in a new design image failed.');
    }
  }
  return result;
}

// ---- the transaction -------------------------------------------------------------------------

export async function applyScreenBundle(
  tx: PrismaTx,
  actor: SessionUser,
  projectId: string,
  bundle: ScreenBundle,
  opts: { force: boolean },
  prepared?: PreparedImport,
  recordedRevisions: RecordedRevision[] = [],
): Promise<ScreenImportResult> {
  const via = 'agent' as const;
  const counts = emptyCounts();
  const result: ScreenImportResult = {
    screenDbId: '',
    screenId: bundle.screen.screenId,
    counts,
    deleted: [],
    sectionsRenamed: [],
    designsNotInFile: [],
    handMade: 0,
    unresolved: [],
    designsReplaced: [],
    rulesByPrefix: {},
    source: { added: [], changed: [], removed: [], restored: [], unchanged: 0 },
    newlyRewritten: [],
    stale: [],
    uncovered: [],
    notRewritten: [],
    staleDropped: [],
    previousCommit: null,
    commit: bundle.sync.commit ?? null,
  };

  // 1. Find or create the screen.
  let screen = await tx.screen.findUnique({ where: { projectId_screenId: { projectId, screenId: bundle.screen.screenId } } });
  if (screen) {
    const keyed = await tx.node.count({ where: { screenId: screen.id, externalKey: { not: null } } });
    const keyedOther =
      keyed > 0
        ? 1
        : (await tx.design.count({ where: { screenId: screen.id, externalKey: { not: null } } })) +
          (await tx.acceptanceCriterion.count({ where: { screenId: screen.id, externalKey: { not: null } } })) +
          (await tx.question.count({ where: { screenId: screen.id, externalKey: { not: null } } }));
    if (keyedOther === 0) {
      throw new ImportRefusedError(
        `Screen ${bundle.screen.screenId} already exists in this project and was not made by an import. Import into another project, or delete that screen first.`,
      );
    }
  }
  const { primaryLanguage } = await languageConfigFor(tx, { projectId });
  const screenIsNew = !screen;
  if (!screen) {
    screen = await tx.screen.create({
      data: { id: prepared?.screenDbId ?? randomUUID(), projectId, screenId: bundle.screen.screenId, name: bundle.screen.name },
    });
  }
  const screenDbId = screen.id;
  if (prepared && screenDbId !== prepared.screenDbId && [...prepared.designs.values()].some((d) => d.action !== 'keep')) {
    // The staged files are named after the screen id decided before the transaction.
    throw new ImportRefusedError('Another import of this screen ran at the same time. Run it again.');
  }
  result.screenDbId = screenDbId;
  await assertScreenEditable(tx, screenDbId);

  // The pieces first: every row below is decided by its links to them.
  const sync = await upsertSync(tx, projectId, bundle.sync);
  result.previousCommit = sync.previousCommit;
  const applied = await applyPieces(tx, { projectId, scope: bundle.screen.screenId, screenDbId, syncId: sync.id, pieces: bundle.pieces, remove: { kind: 'scope' } });
  const { added, changed, removed, restored, unchanged } = applied;
  result.source = { added, changed, removed, restored, unchanged };
  const piecesOf = (keys: string[]) => keys.map((k) => applied.byKey.get(k)!);

  const sectionRows = await tx.section.findMany({ where: { screenId: screenDbId } });
  const existingRows = await tx.node.findMany({ where: { screenId: screenDbId, externalKey: { not: null } }, include: nodeInclude });
  const links = await LinkIndex.load(
    tx,
    projectId,
    [{ kind: 'screen', id: screenDbId }, ...sectionRows.map((r) => ({ kind: 'section' as const, id: r.id })), ...existingRows.map((r) => ({ kind: 'node' as const, id: r.id }))],
    [...applied.byKey.values()].map((p) => p.id),
  );
  const decide: Decide = (el, pieceKeys, hashes) => {
    const pieces = piecesOf(pieceKeys);
    const verdict = decideRow({
      exists: el !== null,
      ...hashes,
      hasRewrittenLinks: el !== null && links.isOwned(el),
      allPiecesCoveredByOthers: allCovered(pieces.map((p) => p.id), links.coveredByOthers(el)),
    });
    return { verdict, pieces, legacyFileUnchanged: hashes.importHash === hashes.wantHash || hashes.importHash === hashes.legacyWantHash };
  };
  const settle: Settle = (el, d, alwaysVerbatim) => links.settle(tx, { projectId, syncId: sync.id, el, ...d, alwaysVerbatim });

  const reason = `import ${bundle.source.path} ${bundle.screen.version ?? ''} (${bundle.source.sha256.slice(0, 8)})`.replace(/\s+/g, ' ').slice(0, 500);
  await withScreenVersions(tx, [screenDbId], { actorId: actor.id, source: 'import', reason }, async () => {
    await applyScreenFields({ tx, screen, screenIsNew, bundle, result, decide, settle, piecesOf });

    // 2. Designs by key.
    const designByKey = await applyDesigns({ tx, actor, screenDbId, bundle, prepared, recordedRevisions, result });

    // 3. Sections.
    const { sectionIds, doomedSections } = await applySections({ tx, actor, screenDbId, bundle, primaryLanguage, sectionRows, links, result, decide, settle });

    // 4. Items and rules.
    const nodes = await applyNodes({
      tx, actor, projectId, screenDbId, bundle, primaryLanguage, sectionIds, designByKey, existingRows, links, piecesOf, result, decide, settle,
    });
    const { targets, changeRequestId, changedIds } = nodes;

    // 5. ACs and questions, read before the vanished nodes go (that cascades their AC targets).
    const allSectionIds = new Map(sectionRows.filter((r) => !doomedSections.includes(r.id)).map((r) => [r.code, r.id] as const));
    for (const [code, id] of sectionIds) allSectionIds.set(code, id);
    const acqCtx = {
      tx, actor, projectId, screenDbId, screenId: bundle.screen.screenId, bundle, primaryLanguage,
      sectionIds: allSectionIds, targets, changeRequestId, counts, result, syncId: sync.id, pieces: applied.byKey,
    };
    await applyAcs(acqCtx);
    await applyQuestions(acqCtx);

    const doomed = await removeVanishedNodes({ tx, projectId, syncId: sync.id, links, result, nodes });
    if (doomedSections.length) await tx.section.deleteMany({ where: { id: { in: doomedSections } } });

    result.handMade = await tx.node.count({ where: { screenId: screenDbId, externalKey: null } });
    if (changedIds.length || doomed.length) await publishScreenChange(tx, screenDbId, 'nodes.bulk', { userId: actor.id, via });
    await publishScreenChange(tx, screenDbId, 'screen.changed', { userId: actor.id, via });
  });

  Object.assign(result, await importSourceReport(tx, { projectId, scope: bundle.screen.screenId }));
  return result;
}
