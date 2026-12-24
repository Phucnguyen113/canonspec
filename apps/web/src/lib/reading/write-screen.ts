// write_reading_screen (design 2026-12-22-spec-rewrite §5.6, §11): one screen's reading layer in one
// transaction. Every element is upserted by its key, taking over the existing row (verbatim or
// already rewritten) so its id, comments, box and history stay, and linked to the source pieces it
// was written from (`rewritten`, at their current hash) or marked `added` with the reason. Pieces
// with nothing for a reader are `dropped`. Verbatim rows whose pieces are all covered by now go;
// with `replace: true`, so do the reading elements the call does not name. The import never touches
// what the reading layer owns, and a deleted element's pieces come back verbatim at the next import.
//
// Shape (as screen-spec-batch-core.ts): validate the whole call and resolve every source before the
// first write, an error naming its entry (`items[3]: …`); then, under the screen lock, one version
// (source `rewrite`) and one fingerprint check for the whole call.
import 'server-only';
import type { ItemType, LocMap } from '@canonspec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { assertScreenEditable } from '@/lib/screen-editable';
import { withScreenVersions } from '@/lib/screen-versions/record';
import { contentOfRow, IMPORTED_NODE_STATUS, nodeHash, nodeInclude, writeNode, type NodeContent, type NodeRow } from '@/lib/spec-import/apply-nodes';
import type { ActionResult } from '@/lib/spec-write/action-result';
import { BusinessError, classifySpecWriteError } from '@/lib/spec-write/errors';
import { runFingerprintGatedMutation } from '@/lib/spec-write/fingerprint-gate';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import { createSectionInTx } from '@/lib/spec-write/sections-core';
import { createSpecItemInTx } from '@/lib/spec-write/spec-items-core';
import { refuseOnErrors, runReadingChecks, type CheckResult } from './checks';
import { removeUnlistedDropped, undropSources, writeDroppedLinks, writeOwnedLinks, type OwnedSource, type RefreshedStale } from './owned-links';
import { entryShapeError, firstDuplicateKey, resolveNamedSources } from './write-entries';
import { coveredVerbatimElements, deleteScreenElements, ownedElements, reimportCommand, releaseScreenFields, type NamedElement } from './screen-elements';
import { newestFinishedSync, readingStatus } from './status';
import { TX_TIMEOUT_MS } from './tx-timeout';
import { planAcs, writeAcs } from './write-acs';
import { planQuestions, questionExternalKey, releaseQuestion, writeQuestions } from './write-questions';
import { formatInputError, ISSUE_QUESTION_KEY, ITEM_KEY, readingScreenInputSchema, type ParsedReadingScreenInput, type ReadingScreenInput } from './write-schema';

export type ReadingScreenResult = {
  newFingerprint: string;
  /** In input order: the screen's fields, then sections, items, parts, ACs, questions. */
  written: { kind: string; key: string; action: 'created' | 'updated' }[];
  /** `kind` `screen` / `question` (a BrSE `Qn`): it follows the file again; `dropped`: a dropped link removed. */
  deleted: { kind: string; key: string; why: 'replace' | 'covered' }[];
  /** Pieces now in no element (the deleted elements' among them, until the next import). */
  notShown: string[];
  /** The command that brings this call's deleted elements back verbatim; null when none of their pieces is unshown. */
  reimport: string | null;
  /** Elements that were stale and this call made current (their stale links moved to the pieces' current text), in input order. */
  refreshedStale: RefreshedStale[];
  /**
   * ACs left waiting on nothing because this call deleted the spec issue (`I-n`) they waited on:
   * `ac` its key (`<screenId>/<key>` on another screen), `question` the issue's key.
   */
  clearedWaits: { ac: string; question: string }[];
  check: CheckResult;
};

export const NO_SYNC_ERROR = 'Import the spec folder first (canonspec import <folder>): there is no source to link to.';
const LOG_CONTEXT = 'writeReadingScreenCore';

