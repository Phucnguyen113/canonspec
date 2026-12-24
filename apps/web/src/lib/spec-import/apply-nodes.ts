// The items and rules of an imported screen bundle (nodes): their content and hashes, the loop
// that writes them by key, and the rows that left the file. writeNode also writes one row alone.
import 'server-only';
import { ITEM_TYPES, type BBoxPercent, type ItemType, type Loc, type LocMap, type SpecRevisionSnapshot, type SpecScope } from '@canonspec/shared';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';
import type { PrismaTx } from '@/lib/prisma';
import { createSpecItemInTx } from '@/lib/spec-write/spec-items-core';
import type { ElementRef, LinkIndex } from '@/lib/source/links';
import type { Decide, ImportKind, ScreenImportResult, Settle } from './apply-screen';
import type { ScreenBundle } from './bundle-schema';
import { allCovered } from './decide';
import { importRowHash } from './hash';
import { resolveKeyRefs, type KeyTargets } from './refs';

/** Imported items and rules: visible in the viewer and the export (a rule needs review/approved),
 * without claiming a person approved them. */
export const IMPORTED_NODE_STATUS = 'review';

export interface NodeContent {
  name: LocMap;
  type: string;
  section: string | null;
  design: string | null;
  bbox: { x: number; y: number; w: number; h: number } | null;
  required: boolean;
  min: string | null;
  max: string | null;
  default: string | null;
  formatPlaceholder: string | null;
  logic: LocMap;
}

const asBbox = (v: unknown): NodeContent['bbox'] => {
  if (!v || typeof v !== 'object') return null;
  const b = v as BBoxPercent;
  return { x: b.x, y: b.y, w: b.w, h: b.h };
};
const textOrNull = (v: string | number | undefined | null): string | null => (v === undefined || v === null || v === '' ? null : String(v));
/** The node's edit hash: its content without the geometry, which always follows the file. */
export const nodeHash = (c: NodeContent) => importRowHash('node', { ...c, design: undefined, bbox: undefined });
/** 1a's node hash (with the geometry): the edit test of a node that has no links yet. */
export const legacyNodeHash = (c: NodeContent) => importRowHash('node', c);
export const nodeInclude = { spec: true, section: { select: { code: true } }, design: { select: { externalKey: true } } } as const;
export type NodeRow = Prisma.NodeGetPayload<{ include: { spec: true; section: { select: { code: true } }; design: { select: { externalKey: true } } } }>;

export function contentOfRow(row: NodeRow): NodeContent {
  return {
    name: row.itemName as unknown as LocMap,
    type: row.itemType,
    section: row.section?.code ?? null,
    design: row.design?.externalKey ?? null,
    bbox: asBbox(row.bbox),
    required: row.spec?.required ?? false,
    min: row.spec?.min ?? null,
    max: row.spec?.max ?? null,
    default: row.spec?.default ?? null,
    formatPlaceholder: row.spec?.formatPlaceholder ?? null,
    logic: (row.spec?.logic ?? {}) as unknown as LocMap,
  };
}

export interface Desired {
  key: string;
  scope: SpecScope;
  order: number;
  pieces: string[];
  content: Omit<NodeContent, 'logic'> & { logic: string };
}

const prefixOf = (key: string) => key.replace(/-\d+$/, '');
const labelOf = (scope: string) => (scope === 'screen' ? 'rule' : 'item');

/**
 * Items and rules by key: creates, writes or keeps each one. Rows that left the file are left in
 * place for removeVanishedNodes, which the caller runs after the ACs and questions.
 */
