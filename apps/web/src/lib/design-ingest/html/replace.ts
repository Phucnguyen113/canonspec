// Replacing HTML designs with a new version of their file (spec §3, §4), and the dry runs the
// preview tool uses. A section replaces the html design it matches (replace-match.ts) in place:
// same id, label and order, new image/size/source/candidate pool. Its anchors go through rule B
// (reconcileHtmlDesign); items named by data-spec-id that nothing anchors yet are auto-anchored.
// Sections matching nothing become new designs. All or nothing.
//
//   width, note -> screen pre-check -> match (refuse before render) -> render -> files (tmp PNGs,
//   new PNGs, new HTML, revision PNGs) -> one transaction (screen lock, design locks, plan,
//   revisions, writes) -> rename tmp PNGs -> remove HTML files nothing references any more
//
// Every replaced design that changed gets a 'replaced' revision (after its lazy baseline); a
// created one its 'created' revision. A dry run does the same reads and planning without the
// locks and writes nothing.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import {
  isPositionalHtmlId,
  planAutoAnchor,
  reconcileHtmlDesign,
  type BBoxPercent,
  type HtmlItemFacts,
  type HtmlPoolCandidate,
  type HtmlReconcileAction,
} from '@screen-spec/shared';
import type { Prisma } from '@/generated/prisma/client';
import { screenFingerprint, type PrismaClientOrTx } from '@/lib/agent-spec/build-input';
import {
  poolOf,
  recordOverwriteInTx,
  settleRevisionImages,
  stageBaselineImage,
  stageRevisionImage,
  type RecordedRevision,
  type RevisionImage,
} from '@/lib/design-history/record';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { publishScreenEvent } from '@/lib/realtime/publish';
import type { ActorRef } from '@/lib/realtime/protocol';
import { assertScreenEditable } from '@/lib/screen-editable';
import { designHtmlPath, designImagePath } from '@/lib/uploads';
import { IngestError } from '../errors';
import { insertDesignWithPool, nextDesignOrder, resolveTarget, writeFilesThenTransact, type StagedFile } from '../persist';
import { candidateRows } from '../prepare';
import { advisoryLockKeys } from '../resync';
import { autoAnchorInTx, type AutoAnchorResult } from './auto-anchor';
import { assertHtmlWidth, renderHtmlForScreen, type CreateHtmlDesignsInput, type PreparedDesign } from './create';
import type { renderHtmlSections } from './render';
import { matchSectionsToDesigns, type SectionMatch } from './replace-match';
import { removeUnusedHtml } from './unused-source';

export interface ReplaceHtmlDesignsInput extends Omit<CreateHtmlDesignsInput, 'target'> {
  screenId: string;
  /** sourceHash of the version the caller edited; every replaced design must still have it. */
  expectedSourceHash?: string;
  /** { section label: design id } — wins over label matching. */
  map?: Record<string, string>;
  /** Plan and render only: nothing is written. */
  dryRun?: boolean;
  /** Stored on each replaced design's revision: trimmed, empty = none, at most NOTE_MAX characters. */
  note?: string;
  /** Restore only (design-history/restore.ts): records the replaced design's revision as a revert. */
  revision?: { kind: 'reverted'; revertedFrom: number };
}

export const NOTE_MAX = 500;

export interface DesignReconcile {
  designId: string;
  kept: string[];
  demoted: { nodeId: string; before: HtmlItemFacts; after: HtmlItemFacts }[];
  stale: string[];
  rematched: string[];
  /** Moved onto html:node:<id>. before/after only when a confirmed anchor became suggested because
   * its element changed (or could not be compared). */
  upgraded: { nodeId: string; anchorStatus: 'confirmed' | 'suggested'; before?: HtmlItemFacts; after?: HtmlItemFacts }[];
}

export interface ReplaceHtmlDesignsResult {
  designs: { id: string; label: string; action: 'replaced' | 'created'; width: number; height: number; candidateCount: number }[];
  /** The screen's html designs the file does not touch. */
  untouched: { id: string; label: string }[];
  reconcile: DesignReconcile[];
  anchoring: AutoAnchorResult;
  newFingerprint: string | null;
  warnings: string[];
  /** dryRun only. */
  rendered?: RenderedPreview[];
  /** dryRun only: the sourceHash every matched design has, to send back as expectedSourceHash when
   * applying; null when none is matched or they differ (then no single hash guards the apply). */
  sourceHash?: string | null;
}