type Entry = { label: string; src: OwnedSource };
type NodeEntry = Entry & {
  kind: 'item' | 'part';
  key: string;
  row: NodeRow | null;
  /** The row's content as the call wants it, from the row's (or a new row's) current content. */
  content: (base: NodeContent, primary: string) => NodeContent;
  reading: (row: NodeRow | null, primary: string) => { facts: LocMap; gaps: LocMap; noBoxReason: string | null };
};

const EMPTY_CONTENT: NodeContent = {
  name: {},
  type: 'Text',
  section: null,
  design: null,
  bbox: null,
  required: false,
  min: null,
  max: null,
  default: null,
  formatPlaceholder: null,
  logic: {},
};
const scalar = (v: string | number | null | undefined, current: string | null) => (v === undefined ? current : v === null || v === '' ? null : String(v));
/** `text` in the primary language of `loc`, the other languages kept; no text clears that language. */
export function withPrimary(loc: unknown, primary: string, text: string | undefined): LocMap {
  const out: LocMap = { ...((loc ?? {}) as LocMap) };
  if (text?.trim()) out[primary] = text;
  else delete out[primary];
  return out;
}

/** The checks that need no database: one source per entry, no key twice, something to write. */
function checkShape(input: ParsedReadingScreenInput): string | null {
  const { fields, sections = [], items = [], parts = [], acs = [], questions = [], dropped = [] } = input;
  if (!input.replace && !fields && !sections.length && !items.length && !parts.length && !acs.length && !questions.length && !dropped.length) {
    return 'nothing to write: give fields, sections, items, parts, acs, questions or dropped (or replace: true)';
  }
  const entries: [string, { sources?: string[]; added?: string }][] = [
    ...(fields ? [['fields', fields] as [string, typeof fields]] : []),
    ...sections.map((s, i) => [`sections[${i}]`, s] as [string, typeof s]),
    ...items.map((s, i) => [`items[${i}]`, s] as [string, typeof s]),
    ...parts.map((s, i) => [`parts[${i}]`, s] as [string, typeof s]),
    ...acs.map((s, i) => [`acs[${i}]`, s] as [string, typeof s]),
    ...questions.map((s, i) => [`questions[${i}]`, s] as [string, typeof s]),
  ];
  const shapeError = entryShapeError(entries);
  if (shapeError) return shapeError;
  if (fields && fields.name === undefined && fields.description === undefined) return 'fields: give name or description';
  for (const [i, part] of parts.entries()) {
    if (ITEM_KEY.test(part.key)) return `parts[${i}]: "${part.key}" looks like an item key; write it under items`;
  }
  for (const [i, q] of questions.entries()) {
    const linked = new Set(q.sources ?? []);
    for (const [j, side] of (q.issue?.sides ?? []).entries()) {
      if ('piece' in side && !linked.has(side.piece)) return `questions[${i}].issue.sides[${j}]: link the quoted pieces in sources`;
    }
  }
  const seen = firstDuplicateKey;
  return (
    seen(sections.map((s, i) => ({ key: s.code, label: `sections[${i}]` }))) ??
    seen([...items.map((s, i) => ({ key: s.key, label: `items[${i}]` })), ...parts.map((s, i) => ({ key: s.key, label: `parts[${i}]` }))]) ??
    seen(acs.map((s, i) => ({ key: s.key, label: `acs[${i}]` }))) ??
    seen(questions.map((s, i) => ({ key: s.key, label: `questions[${i}]` }))) ??
    seen(dropped.map((d, i) => ({ key: d.piece, label: `dropped[${i}]` })))
  );
}