export async function applyNodes(ctx: {
  tx: PrismaTx;
  actor: SessionUser;
  projectId: string;
  screenDbId: string;
  bundle: ScreenBundle;
  primaryLanguage: string;
  sectionIds: Map<string, string>;
  designByKey: Map<string, { id: string }>;
  existingRows: NodeRow[];
  links: LinkIndex;
  piecesOf: (keys: string[]) => { id: string; hash: string }[];
  result: ScreenImportResult;
  decide: Decide;
  settle: Settle;
}) {
  const { tx, actor, projectId, screenDbId, bundle, primaryLanguage, sectionIds, designByKey, existingRows, links, piecesOf, result, decide, settle } = ctx;
  const { counts } = result;
  const via = 'agent' as const;

  const desired: Desired[] = [
    ...bundle.items.map((it, i): Desired => {
      const hasAnchor = !!(it.bbox && it.designKey && designByKey.has(it.designKey));
      if (it.bbox && !hasAnchor) result.unresolved.push(`${it.key}: design "${it.designKey ?? ''}" not in the bundle, left unanchored`);
      if (it.section && !sectionIds.has(it.section)) result.unresolved.push(`${it.key}: section "${it.section}" not found, left without a section`);
      const itemName: LocMap = { vi: it.name.vi, ...(it.name.ja ? { ja: it.name.ja } : {}) };
      if (!itemName[primaryLanguage]) itemName[primaryLanguage] = it.name.vi;
      return {
        key: it.key,
        scope: 'node',
        order: i,
        pieces: it.pieces,
        content: {
          name: itemName,
          type: (ITEM_TYPES as readonly string[]).includes(it.type) ? it.type : 'Text',
          section: it.section && sectionIds.has(it.section) ? it.section : null,
          design: hasAnchor ? it.designKey! : null,
          bbox: hasAnchor ? asBbox(it.bbox) : null,
          required: it.spec.required ?? false,
          min: textOrNull(it.spec.min),
          max: textOrNull(it.spec.max),
          default: textOrNull(it.spec.default),
          formatPlaceholder: textOrNull(it.spec.formatPlaceholder),
          logic: it.spec.logic,
        },
      };
    }),
    ...bundle.rules.map((r, i): Desired => ({
      key: r.key,
      scope: 'screen',
      order: bundle.items.length + i,
      pieces: r.pieces,
      content: {
        name: { [primaryLanguage]: r.name },
        type: 'Text',
        section: null,
        design: null,
        bbox: null,
        required: false,
        min: null,
        max: null,
        default: null,
        formatPlaceholder: null,
        logic: r.logic,
      },
    })),
  ];

  const rowByKey = new Map(existingRows.map((r) => [r.externalKey!, r]));
  const desiredKeys = new Set(desired.map((d) => d.key));
  const nodeEl = (id: string): ElementRef => ({ kind: 'node', id });
  const piecesByKey = new Map(desired.map((d) => [d.key, d.pieces]));
  const geometryByKey = new Map(desired.map((d) => [d.key, { design: d.content.design, bbox: d.content.bbox }]));
  /**
   * What decides an existing row, apart from what the file wants. `importHash` may be either
   * hash definition (1a's, with geometry, until the row's first import from here on): a row
   * matching it under either is not edited, and then counts as holding its own hash. Under 1a's,
   * the row is also read with the file's geometry: a box moved in Canonspec is no edit (the
   * geometry follows the file anyway).
   */
  const pre = new Map(
    existingRows.map((row) => {
      const el = nodeEl(row.id);
      const content = contentOfRow(row);
      const rowHash = nodeHash(content);
      const fileGeometry = geometryByKey.get(row.externalKey!);
      const changedSinceImport =
        rowHash !== row.importHash &&
        legacyNodeHash(content) !== row.importHash &&
        !(fileGeometry && legacyNodeHash({ ...content, ...fileGeometry }) === row.importHash);
      const pieceKeys = piecesByKey.get(row.externalKey!);
      return [row.id, {
        el,
        rowHash,
        importHash: changedSinceImport ? row.importHash : rowHash,
        owned: links.isOwned(el),
        changedSinceImport,
        covered: !!pieceKeys && allCovered(piecesOf(pieceKeys).map((p) => p.id), links.coveredByOthers(el)),
      }] as const;
    }),
  );

  // Phase A: every row exists before any reference is resolved; a new row all of whose pieces
  // are covered is not created.
  const nodeIds = new Map<string, string>();
  const createdKeys = new Set<string>();
  const doomed: string[] = [];
  for (const d of desired) {
    const row = rowByKey.get(d.key);
    if (row) {
      nodeIds.set(d.key, row.id);
      continue;
    }
    if (decide(null, d.pieces, { rowHash: null, wantHash: '', importHash: null }).verdict === 'covered') {
      counts[d.scope === 'screen' ? 'rules' : 'items'].deleted++;
      continue;
    }
    const node = await createSpecItemInTx(
      tx,
      actor,
      screenDbId,
      {
        itemName: d.content.name,
        itemType: d.content.type as ItemType,
        specScope: d.scope,
        figmaNodeId: null,
        figmaName: null,
        textContent: null,
        figmaComponentId: null,
        zOrder: d.order,
      },
      via,
    );
    nodeIds.set(d.key, node.id);
    createdKeys.add(d.key);
  }
  // Keyed rows that left the file: rewritten ones stay, and so do rows edited in Canonspec (they
  // become rewritten); the rest are deleted below. Only those that stay are reference targets.
  const vanished = existingRows.filter((r) => !desiredKeys.has(r.externalKey!));
  const keptVanished = new Set(vanished.filter((r) => pre.get(r.id)!.owned || pre.get(r.id)!.changedSinceImport).map((r) => r.id));
  const targets: KeyTargets = new Map();
  for (const [k, id] of nodeIds) {
    // A row about to go as covered (every piece covered, not owned, not edited) is no target either.
    const p = pre.get(id);
    if (!(p && p.covered && !p.owned && !p.changedSinceImport)) targets.set(k, { kind: 'node', id });
  }
  for (const r of vanished) if (keptVanished.has(r.id)) targets.set(r.externalKey!, { kind: 'node', id: r.id });
  const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screenDbId });
  for (const s of await tx.sharedSpec.findMany({ where: { projectId, externalKey: { not: null } }, select: { id: true, externalKey: true } })) {
    targets.set(`shared/${s.externalKey}`, { kind: 'shared', id: s.id });
  }

  // Phase B: resolve references, decide, write.
  const changedIds: string[] = [];
  for (const d of desired) {
    const id = nodeIds.get(d.key);
    if (!id) continue; // covered, not created
    const kind: ImportKind = d.scope === 'screen' ? 'rules' : 'items';
    const resolved = resolveKeyRefs(d.content.logic, targets);
    for (const k of resolved.unresolved) result.unresolved.push(`${d.key}: key:${k}`);
    const want: NodeContent = { ...d.content, logic: { [primaryLanguage]: resolved.text } };
    const wantHash = nodeHash(want);
    const row = rowByKey.get(d.key);
    const el = nodeEl(id);

    if (!row) {
      await writeNode(tx, actor, screenDbId, id, d, want, wantHash, { sectionIds, designByKey, primaryLanguage, changeRequestId });
      await settle(el, { verdict: 'write', pieces: piecesOf(d.pieces), legacyFileUnchanged: false });
      changedIds.push(id);
      counts[kind].created++;
    } else {
      const p = pre.get(row.id)!;
      const nd = decide(el, d.pieces, { rowHash: p.rowHash, wantHash, importHash: p.importHash, legacyWantHash: legacyNodeHash(want) });
      if (nd.verdict === 'covered') {
        doomed.push(row.id);
        counts[kind].deleted++;
        result.deleted.push({ kind: labelOf(d.scope), key: d.key });
        continue;
      }
      if (nd.verdict === 'write') {
        await writeNode(tx, actor, screenDbId, id, d, want, wantHash, { sectionIds, designByKey, primaryLanguage, changeRequestId });
        changedIds.push(id);
        counts[kind].updated++;
      } else {
        if (nd.verdict === 'unchanged' && row.importHash !== wantHash) await tx.node.update({ where: { id }, data: { importHash: wantHash } });
        if (nd.verdict === 'edited') result.newlyRewritten.push({ kind: labelOf(d.scope), key: d.key });
        const moved = await followGeometry(tx, row, want, designByKey);
        if (moved) changedIds.push(id);
        counts[kind][moved && nd.verdict === 'unchanged' ? 'updated' : 'unchanged']++;
      }
      await settle(el, nd);
    }
    if (d.scope === 'screen') result.rulesByPrefix[prefixOf(d.key)] = (result.rulesByPrefix[prefixOf(d.key)] ?? 0) + 1;
  }

  return { targets, changeRequestId, changedIds, doomed, vanished, keptVanished, pre };
}

