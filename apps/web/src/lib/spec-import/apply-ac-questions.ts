// Acceptance criteria and questions of an imported screen bundle (design 5, 7.6). Called by
// applyScreenBundle inside its transaction, after the items and rules exist and before vanished
// nodes are deleted (deleting one cascades its AC targets and unlinks its questions; the existing
// rows must be read, and hashed, before that happens or they would look edited).
//
// Same rule as the nodes (design 2026-12-22-spec-rewrite §5.3, decide.ts): desired-vs-existing by
// key, each row decided by its hashes and its links to the source pieces. ACs follow it like
// items. Questions are split by field: body and item follow it (a question edited in Canonspec
// becomes rewritten on `Qn`), status / answer / priority always follow the file (`Qn#state` stays
// a verbatim link). Existing rows are loaded once per screen and numbers are allocated in memory.
import 'server-only';
import { randomUUID } from 'node:crypto';
import type { LocMap } from '@canonspec/shared';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { QUESTION_PRIORITIES, QUESTION_STATUSES } from '@/lib/questions/core';
import type { PrismaTx } from '@/lib/prisma';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { LinkIndex, type ElementRef } from '@/lib/source/links';
import type { ScreenBundle } from './bundle-schema';
import { allCovered, decideRow } from './decide';
import { importRowHash } from './hash';
import { resolveKeyRefs, type KeyTargets } from './refs';
import type { ImportKind, KindCounts, ScreenImportResult } from './apply-screen';

interface Ctx {
  tx: PrismaTx;
  actor: SessionUser;
  projectId: string;
  screenDbId: string;
  screenId: string;
  bundle: ScreenBundle;
  primaryLanguage: string;
  /** Section code -> id, every section of the screen. */
  sectionIds: Map<string, string>;
  /** key -> node of this screen (written, kept or edited-and-kept), plus shared specs under `shared/`. */
  targets: KeyTargets;
  changeRequestId: string | null;
  counts: Record<ImportKind, KindCounts>;
  result: ScreenImportResult;
  /** The sync this import runs in, and the screen's current pieces by key. */
  syncId: string;
  pieces: ReadonlyMap<string, { id: string; hash: string }>;
}

const ID_PREFIX = 'id:';
const keyOrId = (n: { id: string; externalKey: string | null }) => n.externalKey ?? `${ID_PREFIX}${n.id}`;

/**
 * What decides an existing row, apart from what the file wants (as apply-nodes' `pre`).
 * `importHash` may be either hash definition (`legacyRowHash`: 1a's, until the row's first import
 * from here on): a row matching it under either is not edited, and then counts as holding its own hash.
 */
function existingRow(links: LinkIndex, el: ElementRef, rowHash: string, importHash: string | null, legacyRowHash = rowHash) {
  const changedSinceImport = rowHash !== importHash && legacyRowHash !== importHash;
  return { el, rowHash, importHash: changedSinceImport ? importHash : rowHash, changedSinceImport, owned: links.isOwned(el) };
}

/** The sync rule for one row of the file (`row` null: not created yet). */
function decide(
  links: LinkIndex,
  row: ReturnType<typeof existingRow> | null,
  pieces: { id: string }[],
  want: { wantHash: string; legacyWantHash?: string },
) {
  const verdict = decideRow({
    exists: row !== null,
    rowHash: row?.rowHash ?? null,
    wantHash: want.wantHash,
    importHash: row?.importHash ?? null,
    hasRewrittenLinks: row?.owned ?? false,
    allPiecesCoveredByOthers: allCovered(pieces.map((p) => p.id), links.coveredByOthers(row?.el ?? null)),
  });
  // Read for a row with no links only (1a): its importHash, when edited, is the raw stored one.
  const legacyFileUnchanged = !!row && (row.importHash === want.wantHash || row.importHash === want.legacyWantHash);
  return { verdict, legacyFileUnchanged };
}

// ---- acceptance criteria ---------------------------------------------------------------------

interface AcContent {
  given: string;
  when: string;
  then: string;
  verify: string;
  status: string;
  section: string | null;
  targets: string[];
}
const acHash = (c: AcContent) => importRowHash('ac', c);