/** Everything the write needs, read and checked before the first write. */
async function plan(
  tx: PrismaTx,
  input: ParsedReadingScreenInput,
  screen: { id: string; screenId: string; projectId: string },
  sync: { id: string; commit: string | null },
) {
  const { fields, sections = [], items = [], parts = [], acs = [], questions = [], dropped = [] } = input;
  const { projectId, screenId } = screen;

  // Every source, resolved once; an error names the first entry that names the key.
  const named: { label: string; keys: string[] }[] = [
    ...(fields?.sources ? [{ label: 'fields', keys: fields.sources }] : []),
    ...sections.map((s, i) => ({ label: `sections[${i}]`, keys: s.sources ?? [] })),
    ...items.map((s, i) => ({ label: `items[${i}]`, keys: s.sources ?? [] })),
    ...parts.map((s, i) => ({ label: `parts[${i}]`, keys: s.sources ?? [] })),
    ...acs.map((s, i) => ({ label: `acs[${i}]`, keys: s.sources ?? [] })),
    ...questions.map((s, i) => ({ label: `questions[${i}]`, keys: s.sources ?? [] })),
  ];
  const { pieces, srcOf, sourceIds } = await resolveNamedSources(tx, { projectId, scope: screenId, named, dropped });

  // Sections a node may name: this call's, and the screen's that stay.
  const sectionRows = await tx.section.findMany({ where: { screenId: screen.id } });
  const owned = input.replace ? await ownedElements(tx, { projectId, screenDbId: screen.id }) : { elements: [], screen: false };
  const callCodes = new Set(sections.map((s) => s.code));
  const leaving = new Set(owned.elements.filter((e) => e.kind === 'section' && !callCodes.has(e.key)).map((e) => e.key));
  const sectionKnown = (code: string) => callCodes.has(code) || (sectionRows.some((r) => r.code === code) && !leaving.has(code));

  const rows = await tx.node.findMany({ where: { screenId: screen.id, externalKey: { not: null } }, include: nodeInclude });
  const rowByKey = new Map(rows.map((r) => [r.externalKey!, r]));
  const nodeEntry = (label: string, kind: 'item' | 'part', e: { key: string; section?: string }) => {
    const row = rowByKey.get(e.key) ?? null;
    const scope = kind === 'part' ? 'screen' : 'node';
    if (row && row.specScope !== scope) throw new BusinessError(`${label}: "${e.key}" is ${kind === 'part' ? 'an item' : 'a part'} of this screen, not ${kind === 'part' ? 'a part' : 'an item'}`);
    if (e.section && !sectionKnown(e.section)) {
      throw new BusinessError(
        leaving.has(e.section)
          ? `${label}: section "${e.section}" is not in this call's sections, and replace: true deletes it`
          : `${label}: no section "${e.section}" on this screen or in this call`,
      );
    }
    return row;
  };

  const nodes: NodeEntry[] = [
    ...items.map((it, i): NodeEntry => {
      const label = `items[${i}]`;
      const row = nodeEntry(label, 'item', it);
      return {
        label,
        kind: 'item',
        key: it.key,
        row,
        src: srcOf(it),
        content: (b, primary) => ({
          ...b,
          name: { ...b.name, vi: it.name.vi, ...(it.name.ja ? { ja: it.name.ja } : {}) },
          type: it.type,
          section: it.section ?? b.section,
          required: it.required ?? b.required,
          min: scalar(it.min, b.min),
          max: scalar(it.max, b.max),
          default: scalar(it.default, b.default),
          formatPlaceholder: it.formatPlaceholder === undefined ? b.formatPlaceholder : it.formatPlaceholder || null,
          logic: withPrimary(b.logic, primary, it.logic),
        }),
        reading: (r, primary) => ({
          facts: withPrimary(r?.spec?.facts, primary, it.facts),
          gaps: withPrimary(r?.spec?.gaps, primary, it.gaps),
          noBoxReason: it.noBox ?? null,
        }),
      };
    }),
    ...parts.map((p, i): NodeEntry => {
      const label = `parts[${i}]`;
      const row = nodeEntry(label, 'part', p);
      return {
        label,
        kind: 'part',
        key: p.key,
        row,
        src: srcOf(p),
        content: (b, primary) => ({ ...b, name: withPrimary(b.name, primary, p.name), section: p.section ?? b.section, logic: withPrimary(b.logic, primary, p.logic) }),
        reading: (r) => ({ facts: (r?.spec?.facts ?? {}) as LocMap, gaps: (r?.spec?.gaps ?? {}) as LocMap, noBoxReason: r?.noBoxReason ?? null }),
      };
    }),
  ];

  // ACs and questions name nodes: this call's, or the screen's that stay.
  const callNodes = new Set([...items.map((it) => it.key), ...parts.map((pt) => pt.key)]);
  const leavingNodes = new Set(owned.elements.filter((e) => (e.kind === 'item' || e.kind === 'part') && !callNodes.has(e.key)).map((e) => e.key));
  const nodeKnown = (label: string, key: string) => {
    if (callNodes.has(key)) return;
    if (leavingNodes.has(key)) throw new BusinessError(`${label}: "${key}" is not in this call's items or parts, and replace: true deletes it`);
    if (!rowByKey.has(key)) throw new BusinessError(`${label}: no item or part "${key}" on this screen or in this call`);
  };
  const questionPlans = await planQuestions(tx, { screen, questions, srcOf, nodeKnown, sync });
  const callQuestionKeys = new Set(questions.map((q) => q.key));
  const leavingIssues = owned.elements.filter((e) => e.kind === 'question' && ISSUE_QUESTION_KEY.test(e.key) && !callQuestionKeys.has(e.key));
  const leavingQuestionIds = new Set(leavingIssues.map((e) => e.id));
  // The ACs, of any screen, that wait on a spec issue the call deletes: their wait may end with it.
  const issueKey = new Map(leavingIssues.map((e) => [e.id, e.key]));
  const waiting = leavingIssues.length
    ? (
        await tx.acceptanceCriterion.findMany({
          where: { waitQuestionId: { in: [...leavingQuestionIds] } },
          select: { id: true, externalKey: true, number: true, waitQuestionId: true, screen: { select: { screenId: true } } },
        })
      ).map((a) => {
        const key = a.externalKey ?? `AC-${a.number}`;
        return { id: a.id, ac: a.screen.screenId === screenId ? key : `${a.screen.screenId}/${key}`, question: issueKey.get(a.waitQuestionId!)! };
      })
    : [];
  const acPlans = await planAcs(tx, {
    screen,
    acs,
    srcOf,
    nodeKnown,
    callQuestions: new Set(questionPlans.map((q) => questionExternalKey(screen.screenId, q.key))),
    leavingQuestionIds,
  });

  return {
    pieces,
    sourceIds,
    waiting,
    owned,
    questions: questionPlans,
    acs: acPlans,
    sectionRows,
    rowCount: await tx.node.count({ where: { screenId: screen.id } }),
    fields: fields && { name: fields.name, description: fields.description, src: srcOf(fields) },
    sections: sections.map((s, i) => ({ label: `sections[${i}]`, code: s.code, name: s.name, row: sectionRows.find((r) => r.code === s.code) ?? null, src: srcOf(s) })),
    nodes,
    dropped: dropped.map((d) => ({ piece: pieces.get(d.piece)!, key: d.piece, reason: d.reason })),
  };
}