/** The keyed rows that left the file, after the ACs and questions. Returns the deleted node ids. */
export async function removeVanishedNodes(ctx: {
  tx: PrismaTx;
  projectId: string;
  syncId: string;
  links: LinkIndex;
  result: ScreenImportResult;
  nodes: Awaited<ReturnType<typeof applyNodes>>;
}): Promise<string[]> {
  const { tx, projectId, syncId, links, result } = ctx;
  const { doomed, vanished, keptVanished, pre } = ctx.nodes;
  const { counts } = result;
  const nodeEl = (id: string): ElementRef => ({ kind: 'node', id });

  // Vanished keyed rows: deleted unless owned or edited in Canonspec. An edited one becomes
  // owned now: rewritten links to its old pieces, or, with no pieces stored (1a data), an
  // `added` link.
  for (const r of vanished) {
    const kind: ImportKind = r.specScope === 'screen' ? 'rules' : 'items';
    const el = nodeEl(r.id);
    if (keptVanished.has(r.id)) {
      if (pre.get(r.id)!.owned) continue;
      result.newlyRewritten.push({ kind: labelOf(r.specScope), key: r.externalKey! });
      await links.own(tx, { projectId, syncId, el });
    } else {
      doomed.push(r.id);
      counts[kind].deleted++;
      result.deleted.push({ kind: labelOf(r.specScope), key: r.externalKey! });
    }
  }
  if (doomed.length) await tx.node.deleteMany({ where: { id: { in: doomed } } });
  return doomed;
}