export async function applyAcs(c: Ctx): Promise<void> {
  const { tx, bundle, counts, result } = c;
  const rows = await tx.acceptanceCriterion.findMany({
    where: { screenId: c.screenDbId },
    include: { section: { select: { code: true } }, targets: { select: { node: { select: { id: true, externalKey: true } } } } },
  });
  const byKey = new Map(rows.filter((r) => r.externalKey).map((r) => [r.externalKey as string, r]));
  const piecesOf = (keys: string[]) => keys.map((k) => c.pieces.get(k)!);
  const rowContent = (r: (typeof rows)[number]): AcContent => ({
    given: r.given,
    when: r.when,
    then: r.then,
    verify: r.verify,
    status: r.status,
    section: r.section?.code ?? null,
    targets: [...new Set(r.targets.map((t) => keyOrId(t.node)))].sort(),
  });
  const acEl = (id: string): ElementRef => ({ kind: 'ac', id });
  const links = await LinkIndex.load(tx, c.projectId, rows.map((r) => acEl(r.id)), bundle.acs.flatMap((a) => piecesOf(a.pieces).map((p) => p.id)));
  const pre = new Map(rows.map((r) => [r.id, existingRow(links, acEl(r.id), acHash(rowContent(r)), r.importHash)] as const));
  const settle = (el: ElementRef, pieces: { id: string; hash: string }[], d: ReturnType<typeof decide>) =>
    links.settle(tx, { projectId: c.projectId, syncId: c.syncId, el, pieces, ...d });

  // Number: the key's own n when free on the screen, else max + 1 (computed after reserving every free key number).
  const taken = new Set(rows.map((r) => r.number));
  const numberOf = new Map<string, number>();
  for (const a of bundle.acs) {
    const existing = byKey.get(a.key);
    if (existing) {
      numberOf.set(a.key, existing.number);
      continue;
    }
    const m = /^AC-(\d+)$/.exec(a.key);
    const n = m ? Number(m[1]) : NaN;
    if (Number.isSafeInteger(n) && n > 0 && !taken.has(n)) {
      taken.add(n);
      numberOf.set(a.key, n);
    }
  }
  let nextNumber = Math.max(0, ...taken);
  for (const a of bundle.acs) {
    if (!numberOf.has(a.key)) numberOf.set(a.key, ++nextNumber);
  }
  let nextOrder = Math.max(-1, ...rows.map((r) => r.order)) + 1;

  const nodeIdOfKey = (k: string) => {
    const t = c.targets.get(k);
    return t && t.kind === 'node' ? t.id : null;
  };

  const creates: Prisma.AcceptanceCriterionCreateManyInput[] = [];
  const createTargets: Prisma.AcceptanceCriterionTargetCreateManyInput[] = [];
  const revisions: Prisma.AcRevisionCreateManyInput[] = [];
  const revise = (acId: string, d: { given: string; when: string; then: string; verify: string; status: string; sectionId: string | null; targetIds: string[] }) =>
    revisions.push({ acId, actorId: c.actor.id, changeRequestId: c.changeRequestId, data: d as unknown as Prisma.InputJsonValue });
  let changed = false;
  const doomed: string[] = [];
  const created: { id: string; pieces: { id: string; hash: string }[] }[] = [];

  for (const a of bundle.acs) {
    const given = resolveKeyRefs(a.given, c.targets);
    const when = resolveKeyRefs(a.when, c.targets);
    const then = resolveKeyRefs(a.then, c.targets);
    for (const k of new Set([...given.unresolved, ...when.unresolved, ...then.unresolved])) result.unresolved.push(`${a.key}: key:${k}`);

    const targetKeys: string[] = [];
    const targetIds: string[] = [];
    for (const k of new Set(a.targets)) {
      const id = nodeIdOfKey(k);
      if (id) {
        targetKeys.push(k);
        targetIds.push(id);
      } else result.unresolved.push(`${a.key}: target ${k} not found on this screen, dropped`);
    }
    let sectionCode: string | null = null;
    if (a.section) {
      if (c.sectionIds.has(a.section)) sectionCode = a.section;
      else result.unresolved.push(`${a.key}: section "${a.section}" not found, left without a section`);
    }
    const want: AcContent = {
      given: given.text,
      when: when.text,
      then: then.text,
      verify: 'manual',
      status: 'confirmed',
      section: sectionCode,
      targets: [...targetKeys].sort(),
    };
    const wantHash = acHash(want);
    const sectionId = sectionCode ? c.sectionIds.get(sectionCode)! : null;
    const row = byKey.get(a.key);
    const pieces = piecesOf(a.pieces);

    if (!row) {
      if (decide(links, null, pieces, { wantHash }).verdict === 'covered') {
        counts.acs.deleted++;
        continue;
      }
      const id = randomUUID();
      created.push({ id, pieces });
      creates.push({ id, screenId: c.screenDbId, number: numberOf.get(a.key)!, order: nextOrder++, sectionId, ...pick(want), externalKey: a.key, importHash: wantHash });
      for (const nodeId of targetIds) createTargets.push({ acId: id, nodeId });
      revise(id, { ...pick(want), sectionId, targetIds });
      counts.acs.created++;
      changed = true;
      continue;
    }
    const p = pre.get(row.id)!;
    const d = decide(links, p, pieces, { wantHash });
    if (d.verdict === 'covered') {
      doomed.push(row.id);
      counts.acs.deleted++;
      result.deleted.push({ kind: 'ac', key: a.key });
      continue;
    }
    await settle(p.el, pieces, d);
    if (d.verdict !== 'write') {
      if (d.verdict === 'unchanged' && row.importHash !== wantHash) await tx.acceptanceCriterion.update({ where: { id: row.id }, data: { importHash: wantHash } });
      if (d.verdict === 'edited') result.newlyRewritten.push({ kind: 'ac', key: a.key });
      counts.acs.unchanged++;
      continue;
    }
    await tx.acceptanceCriterion.update({
      where: { id: row.id },
      data: { ...pick(want), sectionId, importHash: wantHash },
    });
    await tx.acceptanceCriterionTarget.deleteMany({ where: { acId: row.id } });
    for (const nodeId of targetIds) createTargets.push({ acId: row.id, nodeId });
    revise(row.id, { ...pick(want), sectionId, targetIds });
    counts.acs.updated++;
    changed = true;
  }

  // Vanished keyed ACs: owned ones stay; one edited in Canonspec stays and becomes owned; the rest go.
  const inFile = new Set(bundle.acs.map((a) => a.key));
  for (const r of rows) {
    if (!r.externalKey || inFile.has(r.externalKey)) continue;
    const p = pre.get(r.id)!;
    if (p.owned) continue;
    if (p.changedSinceImport) {
      result.newlyRewritten.push({ kind: 'ac', key: r.externalKey });
      await links.own(tx, { projectId: c.projectId, syncId: c.syncId, el: p.el });
      continue;
    }
    doomed.push(r.id);
    counts.acs.deleted++;
    result.deleted.push({ kind: 'ac', key: r.externalKey });
  }
  if (doomed.length) {
    await tx.acceptanceCriterion.deleteMany({ where: { id: { in: doomed } } });
    changed = true;
  }
  if (creates.length) await tx.acceptanceCriterion.createMany({ data: creates });
  if (createTargets.length) await tx.acceptanceCriterionTarget.createMany({ data: createTargets, skipDuplicates: true });
  if (revisions.length) await tx.acRevision.createMany({ data: revisions });
  for (const n of created) await settle(acEl(n.id), n.pieces, { verdict: 'write', legacyFileUnchanged: false });
  if (changed) await publishScreenChange(tx, c.screenDbId, 'ac.changed', { userId: c.actor.id, via: 'agent' });
}