async function apply(
  tx: PrismaTx,
  actor: SessionUser,
  input: ParsedReadingScreenInput,
  screen: { id: string; screenId: string; projectId: string },
  syncId: string,
  p: Awaited<ReturnType<typeof plan>>,
): Promise<Pick<ReadingScreenResult, 'written' | 'deleted' | 'refreshedStale' | 'clearedWaits'> & { freed: string[] }> {
  const { projectId } = screen;
  const screenDbId = screen.id;
  const via = 'agent' as const;
  const primary = await primaryLanguageFor(tx, { projectId });
  const written: ReadingScreenResult['written'] = [];
  const deleted: ReadingScreenResult['deleted'] = [];
  const refreshedStale: RefreshedStale[] = [];
  const own = async (el: Parameters<typeof writeOwnedLinks>[1]['el'], src: OwnedSource, name: { kind: string; key: string }) => {
    const pieces = await writeOwnedLinks(tx, { projectId, syncId, el, src });
    if (pieces.length) refreshedStale.push({ ...name, pieces });
  };

  if (p.fields) {
    await tx.screen.update({
      where: { id: screenDbId },
      data: { ...(p.fields.name !== undefined ? { name: p.fields.name } : {}), ...(p.fields.description !== undefined ? { description: p.fields.description } : {}) },
    });
    await own({ kind: 'screen', id: screenDbId }, p.fields.src, { kind: 'screen', key: screen.screenId });
    written.push({ kind: 'screen', key: screen.screenId, action: 'updated' });
  }

  const sectionIds = new Map(p.sectionRows.map((r) => [r.code, r.id]));
  for (const s of p.sections) {
    let id = s.row?.id;
    if (s.row) {
      const name = withPrimary(s.row.name, primary, s.name);
      if (JSON.stringify(name) !== JSON.stringify(s.row.name)) await tx.section.update({ where: { id: s.row.id }, data: { name } });
    } else {
      id = (await createSectionInTx(tx, actor, screenDbId, { code: s.code, name: { [primary]: s.name } }, via)).id;
      sectionIds.set(s.code, id);
    }
    await own({ kind: 'section', id: id! }, s.src, { kind: 'section', key: s.code });
    written.push({ kind: 'section', key: s.code, action: s.row ? 'updated' : 'created' });
  }

  const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screenDbId });
  let zOrder = p.rowCount;
  for (const n of p.nodes) {
    const scope = n.kind === 'part' ? 'screen' : 'node';
    const want = n.content(n.row ? contentOfRow(n.row) : EMPTY_CONTENT, primary);
    const id =
      n.row?.id ??
      (
        await createSpecItemInTx(
          tx,
          actor,
          screenDbId,
          { itemName: want.name, itemType: want.type as ItemType, specScope: scope, figmaNodeId: null, figmaName: null, textContent: null, figmaComponentId: null, zOrder: zOrder++ },
          via,
        )
      ).id;
    // The row keeps its box (`keep`), so no geometry goes in.
    await writeNode(tx, actor, screenDbId, id, { key: n.key, scope }, { ...want, design: null, bbox: null }, nodeHash(want), {
      sectionIds,
      designByKey: new Map(),
      primaryLanguage: primary,
      changeRequestId,
      keep: { anchor: true, status: n.row?.status ?? IMPORTED_NODE_STATUS },
      reading: n.reading(n.row, primary),
    });
    await own({ kind: 'node', id }, n.src, { kind: n.kind, key: n.key });
    written.push({ kind: n.kind, key: n.key, action: n.row ? 'updated' : 'created' });
  }

  // Questions before ACs: an AC may wait on a question this call creates.
  const nodeKeys = [...new Set([...p.acs.map((a) => a.target), ...p.questions.flatMap((q) => (q.item ? [q.item] : []))])];
  const nodeOf = new Map(
    nodeKeys.length
      ? (await tx.node.findMany({ where: { screenId: screenDbId, externalKey: { in: nodeKeys } }, select: { id: true, externalKey: true, sectionId: true } })).map((r) => [r.externalKey!, r])
      : [],
  );
  const questionsRefreshed: RefreshedStale[] = [];
  const q = await writeQuestions(tx, {
    actor,
    screen,
    syncId,
    primary,
    plans: p.questions,
    nodeIdOf: new Map([...nodeOf].map(([k, r]) => [k, r.id])),
    refreshed: questionsRefreshed,
  });
  written.push(...(await writeAcs(tx, { actor, screen, syncId, changeRequestId, plans: p.acs, nodeOf, questionIdOf: q.idOf, refreshed: refreshedStale })));
  refreshedStale.push(...questionsRefreshed);
  written.push(...q.written);

  await undropSources(tx, p.sourceIds);
  await writeDroppedLinks(tx, { projectId, syncId, dropped: p.dropped });

  const doomed: NamedElement[] = [];
  if (input.replace) {
    // What the call does not name leaves the reading layer. A BrSE question stays, following the file again.
    const keysOf: Record<NamedElement['kind'], Set<string>> = {
      section: new Set(p.sections.map((s) => s.code)),
      item: new Set(p.nodes.map((n) => n.key)),
      part: new Set(p.nodes.map((n) => n.key)),
      ac: new Set(p.acs.map((a) => a.key)),
      question: new Set(p.questions.map((x) => x.key)),
    };
    for (const e of p.owned.elements) {
      if (keysOf[e.kind].has(e.key)) continue;
      if (e.kind === 'question' && !ISSUE_QUESTION_KEY.test(e.key)) await releaseQuestion(tx, { syncId, id: e.id });
      else doomed.push(e);
      deleted.push({ kind: e.kind, key: e.key, why: 'replace' });
    }
    if (p.owned.screen && !p.fields) {
      // The screen stays: its fields follow the file again from the next import.
      await releaseScreenFields(tx, { syncId, screenDbId });
      deleted.push({ kind: 'screen', key: screen.screenId, why: 'replace' });
    }
    const keep = new Set(p.dropped.map((d) => d.piece.id));
    for (const key of await removeUnlistedDropped(tx, { projectId, scope: screen.screenId, keep })) deleted.push({ kind: 'dropped', key, why: 'replace' });
  }
  const freed = await deleteScreenElements(tx, { projectId, screenDbId, elements: doomed });

  const covered = await coveredVerbatimElements(tx, { projectId, screenDbId });
  freed.push(...(await deleteScreenElements(tx, { projectId, screenDbId, elements: covered })));
  for (const e of covered) deleted.push({ kind: e.kind, key: e.key, why: 'covered' });

  if (p.nodes.length || doomed.length || covered.length) await publishScreenChange(tx, screenDbId, 'nodes.bulk', { userId: actor.id, via });
  if (p.acs.length || [...doomed, ...covered].some((e) => e.kind === 'ac')) await publishScreenChange(tx, screenDbId, 'ac.changed', { userId: actor.id, via });
  await publishScreenChange(tx, screenDbId, 'screen.changed', { userId: actor.id, via });
  // Those still there with no wait now: the delete ended it, or the call wrote the AC without one.
  const unwaited = p.waiting.length
    ? new Set((await tx.acceptanceCriterion.findMany({ where: { id: { in: p.waiting.map((w) => w.id) }, waitQuestionId: null }, select: { id: true } })).map((a) => a.id))
    : new Set<string>();
  const clearedWaits = p.waiting.filter((w) => unwaited.has(w.id)).map(({ ac, question }) => ({ ac, question }));
  return { written, deleted, refreshedStale, clearedWaits, freed: freed.filter((f) => f.scope === screen.screenId).map((f) => f.key) };
}