export interface RenderedPreview {
  label: string;
  png: Buffer;
  width: number;
  height: number;
  candidateCount: number;
}

type Deps = { render?: typeof renderHtmlSections };

const SOURCE_CHANGED = 'This design was replaced by someone else while you were editing it. Read it again with get_design_html.';
const DESIGNS_CHANGED = 'The screen’s designs changed while the file was rendering. Try again.';
const BUSY = 'One of these designs is being replaced or resynced right now. Try again in a moment.';

export async function replaceDesignsFromHtml(input: ReplaceHtmlDesignsInput, deps: Deps = {}): Promise<ReplaceHtmlDesignsResult> {
  assertHtmlWidth(input.width);
  const note = noteOf(input.note);
  // Refuses an approved screen before any render; the transaction checks again.
  const { screenId } = await resolveTarget({ kind: 'existing', screenId: input.screenId });
  const existing = await designsOf(prisma, screenId);
  let expected: SectionMatch & { ok: true } = { ok: true, pairs: [], untouched: [] };
  const { designs, warnings, sourceHash } = await renderHtmlForScreen(
    {
      ...input,
      screenId,
      // A file matching nothing (or ambiguously) is refused before it costs a render.
      beforeRender: (labels) => {
        expected = matchOrRefuse(labels, existing, input.map);
        input.beforeRender?.();
      },
    },
    deps,
  );
  const options = { screenId, prepared: designs, expected, expectedSourceHash: input.expectedSourceHash, map: input.map };

  if (input.dryRun) {
    const plan = await planReplace(prisma, options);
    const anchoring = { anchored: plan.anchorPlan.anchor.map(({ nodeId, designId }) => ({ nodeId, designId })), skipped: plan.anchorPlan.skipped };
    const result = resultOf(plan, anchoring, null, warnings);
    return {
      ...result,
      sourceHash: commonSourceHash(plan),
      rendered: result.designs.map((d, at) => ({ label: d.label, png: designs[at].png, width: d.width, height: d.height, candidateCount: d.candidateCount })),
    };
  }

  // Files first (as create and resync do): a replaced design's image goes to a tmp file renamed
  // over the old one after commit; a created design's image and the HTML go straight in place.
  // A failed transaction removes every file written here.
  const tmpPaths = new Map<string, string>();
  const files: StagedFile[] = [{ path: designHtmlPath(screenId, sourceHash), data: input.html, shared: true }];
  // Created designs' 'created' revisions (by prepared design id); replaced designs' 'replaced'
  // revisions and lazy baselines (by design id; a baseline copies the current image, so it is
  // staged before the new image is renamed over it).
  const revisionImages = new Map<string, RevisionImage>();
  const overwrites = new Map<string, { image: RevisionImage; baseline: RevisionImage | null }>();
  for (const { sectionAt, designId } of expected.pairs) {
    const d = designs[sectionAt];
    if (designId === null) {
      files.push({ path: designImagePath(screenId, d.id), data: d.png });
      const revisionImage = stageRevisionImage(screenId, d.png);
      revisionImages.set(d.id, revisionImage);
      files.push(revisionImage);
    } else {
      const tmp = `${designImagePath(screenId, designId)}.${randomUUID()}.tmp.png`;
      tmpPaths.set(designId, tmp);
      files.push({ path: tmp, data: d.png });
      const staged = { image: stageRevisionImage(screenId, d.png), baseline: await stageBaselineImage(screenId, designId) };
      overwrites.set(designId, staged);
      files.push(staged.image, ...(staged.baseline ? [staged.baseline] : []));
    }
  }

  const { plan, anchoring, newFingerprint, revisions } = await writeFilesThenTransact(files, async (tx) => {
    await assertScreenEditable(tx, screenId);
    const { projectId } = await tx.screen.findUniqueOrThrow({ where: { id: screenId }, select: { projectId: true } });
    const plan = await planReplace(tx, { ...options, lock: (ids) => lockDesigns(tx, ids) });
    // Before applyPlan overwrites them: a baseline records the pre-replace state.
    const overwritten = await recordReplacedInTx(tx, screenId, plan, sourceHash, { actor: input.actor, note, revision: input.revision, images: overwrites });
    const { changed: nodesChanged, revisions: created } = await applyPlan(tx, screenId, plan, sourceHash, { actor: input.actor, images: revisionImages });
    const revisions = [...overwritten, ...created];
    const anchoring = await autoAnchorInTx(tx, screenId, plan.autoDesigns, plan.requestedIds, plan.skipNodeIds);
    // Last in the transaction: listeners hear of the change only if it commits.
    await publishScreenEvent(tx, { projectId, screenId, kind: 'design.changed', actor: input.actor });
    if (nodesChanged || anchoring.anchored.length > 0) {
      await publishScreenEvent(tx, { projectId, screenId, kind: 'nodes.bulk', actor: input.actor });
    }
    const newFingerprint = await screenFingerprint(screenId, tx, { record: true });
    return { plan, anchoring, newFingerprint, revisions };
  });
  const stagedRevisionImages = [...revisionImages.values(), ...[...overwrites.values()].flatMap((o) => (o.baseline ? [o.image, o.baseline] : [o.image]))];
  await settleRevisionImages(stagedRevisionImages, revisions);

  // After commit. A failed rename leaves the tmp file as the only copy of the new image (the DB
  // already describes it), so it is not deleted.
  // Every rename is attempted, and the old HTML cleaned up, before a failure is reported.
  let swapFailed = false;
  for (const [designId, tmp] of tmpPaths) {
    try {
      await rename(tmp, designImagePath(screenId, designId));
    } catch (err) {
      swapFailed = true;
      console.error(`[html-replace] swapping in the new image of design ${designId} failed`, err);
    }
  }
  // The replaced designs' old files, and those of revisions pruned just now.
  await removeUnusedHtml(screenId, [...plan.entries.map((e) => e.row?.sourceHash ?? null), ...revisions.flatMap((r) => r?.prunedSourceHashes ?? [])]);
  if (swapFailed) throw new IngestError('image_swap_failed', 'The designs were replaced, but swapping in a new image failed.');

  return resultOf(plan, anchoring, newFingerprint, warnings);
}

