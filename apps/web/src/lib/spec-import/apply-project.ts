// Applies the project-level part of an import (design 5, 7.2, 7.6): shared specs, the project
// overview body and the actors. One transaction, the caller's; a dry run rolls it back.
//
// The source pieces first (scope `''`): a whole-folder bundle (`complete`) removes every project
// piece it did not send, a partial one only those of the files it read. Then each row is decided
// by its hashes and its links to the pieces (decide.ts, design 2026-12-22-spec-rewrite §5.3), as
// the screen rows are: verbatim rows follow the file, rows edited in Canonspec become rewritten
// and are never overwritten (stale when their pieces change).
//
// New shared specs, the overview and actors are written with the transaction client, keeping
// the invariants their cores protect: `CS-nn` codes (nextSharedSpecCode), the approved-overview
// lock, actor order. A changed shared spec goes through `updateSharedSpecInTx` (the core's own
// in-transaction write: screens locked, change requests settled, the new text fanned out to items
// a person linked by hand); the import only adds its hash.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { mergeLoc, trimLoc, type LocMap } from '@canonspec/shared';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { LinkIndex, type ElementKind, type ElementRef, type StaleRef } from '@/lib/source/links';
import { applyPieces, upsertSync } from '@/lib/source/pieces';
import { importSourceReport } from '@/lib/reading/status';
import { lockProjectSource } from '@/lib/source/project-lock';
import { languageConfigFor } from '@/lib/spec-write/project-language';
import { assertOverviewEditable } from '@/lib/spec-write/narrative-lock';
import { nextSharedSpecCode, updateSharedSpecInTx } from '@/lib/spec-write/shared-spec-core';
import { emptyCounts, ImportRefusedError, type KindCounts } from './apply-screen';
import type { ProjectBundle } from './bundle-schema';
import { allCovered, decideRow, type RowVerdict } from './decide';
import { importRowHash, type ImportRowRef } from './hash';
import { resolveKeyRefs, type KeyTargets } from './refs';

/**
 * - `sharedSpecs` / `actors`: rows edited in Canonspec (rewritten) count as `unchanged`.
 * - `overview`: `rewritten` = owned by the reading layer (edited in Canonspec): left as it is.
 * - `skipped`: rows not written, with the reason (`<key>: …`): a shared file with no text, or a
 *   new row every piece of which another element rewrote (not created).
 * - `covered`: existing rows every piece of which another element rewrote. They stay as they are
 *   (a `key:` reference or a linked item may point at them) and are not in the counts.
 * - `source`: what the sync did to the project pieces. `newlyRewritten`: rows this import found
 *   edited in Canonspec. `stale`, `uncovered` (`docs/screen-flow#*` among them until a flow is
 *   written), `notRewritten`, `staleDropped`: the project parts' reading status after the import
 *   (`importSourceReport`; design 2026-12-22-spec-rewrite §5.3, §5.10).
 */
export interface ProjectImportResult {
  sharedSpecs: KindCounts;
  actors: KindCounts;
  overview: 'none' | 'created' | 'updated' | 'unchanged' | 'rewritten';
  skipped: string[];
  covered: ImportRowRef[];
  /** Imported rows that are no longer in the bundle; they stay (a verbatim one keeps its links to the removed pieces). */
  keptNotInFile: { kind: string; key: string }[];
  /** Items a person linked to a shared spec that this import rewrote; they got the new text. */
  sharedLinkedItems: number;
  unresolved: string[];
  source: { added: string[]; changed: string[]; removed: string[]; restored: string[]; unchanged: number };
  newlyRewritten: ImportRowRef[];
  stale: StaleRef[];
  uncovered: string[];
  notRewritten: string[];
  staleDropped: string[];
}

class DryRunRollback extends Error {
  constructor(readonly result: ProjectImportResult) {
    super('dry run');
  }
}

const json = (loc: LocMap) => trimLoc(loc) as unknown as Prisma.InputJsonValue;
const textOf = (loc: unknown, lang: string): string => {
  const v = (loc as Record<string, unknown> | null)?.[lang];
  return typeof v === 'string' ? v : '';
};

// Edit-detection hashes: the same content as 1a's, so one definition reads both.
const sharedHash = (name: string, logic: string) => importRowHash('shared', { name, logic });
const actorHash = (name: string, description: string) => importRowHash('actor', { name, description });
const overviewHash = (body: string) => importRowHash('overview', { body });

/** The overview names every roles-table row, each actor its own row: neither replaces the other, so their links cover nothing for each other. */
const OVERVIEW_KINDS: ReadonlySet<ElementKind> = new Set(['overview', 'actor']);
const COVERED = 'every source piece is rewritten by another element';