/** Geometry always follows the file: the anchor of a row the import leaves alone. */
export async function followGeometry(tx: PrismaTx, row: NodeRow, want: NodeContent, designByKey: Map<string, { id: string }>): Promise<boolean> {
  const designId = want.design ? designByKey.get(want.design)!.id : null;
  const anchored = designId !== null && want.bbox !== null;
  const wantBbox = anchored ? want.bbox : null;
  if (row.designId === (anchored ? designId : null) && JSON.stringify(asBbox(row.bbox)) === JSON.stringify(wantBbox)) return false;
  await tx.node.update({
    where: { id: row.id },
    data: {
      designId: anchored ? designId : null,
      bbox: anchored ? (wantBbox as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      anchorStatus: anchored ? 'confirmed' : 'none',
    },
  });
  return true;
}

export async function writeNode(
  tx: PrismaTx,
  actor: SessionUser,
  screenId: string,
  nodeId: string,
  d: Pick<Desired, 'key' | 'scope'>,
  want: NodeContent,
  wantHash: string,
  ctx: {
    sectionIds: Map<string, string>;
    designByKey: Map<string, { id: string }>;
    primaryLanguage: string;
    changeRequestId: string | null;
    /** The reading layer's write (reading/write-screen.ts): the row keeps its anchor (`want.design` / `bbox` unused) and this status. */
    keep?: { anchor: true; status: string };
    /** The reading layer's own fields, written with the rest. */
    reading?: { facts: LocMap; gaps: LocMap; noBoxReason: string | null };
  },
): Promise<void> {
  const designId = want.design ? ctx.designByKey.get(want.design)!.id : null;
  const sectionId = want.section ? ctx.sectionIds.get(want.section)! : null;
  const anchored = designId !== null && want.bbox !== null;
  const status = ctx.keep?.status ?? IMPORTED_NODE_STATUS;
  await tx.node.update({
    where: { id: nodeId },
    data: {
      externalKey: d.key,
      importHash: wantHash,
      itemName: want.name as unknown as Prisma.InputJsonValue,
      itemType: want.type,
      sectionId,
      ...(ctx.keep
        ? {}
        : {
            designId: anchored ? designId : null,
            bbox: anchored ? (want.bbox as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
            anchorStatus: anchored ? 'confirmed' : 'none',
            anchorConfirmedVia: null,
            anchorReviewNote: null,
          }),
      ...(ctx.reading ? { noBoxReason: ctx.reading.noBoxReason } : {}),
      status,
      contentVersion: { increment: 1 },
    },
  });
  const specData = {
    required: want.required,
    min: want.min,
    max: want.max,
    default: want.default,
    formatPlaceholder: want.formatPlaceholder,
    logic: want.logic as unknown as Prisma.InputJsonValue,
    sharedSpecId: null,
    ...(ctx.reading ? { facts: ctx.reading.facts as Prisma.InputJsonValue, gaps: ctx.reading.gaps as Prisma.InputJsonValue } : {}),
  };
  await tx.spec.upsert({ where: { nodeId }, create: { nodeId, ...specData }, update: specData });
  const snapshot: SpecRevisionSnapshot = {
    itemName: want.name as unknown as Loc,
    itemType: want.type as ItemType,
    sectionId,
    status,
    specScope: d.scope,
    spec: {
      required: want.required,
      min: want.min,
      max: want.max,
      default: want.default,
      formatPlaceholder: want.formatPlaceholder,
      logic: want.logic as unknown as Loc,
    },
  };
  await tx.specRevision.create({ data: { nodeId, actorId: actor.id, changeRequestId: ctx.changeRequestId, data: snapshot as unknown as Prisma.InputJsonValue } });
}

/**
 * Before the reading layer deletes sections (design 2026-12-22-spec-rewrite §5.6): the items and
 * rules in them that hold what their last import wrote get the import hash of the row without the
 * section, so the next import, which brings the section back, writes them instead of finding them
 * edited. `skip`: nodes deleted in the same step.
 */
export async function rehashNodesLeavingSections(tx: PrismaTx, args: { screenDbId: string; sectionIds: string[]; skip: ReadonlySet<string> }): Promise<void> {
  if (!args.sectionIds.length) return;
  const rows = await tx.node.findMany({ where: { screenId: args.screenDbId, sectionId: { in: args.sectionIds } }, include: nodeInclude });
  for (const row of rows) {
    if (args.skip.has(row.id)) continue;
    const content = contentOfRow(row);
    if (row.importHash === null || (nodeHash(content) !== row.importHash && legacyNodeHash(content) !== row.importHash)) continue;
    await tx.node.update({ where: { id: row.id }, data: { importHash: nodeHash({ ...content, section: null }) } });
  }
}