function commonSourceHash(plan: ReplacePlan): string | null {
  const hashes = new Set(plan.entries.flatMap((e) => (e.row ? [e.row.sourceHash] : [])));
  const [only] = hashes;
  return hashes.size === 1 && only ? only : null;
}

/** What creating these sections would render and anchor; writes nothing. */
export async function previewCreateFromHtml(
  input: Omit<CreateHtmlDesignsInput, 'target'> & { screenId: string },
  deps: Deps = {},
): Promise<{ rendered: RenderedPreview[]; anchoring: { anchored: { nodeId: string; designId: string; designLabel: string }[]; skipped: AutoAnchorResult['skipped'] }; warnings: string[] }> {
  assertHtmlWidth(input.width);
  const { screenId } = await resolveTarget({ kind: 'existing', screenId: input.screenId });
  const { designs, warnings } = await renderHtmlForScreen({ ...input, screenId }, deps);
  const nodes = await prisma.node.findMany({ where: { screenId }, select: { id: true, specScope: true, designId: true } });
  const plan = planAutoAnchor({
    nodes,
    designs: designs.map((d) => ({ designId: d.id, candidateIds: d.candidates.map((c) => c.figmaNodeId) })),
    requestedIds: requestedIdsOf(designs),
  });
  return {
    rendered: designs.map((d) => ({ label: d.label, png: d.png, width: d.width, height: d.height, candidateCount: d.candidates.length })),
    // Every design here is new: its id is a throwaway, so the label is how a caller names it.
    anchoring: {
      anchored: plan.anchor.map(({ nodeId, designId }) => ({ nodeId, designId, designLabel: designs.find((d) => d.id === designId)!.label })),
      skipped: plan.skipped,
    },
    warnings,
  };
}

// ---- planning (shared by the dry run and the transaction) ----