const pick = (c: AcContent) => ({ given: c.given, when: c.when, then: c.then, verify: c.verify, status: c.status });

// ---- questions -------------------------------------------------------------------------------

/** The fields that follow the sync rule (`Qn`). */
interface QuestionContent {
  body: LocMap;
  item: string | null;
}
/** The fields the file always sets (`Qn#state`). */
interface QuestionState {
  answer: LocMap;
  priority: string;
  status: string;
}
const questionHash = (c: QuestionContent) => importRowHash('question', c);
/** The hash of a question row as it is (its body and item), as the import compares it. */
export const questionRowHash = (r: { body: unknown; node: { id: string; externalKey: string | null } | null }) =>
  questionHash({ body: (r.body ?? {}) as LocMap, item: r.node ? keyOrId(r.node) : null });
/** A spec issue the reading layer wrote (`<screenId>/I-n`): never in the file, so the import leaves it alone. */
export const isIssueQuestionKey = (externalKey: string) => /\/I-\d+$/.test(externalKey);
/** 1a's hash, over every imported field: what a row imported before source tracking holds. */
const legacyQuestionHash = (c: QuestionContent & QuestionState) => importRowHash('question', c);
const STATE_PIECE = /#state$/;
const REFLECTED = 'Reflected in the spec file.';
const CLOSED_BY_IMPORT = 'No longer in the imported spec file.';
const sameLoc = (a: unknown, b: LocMap) => importRowHash('question', a ?? {}) === importRowHash('question', b);