export async function applyProjectBundle(
  tx: PrismaTx,
  actor: SessionUser,
  projectId: string,
  bundle: ProjectBundle,
): Promise<ProjectImportResult> {
  // Before anything is read: a reading write or ack of the project parts waits, or is waited for.
  await lockProjectSource(tx, projectId);
  const { primaryLanguage: lang } = await languageConfigFor(tx, { projectId });
  const result: ProjectImportResult = {
    sharedSpecs: emptyCounts().designs,
    actors: emptyCounts().designs,
    overview: 'none',
    skipped: [],
    covered: [],
    keptNotInFile: [],
    sharedLinkedItems: 0,
    unresolved: [],
    source: { added: [], changed: [], removed: [], restored: [], unchanged: 0 },
    newlyRewritten: [],
    stale: [],
    uncovered: [],
    notRewritten: [],
    staleDropped: [],
  };
  const unresolved = new Set<string>();

  // ---- the pieces, then every row is decided by its links to them ----
  const sync = await upsertSync(tx, projectId, bundle.sync);
  const applied = await applyPieces(tx, {
    projectId,
    scope: '',
    screenDbId: null,
    syncId: sync.id,
    pieces: bundle.pieces,
    remove: bundle.complete ? { kind: 'scope' } : { kind: 'files', files: bundle.files },
  });
  const { added, changed, removed, restored, unchanged } = applied;
  result.source = { added, changed, removed, restored, unchanged };
  const piecesOf = (keys: string[]) => keys.map((k) => applied.byKey.get(k)!);

  const existing = await tx.sharedSpec.findMany({ where: { projectId, externalKey: { not: null } } });
  let overview = bundle.overview ? await tx.projectOverview.findUnique({ where: { projectId } }) : null;
  if (bundle.overview && !overview) overview = await tx.projectOverview.create({ data: { projectId } });
  const actors = overview ? await tx.actor.findMany({ where: { overviewId: overview.id } }) : [];
  const links = await LinkIndex.load(
    tx,
    projectId,
    [
      ...existing.map((s): ElementRef => ({ kind: 'shared', id: s.id })),
      ...(overview ? [{ kind: 'overview' as const, id: overview.id }] : []),
      ...actors.map((a): ElementRef => ({ kind: 'actor', id: a.id })),
    ],
    [...applied.byKey.values()].map((p) => p.id),
  );
  /** The sync rule for one row (`el` null: not created yet). One hash definition: `importHash` is read as is. */
  const decide = (
    el: ElementRef | null,
    pieceKeys: string[],
    hashes: { rowHash: string | null; wantHash: string; importHash: string | null },
    ignoreKinds?: ReadonlySet<ElementKind>,
  ) => {
    const pieces = piecesOf(pieceKeys);
    const verdict: RowVerdict = decideRow({
      exists: el !== null,
      ...hashes,
      hasRewrittenLinks: el !== null && links.isOwned(el),
      allPiecesCoveredByOthers: allCovered(pieces.map((p) => p.id), links.coveredByOthers(el, ignoreKinds)),
    });
    return { verdict, pieces, legacyFileUnchanged: hashes.importHash === hashes.wantHash };
  };
  const settle = (el: ElementRef, d: ReturnType<typeof decide>) => links.settle(tx, { projectId, syncId: sync.id, el, ...d });

  // ---- shared specs ----
  const byKey = new Map(existing.map((s) => [s.externalKey as string, s]));
  const keysInBundle = new Set(bundle.sharedSpecs.map((s) => s.key));
  // An emptied file: shared specs need text (the core refuses empty logic), so it is skipped and its row stays as it is.
  const empty = new Set(bundle.sharedSpecs.filter((s) => !s.logic.trim()).map((s) => s.key));
  // A new one all of whose pieces another element rewrote is not created.
  const covered = new Set(
    bundle.sharedSpecs
      .filter((s) => !byKey.has(s.key) && !empty.has(s.key) && decide(null, s.pieces, { rowHash: null, wantHash: '', importHash: null }).verdict === 'covered')
      .map((s) => s.key),
  );
  // Ids first, so a shared spec can link to another one created by the same bundle.
  const idOf = new Map<string, string>();
  for (const s of bundle.sharedSpecs) if (byKey.has(s.key) || (!empty.has(s.key) && !covered.has(s.key))) idOf.set(s.key, byKey.get(s.key)?.id ?? randomUUID());
  const targets: KeyTargets = new Map();
  for (const s of existing) targets.set(`shared/${s.externalKey}`, { kind: 'shared', id: s.id });
  for (const [key, id] of idOf) targets.set(`shared/${key}`, { kind: 'shared', id });

  let codeCursor: number | null = null;
  const nextCode = async () => {
    if (codeCursor === null) codeCursor = Number.parseInt((await nextSharedSpecCode(tx, projectId)).slice(3), 10);
    return `CS-${String(codeCursor++).padStart(2, '0')}`;
  };

  for (const s of bundle.sharedSpecs) {
    const name = s.name.trim() || s.key;
    const resolved = resolveKeyRefs(s.logic, targets);
    for (const k of resolved.unresolved) unresolved.add(k);
    const logicText = resolved.text;
    const wantHash = sharedHash(name, logicText);
    const row = byKey.get(s.key);
    if (empty.has(s.key)) {
      result.skipped.push(`${s.key}: the file has no text; left as it is`);
      continue;
    }
    if (covered.has(s.key)) {
      result.skipped.push(`${s.key}: ${COVERED}; not created`);
      continue;
    }
    if (!row) {
      const id = idOf.get(s.key)!;
      await tx.sharedSpec.create({
        data: { id, projectId, code: await nextCode(), name, logic: json({ [lang]: logicText }), externalKey: s.key, importHash: wantHash },
      });
      await settle({ kind: 'shared', id }, { verdict: 'write', pieces: piecesOf(s.pieces), legacyFileUnchanged: false });
      result.sharedSpecs.created++;
      continue;
    }
    const el: ElementRef = { kind: 'shared', id: row.id };
    const current = sharedHash(row.name, textOf(row.logic, lang));
    const d = decide(el, s.pieces, { rowHash: current, wantHash, importHash: row.importHash });
    if (d.verdict === 'covered') {
      result.covered.push({ kind: 'shared', key: s.key });
      continue;
    }
    if (d.verdict === 'write') {
      const logicChanged = textOf(row.logic, lang) !== logicText;
      // The core's own write (screens locked first, change requests settled, fan-out to linked
      // items); the import only adds its hash.
      const patch = { ...(row.name !== name ? { name } : {}), ...(logicChanged ? { logic: { [lang]: logicText } } : {}) };
      if (patch.name !== undefined || patch.logic !== undefined) {
        const done = await updateSharedSpecInTx(tx, actor, row.id, patch, { via: 'agent', versionReason: 'import: shared spec updated' });
        if (logicChanged) result.sharedLinkedItems += done.updatedNodeIds.length;
      }
      await tx.sharedSpec.update({ where: { id: row.id }, data: { importHash: wantHash } });
      result.sharedSpecs.updated++;
    } else {
      if (d.verdict === 'unchanged' && row.importHash !== wantHash) await tx.sharedSpec.update({ where: { id: row.id }, data: { importHash: wantHash } });
      if (d.verdict === 'edited') result.newlyRewritten.push({ kind: 'shared', key: s.key });
      result.sharedSpecs.unchanged++;
    }
    await settle(el, d);
  }
  // A shared spec whose file is gone stays (1a), its links as they are: a rewritten one shows as stale.
  for (const row of existing) {
    if (!keysInBundle.has(row.externalKey as string)) result.keptNotInFile.push({ kind: 'shared', key: row.externalKey as string });
  }

  // ---- overview and actors ----
  if (bundle.overview && overview) {
    const ov = overview;
    // An approved overview blocks only when something is about to be written to it or its actors.
    let locked = false;
    const writable = async () => {
      if (locked) return;
      await assertOverviewEditable(tx, ov.id);
      locked = true;
    };

    const body = resolveKeyRefs(bundle.overview.body, targets);
    for (const k of body.unresolved) unresolved.add(k);
    const currentBody = textOf(ov.body, lang);
    const wantHash = overviewHash(body.text);
    const el: ElementRef = { kind: 'overview', id: ov.id };
    const d = decide(el, bundle.overview.pieces, { rowHash: overviewHash(currentBody), wantHash, importHash: ov.importHash }, OVERVIEW_KINDS);
    // A body nobody has written yet (the lazily created empty row) is not an edit.
    const untouched = currentBody === '' && ov.importHash === null && links.of(el).length === 0;
    if (untouched && d.verdict === 'edited') d.verdict = 'write';
    if (d.verdict === 'write') {
      await writable();
      await tx.projectOverview.update({
        where: { id: ov.id },
        data: { body: json(mergeLoc(ov.body as unknown as LocMap, { [lang]: body.text })), importHash: wantHash },
      });
      result.overview = untouched ? 'created' : 'updated';
    } else if (d.verdict === 'unchanged') {
      if (ov.importHash !== wantHash) await tx.projectOverview.update({ where: { id: ov.id }, data: { importHash: wantHash } });
      result.overview = 'unchanged';
    } else if (d.verdict === 'covered') {
      result.covered.push({ kind: 'overview', key: 'overview' });
      result.overview = 'unchanged';
    } else {
      if (d.verdict === 'edited') result.newlyRewritten.push({ kind: 'overview', key: 'overview' });
      result.overview = 'rewritten';
    }
    if (d.verdict !== 'covered') await settle(el, d);

    const actorByKey = new Map(actors.filter((a) => a.externalKey).map((a) => [a.externalKey as string, a]));
    const unkeyed = actors.filter((a) => !a.externalKey);
    const seen = new Set<string>();
    let order = actors.reduce((m, a) => Math.max(m, a.order), -1) + 1;
    for (const a of bundle.overview.actors) {
      const name = a.name.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const description = resolveKeyRefs(a.description ?? '', targets);
      for (const k of description.unresolved) unresolved.add(k);
      const want = actorHash(name, description.text);
      let row = actorByKey.get(name);
      if (!row) {
        // A hand-made actor with the same primary-language name is adopted, not duplicated. Its
        // hash stays null, so unless its content already equals the file it counts as edited.
        const i = unkeyed.findIndex((u) => textOf(u.name, lang).trim() === name);
        if (i >= 0) {
          await writable();
          row = await tx.actor.update({ where: { id: unkeyed[i].id }, data: { externalKey: name } });
          unkeyed.splice(i, 1);
        }
      }
      if (!row) {
        const nd = decide(null, a.pieces, { rowHash: null, wantHash: want, importHash: null }, OVERVIEW_KINDS);
        if (nd.verdict === 'covered') {
          result.skipped.push(`actor ${name}: ${COVERED}; not created`);
          continue;
        }
        await writable();
        const created = await tx.actor.create({
          data: {
            overviewId: ov.id,
            name: json({ [lang]: name }),
            description: json(description.text ? { [lang]: description.text } : {}),
            order: order++,
            externalKey: name,
            importHash: want,
          },
        });
        await settle({ kind: 'actor', id: created.id }, nd);
        result.actors.created++;
        continue;
      }
      const ael: ElementRef = { kind: 'actor', id: row.id };
      const current = actorHash(textOf(row.name, lang), textOf(row.description, lang));
      const ad = decide(ael, a.pieces, { rowHash: current, wantHash: want, importHash: row.importHash }, OVERVIEW_KINDS);
      if (ad.verdict === 'covered') {
        result.covered.push({ kind: 'actor', key: name });
        continue;
      }
      if (ad.verdict === 'write') {
        await writable();
        await tx.actor.update({
          where: { id: row.id },
          data: {
            name: json(mergeLoc(row.name as unknown as LocMap, { [lang]: name })),
            description: json(mergeLoc(row.description as unknown as LocMap, { [lang]: description.text })),
            importHash: want,
          },
        });
        result.actors.updated++;
      } else {
        if (ad.verdict === 'unchanged' && row.importHash !== want) await tx.actor.update({ where: { id: row.id }, data: { importHash: want } });
        if (ad.verdict === 'edited') result.newlyRewritten.push({ kind: 'actor', key: name });
        result.actors.unchanged++;
      }
      await settle(ael, ad);
    }
    for (const a of actors) if (a.externalKey && !seen.has(a.externalKey)) result.keptNotInFile.push({ kind: 'actor', key: a.externalKey });
  }

  result.unresolved = [...unresolved];
  Object.assign(result, await importSourceReport(tx, { projectId, scope: '' }));
  return result;
}

/** The whole project import: one transaction; `dryRun` rolls it back and returns the same report. */
export async function importProjectBundle(
  actor: SessionUser,
  projectId: string,
  bundle: ProjectBundle,
  // `force` is unused: rows edited in Canonspec are never overwritten, and the MCP tool no longer takes it.
  opts: { force?: boolean; dryRun?: boolean },
): Promise<ProjectImportResult> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const out = await applyProjectBundle(tx, actor, projectId, bundle);
        if (opts.dryRun) throw new DryRunRollback(out);
        return out;
      },
      { timeout: 30_000 },
    );
  } catch (err) {
    if (err instanceof DryRunRollback) return err.result;
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && JSON.stringify(err.meta ?? {}).includes('externalKey')) {
      throw new ImportRefusedError('Another import of this project ran at the same time. Run it again.');
    }
    throw err;
  }
}