interface PlanOptions {
  screenId: string;
  prepared: PreparedDesign[];
  /** The match made before rendering: the files on disk were laid out from it. */
  expected: SectionMatch & { ok: true };
  expectedSourceHash?: string;
  map?: Record<string, string>;
  /** Takes the per-design locks (transaction only). */
  lock?: (designIds: string[]) => Promise<void>;
}

type DesignWithPool = Prisma.DesignGetPayload<{ include: { figmaSnapshot: { include: { candidates: true } } } }>;

interface PlanEntry {
  prepared: PreparedDesign;
  /** The design replaced; null = created. */
  row: DesignWithPool | null;
  /** Where its anchored nodes point now (figmaNodeId by node id, null = hand-drawn). */
  anchoredIds: Map<string, string | null>;
  /** Where they point once the actions are applied. */
  endState: Map<string, string>;
  actions: HtmlReconcileAction[];
  /** Stale anchors that let go of their positional id (see releasesElement). */
  released: string[];
}

interface ReplacePlan {
  entries: PlanEntry[];
  untouched: { id: string; label: string }[];
  /** Section order; created designs carry their new id. snapshotId is filled in by applyPlan. */
  autoDesigns: { designId: string; snapshotId: string; candidateIds: string[] }[];
  requestedIds: string[];
  /** Every node rule B decided for: auto-anchor leaves them alone. */
  skipNodeIds: string[];
  anchorPlan: ReturnType<typeof planAutoAnchor>;
}

async function planReplace(db: PrismaClientOrTx, opts: PlanOptions): Promise<ReplacePlan> {
  const { screenId, prepared, expected } = opts;
  const match = matchOrRefuse(prepared.map((d) => d.label), await designsOf(db, screenId), opts.map);
  if (!samePairs(match, expected)) throw new IngestError('busy', DESIGNS_CHANGED);
  const replacedIds = match.pairs.flatMap((p) => (p.designId === null ? [] : [p.designId]));
  await opts.lock?.(replacedIds);

  const rows = await db.design.findMany({
    where: { id: { in: replacedIds }, screenId, source: 'html' },
    include: { figmaSnapshot: { include: { candidates: true } } },
  });
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const entries: PlanEntry[] = [];
  for (const { sectionAt, designId } of match.pairs) {
    const d = prepared[sectionAt];
    if (designId === null) {
      entries.push({ prepared: d, row: null, anchoredIds: new Map(), endState: new Map(), actions: [], released: [] });
      continue;
    }
    const row = rowById.get(designId);
    if (!row) throw new IngestError('busy', DESIGNS_CHANGED);
    if (opts.expectedSourceHash !== undefined && row.sourceHash !== opts.expectedSourceHash) {
      throw new IngestError('source_changed', SOURCE_CHANGED);
    }
    const anchored = await db.node.findMany({ where: { designId }, select: { id: true, figmaNodeId: true, anchorStatus: true }, orderBy: { id: 'asc' } });
    const actions = reconcileHtmlDesign({
      anchoredNodes: anchored.map((n) => ({ nodeId: n.id, figmaNodeId: n.figmaNodeId, anchorStatus: n.anchorStatus })),
      oldPool: (row.figmaSnapshot?.candidates ?? []).map((c) => ({
        figmaNodeId: c.figmaNodeId,
        bbox: c.bbox as unknown as BBoxPercent,
        figmaName: c.figmaName,
        textContent: c.textContent,
        itemType: c.itemType,
        contentSig: c.contentSig,
      })),
      newPool: d.candidates.map(
        (c): HtmlPoolCandidate => ({
          figmaNodeId: c.figmaNodeId,
          bbox: c.bbox,
          figmaName: c.figmaName,
          textContent: c.textContent ?? null,
          itemType: c.itemType,
          contentSig: c.contentSig ?? null,
        }),
      ),
      oldFrame: { width: row.width, height: row.height },
      newFrame: { width: d.width, height: d.height },
    });
    const anchoredIds = new Map(anchored.map((n) => [n.id, n.figmaNodeId]));
    const released = actions.filter((a) => releasesElement(a, anchoredIds.get(a.nodeId) ?? null)).map((a) => a.nodeId);
    entries.push({
      prepared: d,
      row,
      anchoredIds,
      endState: endStateOf(row.label, anchored, actions, new Set(released)),
      actions,
      released,
    });
  }

  const autoDesigns = entries.map((e) => ({
    designId: e.row?.id ?? e.prepared.id,
    snapshotId: e.row?.figmaSnapshot?.id ?? '',
    candidateIds: e.prepared.candidates.map((c) => c.figmaNodeId),
  }));
  const requestedIds = requestedIdsOf(prepared);
  const skipNodeIds = entries.flatMap((e) => e.actions.map((a) => a.nodeId));
  const nodes = await db.node.findMany({ where: { screenId }, select: { id: true, specScope: true, designId: true } });
  const anchorPlan = planAutoAnchor({ nodes, designs: autoDesigns, requestedIds, skipNodeIds });
  // An auto-anchor lands on html:node:<its own id>; rule B may have left another item there.
  for (const a of anchorPlan.anchor) {
    const entry = entries.find((e) => e.row?.id === a.designId);
    if (entry && [...entry.endState.values()].includes(a.figmaNodeId)) throw sharedCandidate(entry.row!.label, a.figmaNodeId);
  }
  return { entries, untouched: match.untouched, autoDesigns, requestedIds, skipNodeIds, anchorPlan };
}