export async function applyQuestions(c: Ctx): Promise<void> {
  const { tx, bundle, counts, result } = c;
  const prefix = `${c.screenId}/`;
  // Filtered in JS: Prisma's startsWith is a LIKE without escaping, so `SCR_001/` would match `SCR1001/`.
  const rows = (
    await tx.question.findMany({
      where: { projectId: c.projectId, externalKey: { startsWith: prefix } },
      include: { node: { select: { id: true, externalKey: true } } },
    })
  ).filter((r) => r.externalKey!.startsWith(prefix) && !isIssueQuestionKey(r.externalKey!));
  type Row = (typeof rows)[number];
  const byKey = new Map(rows.map((r) => [r.externalKey as string, r]));
  const contentOf = (r: Row): QuestionContent => ({ body: (r.body ?? {}) as LocMap, item: r.node ? keyOrId(r.node) : null });
  const stateOf = (r: Row): QuestionState => ({ answer: (r.answer ?? {}) as LocMap, priority: r.priority, status: r.status });
  const piecesOf = (keys: string[]) => keys.map((k) => c.pieces.get(k)!);
  const stateIds = (keys: string[]) => new Set(keys.filter((k) => STATE_PIECE.test(k)).map((k) => c.pieces.get(k)!.id));

  const qEl = (id: string): ElementRef => ({ kind: 'question', id });
  const links = await LinkIndex.load(tx, c.projectId, rows.map((r) => qEl(r.id)), bundle.questions.flatMap((q) => piecesOf(q.pieces).map((p) => p.id)));
  const pre = new Map(
    rows.map((r) => [r.id, existingRow(links, qEl(r.id), questionHash(contentOf(r)), r.importHash, legacyQuestionHash({ ...contentOf(r), ...stateOf(r) }))] as const),
  );

  const nodeIdOfKey = (k: string) => {
    const t = c.targets.get(k);
    return t && t.kind === 'node' ? t.id : null;
  };

  let nextNumber = 0;
  const needNumber = bundle.questions.some((q) => !byKey.has(q.key));
  if (needNumber) {
    // Same serialization as createQuestionsCore.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`question:${c.projectId}`}))`;
    nextNumber = ((await tx.question.aggregate({ where: { projectId: c.projectId }, _max: { number: true } }))._max.number ?? 0) + 1;
  }
  const creates: Prisma.QuestionCreateManyInput[] = [];
  const created: { id: string; pieceKeys: string[] }[] = [];
  /** Closes a question the file no longer has (or whose pieces another element covers); true when it was open. */
  const close = async (r: Row, extra: Prisma.QuestionUpdateInput = {}) => {
    const data: Prisma.QuestionUpdateInput = { ...extra };
    if (r.status !== 'closed') Object.assign(data, { status: 'closed', resolution: r.resolution?.trim() ? r.resolution : CLOSED_BY_IMPORT });
    if (Object.keys(data).length) await tx.question.update({ where: { id: r.id }, data });
    if (r.status !== 'closed') counts.questions.updated++;
  };

  for (const q of bundle.questions) {
    const body = resolveKeyRefs(q.body, c.targets);
    const answer = resolveKeyRefs(q.answer ?? '', c.targets);
    for (const k of new Set([...body.unresolved, ...answer.unresolved])) result.unresolved.push(`${q.key}: key:${k}`);
    let nodeId: string | null = null;
    let item: string | null = null;
    if (q.itemKey) {
      nodeId = nodeIdOfKey(q.itemKey);
      if (nodeId) item = q.itemKey;
      else result.unresolved.push(`${q.key}: item ${q.itemKey} not found on this screen, question kept at screen level`);
    }
    const want: QuestionContent = { body: { [c.primaryLanguage]: body.text }, item };
    const hasAnswer = answer.text.trim() !== '';
    const state: QuestionState = {
      answer: hasAnswer ? { [c.primaryLanguage]: answer.text } : {},
      priority: (QUESTION_PRIORITIES as readonly string[]).includes(q.priority) ? q.priority : 'normal',
      status: (QUESTION_STATUSES as readonly string[]).includes(q.status) ? q.status : 'open',
    };
    const wantHash = questionHash(want);
    const pieces = piecesOf(q.pieces);
    const row = byKey.get(q.key);

    if (!row) {
      if (decide(links, null, pieces, { wantHash }).verdict === 'covered') {
        counts.questions.deleted++;
        continue;
      }
      const id = randomUUID();
      created.push({ id, pieceKeys: q.pieces });
      creates.push({
        id,
        body: want.body as Prisma.InputJsonValue,
        nodeId,
        screenId: c.screenDbId,
        importHash: wantHash,
        answer: state.answer as Prisma.InputJsonValue,
        answeredAt: hasAnswer ? new Date() : null,
        priority: state.priority,
        status: state.status,
        ...(state.status === 'closed' ? { resolution: REFLECTED } : {}),
        projectId: c.projectId,
        number: nextNumber++,
        externalKey: q.key,
        createdById: c.actor.id,
        createdVia: 'ui',
      });
      counts.questions.created++;
      continue;
    }

    const p = pre.get(row.id)!;
    const d = decide(links, p, pieces, { wantHash, legacyWantHash: legacyQuestionHash({ ...want, ...state }) });
    if (d.verdict === 'covered') {
      await close(row);
      continue;
    }
    // The state fields, whatever the verdict; the original answer time stays while the answer text does.
    const data: Prisma.QuestionUncheckedUpdateInput = {};
    if (row.status !== state.status) data.status = state.status;
    if (row.priority !== state.priority) data.priority = state.priority;
    if (!sameLoc(row.answer, state.answer)) {
      data.answer = state.answer as Prisma.InputJsonValue;
      data.answeredAt = hasAnswer ? new Date() : null;
    } else if (hasAnswer !== (row.answeredAt !== null)) data.answeredAt = hasAnswer ? new Date() : null;
    if (state.status === 'closed' && !row.resolution?.trim()) data.resolution = REFLECTED;
    const stateChanged = Object.keys(data).length > 0;
    if (d.verdict === 'write') Object.assign(data, { body: want.body as Prisma.InputJsonValue, nodeId, importHash: wantHash });
    else if (d.verdict === 'unchanged' && row.importHash !== wantHash) data.importHash = wantHash;
    if (row.screenId !== c.screenDbId) data.screenId = c.screenDbId;
    if (Object.keys(data).length) await tx.question.update({ where: { id: row.id }, data });
    if (d.verdict === 'edited') result.newlyRewritten.push({ kind: 'question', key: q.key });
    counts.questions[d.verdict === 'write' || stateChanged ? 'updated' : 'unchanged']++;
    await links.settle(tx, { projectId: c.projectId, syncId: c.syncId, el: p.el, pieces, ...d, alwaysVerbatim: stateIds(q.pieces) });
  }

  // Vanished keyed questions are closed, never deleted, whatever their links. One edited in
  // Canonspec becomes owned (its `Qn#state` link stays verbatim); an unedited 1a one gets the new hash.
  const inFile = new Set(bundle.questions.map((q) => q.key));
  const vanished = rows.filter((r) => !inFile.has(r.externalKey!));
  const toOwn = new Set(vanished.filter((r) => !pre.get(r.id)!.owned && pre.get(r.id)!.changedSinceImport));
  const linkedIds = [...toOwn].flatMap((r) => links.of(qEl(r.id)).flatMap((l) => (l.pieceId ? [l.pieceId] : [])));
  const statePieceIds = new Set(
    linkedIds.length ? (await tx.sourcePiece.findMany({ where: { id: { in: linkedIds } }, select: { id: true, key: true } })).filter((x) => STATE_PIECE.test(x.key)).map((x) => x.id) : [],
  );
  for (const r of vanished) {
    const p = pre.get(r.id)!;
    if (toOwn.has(r)) {
      result.newlyRewritten.push({ kind: 'question', key: r.externalKey! });
      await links.own(tx, { projectId: c.projectId, syncId: c.syncId, el: p.el, alwaysVerbatim: statePieceIds });
    }
    await close(r, !p.owned && !p.changedSinceImport && r.importHash !== p.rowHash ? { importHash: p.rowHash } : {});
  }
  if (creates.length) await tx.question.createMany({ data: creates });
  for (const n of created) {
    await links.settle(tx, { projectId: c.projectId, syncId: c.syncId, el: qEl(n.id), pieces: piecesOf(n.pieceKeys), verdict: 'write', legacyFileUnchanged: false });
  }
}