export async function writeReadingScreenCore(actor: SessionUser, rawInput: ReadingScreenInput): Promise<ActionResult<ReadingScreenResult>> {
  try {
    const parsed = readingScreenInputSchema.safeParse(rawInput);
    if (!parsed.success) return { success: false, error: formatInputError(parsed.error) };
    const input = parsed.data;
    const shapeError = checkShape(input);
    if (shapeError) return { success: false, error: shapeError };
    const screen = await prisma.screen.findUnique({
      where: { projectId_screenId: { projectId: input.projectId, screenId: input.screen } },
      select: { id: true, screenId: true, projectId: true },
    });
    if (!screen) return { success: false, error: `unknown screen "${input.screen}" in this project: use a screenCode from list_screens` };

    const data = await prisma.$transaction(
      async (tx) => {
        await assertScreenEditable(tx, screen.id);
        const sync = await newestFinishedSync(tx, screen.projectId);
        if (!sync) throw new BusinessError(NO_SYNC_ERROR);
        const planned = await plan(tx, input, screen, sync);

        const versionContext = { actorId: actor.id, source: 'rewrite' as const, reason: input.reason ?? null };
        return withScreenVersions(tx, [screen.id], versionContext, async () => {
          const gated = await runFingerprintGatedMutation(tx, screen.id, input.expectedFingerprint, async () => {
            const { freed, ...out } = await apply(tx, actor, input, screen, sync.id, planned);
            const status = await readingStatus(tx, { projectId: screen.projectId, scope: screen.screenId, rewriting: true });
            const check = await runReadingChecks(tx, { projectId: screen.projectId, screenDbId: screen.id }, status);
            refuseOnErrors(check);
            // Only the pieces of elements this call deleted come back with an import.
            const unshown = new Set(status.notShown);
            const reimport = freed.some((k) => unshown.has(k)) ? reimportCommand(sync) : null;
            return { ...out, notShown: status.notShown, reimport, check };
          });
          const newFingerprint = gated.newFingerprint ?? (await screenFingerprint(screen.id, tx, { record: true }));
          return { ...gated.data, newFingerprint: newFingerprint! };
        });
      },
      { timeout: TX_TIMEOUT_MS },
    );
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, LOG_CONTEXT) };
  }
}