function matchOrRefuse(labels: string[], existing: { id: string; label: string; source: string }[], map?: Record<string, string>): SectionMatch & { ok: true } {
  const match = matchSectionsToDesigns(labels.map((label) => ({ label })), existing, map);
  if (match.ok) return match;
  const code = match.reason === 'duplicate_existing_label' || match.reason === 'duplicate_section_label' ? 'replace_duplicate_label' : 'replace_no_match';
  throw new IngestError(code, match.detail);
}

const designsOf = (db: PrismaClientOrTx, screenId: string) =>
  db.design.findMany({ where: { screenId }, select: { id: true, label: true, source: true }, orderBy: [{ order: 'asc' }, { id: 'asc' }] });

function samePairs(a: SectionMatch & { ok: true }, b: SectionMatch & { ok: true }): boolean {
  return a.pairs.length === b.pairs.length && a.pairs.every((p, at) => p.sectionAt === b.pairs[at].sectionAt && p.designId === b.pairs[at].designId);
}

function requestedIdsOf(designs: PreparedDesign[]): string[] {
  return [...new Set(designs.flatMap((d) => [...d.requestedIds]))];
}

/** A stale anchor (gone stale now, or already) still on a positional id lets go of it: the path is
 * reissued on every upload, so the new pool usually has an unrelated element under the same id,
 * which board picks and list_design_candidates would show as this item's. Bbox and design stay. */
function releasesElement(a: HtmlReconcileAction, figmaNodeId: string | null): boolean {
  return (a.type === 'markStale' || a.type === 'untouched') && figmaNodeId !== null && isPositionalHtmlId(figmaNodeId);
}

/** Where each anchored node points once the actions are applied. Node.@@unique([designId,
 * figmaNodeId]) allows one node per element: two landing on the same one are refused in words
 * rather than left to fail the write. */
function endStateOf(label: string, anchored: { id: string; figmaNodeId: string | null }[], actions: HtmlReconcileAction[], released: Set<string>): Map<string, string> {
  const byNode = new Map(actions.map((a) => [a.nodeId, a]));
  const end = new Map<string, string>();
  const taken = new Set<string>();
  for (const n of anchored) {
    if (released.has(n.id)) continue;
    const a = byNode.get(n.id);
    const id = a && 'figmaNodeId' in a ? a.figmaNodeId : n.figmaNodeId;
    if (id === null) continue;
    if (taken.has(id)) throw sharedCandidate(label, id);
    taken.add(id);
    end.set(n.id, id);
  }
  return end;
}

function sharedCandidate(label: string, figmaNodeId: string): IngestError {
  return new IngestError('duplicate', `Two spec items would be anchored to the same element (${figmaNodeId}) of "${label}". Re-anchor one of them, then replace again.`);
}