// ---- rows that lose a target ------------------------------------------------------------------

/**
 * Before the reading layer deletes nodes or sections (design 2026-12-22-spec-rewrite §5.6): the ACs
 * that target those nodes or sit in those sections, and the questions about those nodes, that hold
 * what their last import wrote get the import hash of the row as the delete leaves it (target
 * dropped, section or item cleared). The next import, which brings the nodes back, then writes
 * them from the file instead of finding them edited. `skipAcs`: ACs deleted in the same step.
 */
export async function rehashRowsLosingTargets(
  tx: PrismaTx,
  args: { projectId: string; screenDbId: string; nodeIds: string[]; sectionIds: string[]; skipAcs: ReadonlySet<string> },
): Promise<void> {
  const nodes = new Set(args.nodeIds);
  const sections = new Set(args.sectionIds);
  if (!nodes.size && !sections.size) return;
  const acs = await tx.acceptanceCriterion.findMany({
    where: { screenId: args.screenDbId, OR: [{ targets: { some: { nodeId: { in: args.nodeIds } } } }, { sectionId: { in: args.sectionIds } }] },
    include: { section: { select: { code: true } }, targets: { select: { node: { select: { id: true, externalKey: true } } } } },
  });
  for (const r of acs) {
    if (args.skipAcs.has(r.id)) continue;
    const content = (keep: (n: { id: string }) => boolean, section: string | null): AcContent => ({
      given: r.given,
      when: r.when,
      then: r.then,
      verify: r.verify,
      status: r.status,
      section,
      targets: [...new Set(r.targets.filter((t) => keep(t.node)).map((t) => keyOrId(t.node)))].sort(),
    });
    const code = r.section?.code ?? null;
    if (acHash(content(() => true, code)) !== r.importHash) continue;
    const after = acHash(content((n) => !nodes.has(n.id), r.sectionId && sections.has(r.sectionId) ? null : code));
    if (after !== r.importHash) await tx.acceptanceCriterion.update({ where: { id: r.id }, data: { importHash: after } });
  }
  if (!nodes.size) return;
  const questions = await tx.question.findMany({ where: { projectId: args.projectId, nodeId: { in: args.nodeIds } }, include: { node: { select: { id: true, externalKey: true } } } });
  for (const r of questions) {
    const body = (r.body ?? {}) as LocMap;
    const before: QuestionContent = { body, item: r.node ? keyOrId(r.node) : null };
    const state: QuestionState = { answer: (r.answer ?? {}) as LocMap, priority: r.priority, status: r.status };
    if (questionHash(before) !== r.importHash && legacyQuestionHash({ ...before, ...state }) !== r.importHash) continue;
    await tx.question.update({ where: { id: r.id }, data: { importHash: questionHash({ body, item: null }) } });
  }
}