async function lockDesigns(tx: PrismaTx, designIds: string[]): Promise<void> {
  for (const designId of designIds) {
    const [key1, key2] = advisoryLockKeys(designId);
    const [{ acquired }] = await tx.$queryRaw<[{ acquired: boolean }]>`SELECT pg_try_advisory_xact_lock(${key1}, ${key2}) AS acquired`;
    if (!acquired) throw new IngestError('busy', BUSY);
  }
}

// ---- writing ----

function noteOf(note: string | undefined): string | null {
  const trimmed = note?.trim() ?? '';
  if (trimmed.length > NOTE_MAX) throw new IngestError('invalid', `The note is ${trimmed.length} characters long; keep it to ${NOTE_MAX}.`);
  return trimmed === '' ? null : trimmed;
}

/** Each replaced design's lazy baseline and 'replaced' revision (images by design id). Runs before
 * applyPlan, while the design rows still hold the pre-replace size and pool. */
async function recordReplacedInTx(
  tx: PrismaTx,
  screenId: string,
  plan: ReplacePlan,
  sourceHash: string,
  opts: { actor: ActorRef; note: string | null; revision?: ReplaceHtmlDesignsInput['revision']; images: Map<string, { image: RevisionImage; baseline: RevisionImage | null }> },
): Promise<RecordedRevision[]> {
  const recorded: RecordedRevision[] = [];
  for (const { prepared, row } of plan.entries) {
    if (!row) continue;
    const { image, baseline } = opts.images.get(row.id)!;
    const input = {
      designId: row.id,
      screenId,
      label: row.label,
      kind: opts.revision?.kind ?? ('replaced' as const),
      revertedFrom: opts.revision?.revertedFrom ?? null,
      via: opts.actor.via,
      actorId: opts.actor.userId,
      width: prepared.width,
      height: prepared.height,
      sourceHash,
      sectionLabel: prepared.sectionLabel,
      renderWidth: prepared.renderWidth,
      note: opts.note,
      pool: poolOf(prepared.candidates),
      image,
    };
    recorded.push(...(await recordOverwriteInTx(tx, input, baseline)));
  }
  return recorded;
}

/** Pools first, then anchors (a node may move onto a candidate another node is leaving), then
 * the created designs (each with its 'created' revision, image from `created.images` by prepared
 * id). Fills in autoDesigns' snapshot ids. `changed`: an anchor changed. */
async function applyPlan(
  tx: PrismaTx,
  screenId: string,
  plan: ReplacePlan,
  sourceHash: string,
  created: { actor: ActorRef; images: Map<string, RevisionImage> },
): Promise<{ changed: boolean; revisions: (RecordedRevision | null)[] }> {
  const poolVersion = new Date();
  for (const [at, { prepared, row }] of plan.entries.entries()) {
    if (!row) continue;
    let snapshotId = row.figmaSnapshot?.id;
    if (snapshotId) {
      await tx.figmaCandidate.deleteMany({ where: { snapshotId } });
      await tx.figmaSnapshot.update({ where: { id: snapshotId }, data: { poolVersion } });
    } else {
      snapshotId = (await tx.figmaSnapshot.create({ data: { designId: row.id, poolVersion } })).id;
    }
    await tx.figmaCandidate.createMany({ data: candidateRows(prepared.candidates).map((c) => ({ ...c, snapshotId })) });
    await tx.design.update({ where: { id: row.id }, data: { width: prepared.width, height: prepared.height, sourceHash } });
    plan.autoDesigns[at].snapshotId = snapshotId;
  }

  // Node.@@unique([designId, figmaNodeId]) is checked per row: a node moving onto the element
  // another node is leaving would collide mid-way although the end state is valid. So every node
  // that changes element lets go of its old one first.
  const moving = plan.entries.flatMap(({ row, actions, anchoredIds }) =>
    row ? actions.flatMap((a) => ('figmaNodeId' in a && a.figmaNodeId !== anchoredIds.get(a.nodeId) ? [a.nodeId] : [])) : [],
  );
  if (moving.length > 0) await tx.node.updateMany({ where: { id: { in: moving } }, data: { figmaNodeId: null } });

  let changed = false;
  for (const { prepared, row, actions, released } of plan.entries) {
    if (!row) continue;
    const zOrderOf = new Map(prepared.candidates.map((c) => [c.figmaNodeId, c.zOrder]));
    const staleIds = actions.filter((a) => a.type === 'markStale').map((a) => a.nodeId);
    if (staleIds.length > 0) {
      // Like a Figma resync: bbox, design and (a stable) figmaNodeId stay where the element was.
      await tx.node.updateMany({ where: { id: { in: staleIds } }, data: { anchorStatus: 'stale', anchorConfirmedVia: null, anchorReviewNote: null } });
      changed = true;
    }
    if (released.length > 0) {
      await tx.node.updateMany({ where: { id: { in: released } }, data: { figmaNodeId: null } });
      changed = true;
    }
    for (const a of actions) {
      if (a.type === 'untouched' || a.type === 'markStale') continue;
      const anchorStatus = a.type === 'keep' || a.type === 'upgrade' ? a.anchorStatus : 'suggested';
      await tx.node.update({
        where: { id: a.nodeId },
        data: {
          figmaNodeId: a.figmaNodeId,
          bbox: a.bbox as unknown as Prisma.InputJsonValue,
          figmaName: a.figmaName,
          textContent: a.textContent,
          ...(zOrderOf.has(a.figmaNodeId) ? { zOrder: zOrderOf.get(a.figmaNodeId) } : {}),
          anchorStatus,
          // Kept / upgraded-to-confirmed anchors keep whoever vouched for them (and the reviewer's
          // note); anything that is no longer confirmed loses both.
          ...(anchorStatus === 'confirmed' ? {} : { anchorConfirmedVia: null, anchorReviewNote: null }),
        },
      });
      changed = true;
    }
  }

  const createdEntries = plan.entries.flatMap((e, at) => (e.row ? [] : [{ prepared: e.prepared, at }]));
  const revisions: (RecordedRevision | null)[] = [];
  if (createdEntries.length > 0) {
    const first = await nextDesignOrder(tx, screenId);
    for (const [n, { prepared, at }] of createdEntries.entries()) {
      const inserted = await insertDesignWithPool(tx, {
        designId: prepared.id,
        screenId,
        label: prepared.label,
        order: first + n,
        source: 'html',
        sourceHash,
        figma: null,
        width: prepared.width,
        height: prepared.height,
        candidates: prepared.candidates,
        revision: {
          image: created.images.get(prepared.id)!,
          via: created.actor.via,
          actorId: created.actor.userId,
          sectionLabel: prepared.sectionLabel,
          renderWidth: prepared.renderWidth,
        },
      });
      plan.autoDesigns[at].snapshotId = inserted.snapshotId!;
      revisions.push(inserted.revision);
    }
  }
  return { changed, revisions };
}

function resultOf(plan: ReplacePlan, anchoring: AutoAnchorResult, newFingerprint: string | null, warnings: string[]): ReplaceHtmlDesignsResult {
  return {
    designs: plan.entries.map(({ prepared, row }) => ({
      id: row?.id ?? prepared.id,
      label: row?.label ?? prepared.label,
      action: row ? 'replaced' : 'created',
      width: prepared.width,
      height: prepared.height,
      candidateCount: prepared.candidates.length,
    })),
    untouched: plan.untouched,
    reconcile: plan.entries.flatMap(({ row, actions }) => (row ? [reconcileOf(row.id, actions)] : [])),
    anchoring,
    newFingerprint,
    warnings,
  };
}

function reconcileOf(designId: string, actions: HtmlReconcileAction[]): DesignReconcile {
  const r: DesignReconcile = { designId, kept: [], demoted: [], stale: [], rematched: [], upgraded: [] };
  for (const a of actions) {
    if (a.type === 'keep') r.kept.push(a.nodeId);
    else if (a.type === 'demote') r.demoted.push({ nodeId: a.nodeId, before: a.before, after: a.after });
    else if (a.type === 'markStale') r.stale.push(a.nodeId);
    else if (a.type === 'rematch') r.rematched.push(a.nodeId);
    else if (a.type === 'upgrade') {
      r.upgraded.push({ nodeId: a.nodeId, anchorStatus: a.anchorStatus, ...(a.before && a.after ? { before: a.before, after: a.after } : {}) });
    }
  }
  return r;
}
