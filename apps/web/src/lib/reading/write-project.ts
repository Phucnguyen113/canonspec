// write_reading_project (design 2026-12-22-spec-rewrite §5.5.5, §5.6): the project parts' reading
// layer in one transaction: shared specs (by their key in the spec folder), the overview, actors
// (by their key) and flows (by their key; `docs/screen-flow.md` has no verbatim flow), each linked
// to the project pieces it was written from (`rewritten`, at their current hash) or marked `added`
// with the reason, plus the project pieces with nothing for a reader (`dropped`). From then on the
// project import leaves these rows alone (the screen write is the model: write-screen.ts).
//
// The cores' rules hold: a shared spec's new text goes through `updateSharedSpecInTx` (consumer
// screens locked, an approved one refusing the call, change requests settled, the text fanned out
// to the items linked to it); an approved overview refuses writes to it and its actors; an
// approved flow refuses writes; a shared spec with linked items, an actor used by a step and a
// member of an open change request are never deleted.
import 'server-only';
import type { LocMap } from '@canonspec/shared';
import type { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { openMembershipFor } from '@/lib/change-request/members';
import { actorInUseMessage } from '@/lib/flows/actor-in-use';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { lockProjectSource } from '@/lib/source/project-lock';
import { importRowHash } from '@/lib/spec-import/hash';
import type { ActionResult } from '@/lib/spec-write/action-result';
import { BusinessError, classifySpecWriteError } from '@/lib/spec-write/errors';
import { createFlowInTx, setFlowStepsInTx, type FlowStepSync } from '@/lib/spec-write/flows-core';
import { assertFlowEditable, assertOverviewEditable, NARRATIVE_LOCKED_MCP_MESSAGE, NarrativeLockedError } from '@/lib/spec-write/narrative-lock';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import { nextSharedSpecCode, updateSharedSpecInTx } from '@/lib/spec-write/shared-spec-core';
import { refuseOnErrors, runProjectReadingChecks, type CheckResult } from './checks';
import { releaseOwnedLinks, removeUnlistedDropped, undropSources, writeDroppedLinks, writeOwnedLinks, type OwnedSource, type RefreshedStale } from './owned-links';
import { entryShapeError, firstDuplicateKey, resolveNamedSources } from './write-entries';
import { reimportCommand } from './screen-elements';
import { newestFinishedSync, OWNING_LINK, readingStatus } from './status';
import { TX_TIMEOUT_MS } from './tx-timeout';
import { formatInputError, readingProjectInputSchema, type ParsedReadingProjectInput, type ReadingProjectInput } from './write-schema';
import { NO_SYNC_ERROR, withPrimary } from './write-screen';

type ProjectKind = 'shared' | 'overview' | 'actor' | 'flow';

export type ReadingProjectResult = {
  /** In input order: shared specs, the overview, actors, flows. */
  written: { kind: ProjectKind; key: string; action: 'created' | 'updated' }[];
  /** `overview`: it follows the file again (not deleted); `dropped`: a dropped link removed. */
  deleted: { kind: ProjectKind | 'dropped'; key: string; why: 'replace' }[];
  /** Project pieces now in no element. */
  notShown: string[];
  /** The command that brings this call's deleted shared specs and actors back verbatim; null when it deleted none linked to the files. */
  reimport: string | null;
  /** Elements that were stale and this call made current (their stale links moved to the pieces' current text), in input order. */
  refreshedStale: RefreshedStale[];
  check: CheckResult;
};

const LOG_CONTEXT = 'writeReadingProjectCore';
const OVERVIEW_KEY = 'overview';

// The import's edit-detection hashes (apply-project.ts): a row the reading layer wrote holds what
// it wrote, so a row given back to the file is written by the next import, not found edited.
const sharedHash = (name: string, logic: string) => importRowHash('shared', { name, logic });
const actorHash = (name: string, description: string) => importRowHash('actor', { name, description });
const overviewHash = (body: string) => importRowHash('overview', { body });
const json = (loc: LocMap) => loc as unknown as Prisma.InputJsonValue;
const textOf = (loc: unknown, lang: string): string => {
  const v = (loc as Record<string, unknown> | null)?.[lang];
  return typeof v === 'string' ? v : '';
};
/** The approved lock (narrative-lock.ts), its refusal naming what the call was about to write. */
async function labelled(what: string, assertEditable: () => Promise<void>): Promise<void> {
  try {
    await assertEditable();
  } catch (err) {
    if (err instanceof NarrativeLockedError) throw new BusinessError(`${what}: ${NARRATIVE_LOCKED_MCP_MESSAGE}`);
    throw err;
  }
}

/** The checks that need no database: one source per entry, one target per step, no key twice, something to write. */
function checkShape(input: ParsedReadingProjectInput): string | null {
  const { shared = [], overview, actors = [], flows = [], dropped = [] } = input;
  if (!input.replace && !shared.length && !overview && !actors.length && !flows.length && !dropped.length) {
    return 'nothing to write: give shared, overview, actors, flows or dropped (or replace: true)';
  }
  const entries: [string, { sources?: string[]; added?: string }][] = [
    ...shared.map((s, i) => [`shared[${i}]`, s] as [string, typeof s]),
    ...(overview ? [['overview', overview] as [string, typeof overview]] : []),
    ...actors.map((a, i) => [`actors[${i}]`, a] as [string, typeof a]),
    ...flows.map((f, i) => [`flows[${i}]`, f] as [string, typeof f]),
  ];
  const shapeError = entryShapeError(entries);
  if (shapeError) return shapeError;
  for (const [i, f] of flows.entries()) {
    for (const [j, s] of f.steps.entries()) {
      if (s.screen !== undefined && s.external !== undefined) return `flows[${i}].steps[${j}]: give either screen or external, not both`;
      if (s.screen === undefined && s.external === undefined) return `flows[${i}].steps[${j}]: give screen (a screen id) or external (a step off the screens)`;
    }
  }
  const seen = firstDuplicateKey;
  return (
    seen(shared.map((s, i) => ({ key: s.key, label: `shared[${i}]` }))) ??
    seen(actors.map((a, i) => ({ key: a.key, label: `actors[${i}]` }))) ??
    seen(flows.map((f, i) => ({ key: f.key, label: `flows[${i}]` }))) ??
    seen(dropped.map((d, i) => ({ key: d.piece, label: `dropped[${i}]` })))
  );
}

type Owned = { kind: ProjectKind; id: string; key: string };

/** The project elements the reading layer owns (a `rewritten` or, not part-1 kept, `added` link). */
async function ownedProjectElements(tx: PrismaTx, projectId: string): Promise<Owned[]> {
  const links = await tx.sourceLink.findMany({
    where: {
      projectId,
      AND: [OWNING_LINK, { OR: [{ sharedSpecId: { not: null } }, { overviewId: { not: null } }, { actorId: { not: null } }, { flowId: { not: null } }] }],
    },
    select: {
      sharedSpec: { select: { id: true, externalKey: true, code: true } },
      overview: { select: { id: true } },
      actor: { select: { id: true, externalKey: true } },
      flow: { select: { id: true, externalKey: true, code: true } },
    },
  });
  const byId = new Map<string, Owned>();
  for (const l of links) {
    if (l.sharedSpec) byId.set(l.sharedSpec.id, { kind: 'shared', id: l.sharedSpec.id, key: l.sharedSpec.externalKey ?? l.sharedSpec.code });
    else if (l.overview) byId.set(l.overview.id, { kind: 'overview', id: l.overview.id, key: OVERVIEW_KEY });
    else if (l.actor) byId.set(l.actor.id, { kind: 'actor', id: l.actor.id, key: l.actor.externalKey ?? l.actor.id });
    else if (l.flow) byId.set(l.flow.id, { kind: 'flow', id: l.flow.id, key: l.flow.externalKey ?? l.flow.code });
  }
  return [...byId.values()];
}

/** Everything the write needs, read and checked before the first write. */
async function plan(tx: PrismaTx, input: ParsedReadingProjectInput, primary: string) {
  const { projectId, shared = [], overview, actors = [], flows = [], dropped = [] } = input;

  // Every source, resolved once in the project scope; an error names the first entry that names the key.
  const named: { label: string; keys: string[] }[] = [
    ...shared.map((s, i) => ({ label: `shared[${i}]`, keys: s.sources ?? [] })),
    ...(overview?.sources ? [{ label: 'overview', keys: overview.sources }] : []),
    ...actors.map((a, i) => ({ label: `actors[${i}]`, keys: a.sources ?? [] })),
    ...flows.map((f, i) => ({ label: `flows[${i}]`, keys: f.sources ?? [] })),
  ];
  const { pieces, srcOf, sourceIds } = await resolveNamedSources(tx, { projectId, scope: '', named, dropped });

  // Flow steps name the project's screens by their screen id.
  const stepScreens = [...new Set(flows.flatMap((f) => f.steps.flatMap((s) => (s.screen ? [s.screen] : []))))];
  const screenDbId = new Map(
    stepScreens.length
      ? (await tx.screen.findMany({ where: { projectId, screenId: { in: stepScreens } }, select: { id: true, screenId: true } })).map((s) => [s.screenId, s.id])
      : [],
  );
  for (const [i, f] of flows.entries()) {
    for (const [j, s] of f.steps.entries()) {
      if (s.screen && !screenDbId.has(s.screen)) throw new BusinessError(`flows[${i}].steps[${j}].screen: unknown screen "${s.screen}" in this project: use a screenCode from list_screens`);
    }
  }

  const sharedRows = new Map(
    (await tx.sharedSpec.findMany({ where: { projectId, externalKey: { in: shared.map((s) => s.key) } } })).map((r) => [r.externalKey!, r]),
  );
  const overviewRow = await tx.projectOverview.findUnique({ where: { projectId } });
  const actorRows = new Map(
    overviewRow ? (await tx.actor.findMany({ where: { overviewId: overviewRow.id, externalKey: { in: actors.map((a) => a.key) } } })).map((r) => [r.externalKey!, r]) : [],
  );
  const flowRows = new Map(
    (
      await tx.flow.findMany({
        where: { projectId, externalKey: { in: flows.map((f) => f.key) } },
        include: { steps: { select: { id: true }, orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
      })
    ).map((r) => [r.externalKey!, r]),
  );

  // Under replace: the owned elements the call does not name, checked before anything is written.
  const owned = input.replace ? await ownedProjectElements(tx, projectId) : [];
  const keep = { shared: new Set(shared.map((s) => s.key)), actor: new Set(actors.map((a) => a.key)), flow: new Set(flows.map((f) => f.key)) };
  const doomed = owned.filter((e) => e.kind !== 'overview' && !keep[e.kind].has(e.key));
  const releaseOverview = owned.find((e) => e.kind === 'overview' && !overview) ?? null;

  const doomedShared = doomed.filter((e) => e.kind === 'shared');
  const linkedShared: string[] = [];
  for (const e of doomedShared) {
    const consumers = await tx.spec.count({ where: { sharedSpecId: e.id } });
    if (consumers) linkedShared.push(`${e.key} (${consumers} item(s))`);
    const held = await openMembershipFor(tx, { kind: 'shared_spec', targetId: e.id });
    if (held) throw new BusinessError(`replace: true would delete shared spec ${e.key}, which is part of ${held.code}: name it in shared, or finish ${held.code} first`);
  }
  if (linkedShared.length) {
    throw new BusinessError(`replace: true would delete shared specs with linked items: ${linkedShared.join(', ')}. Name them in shared, or unlink the items first`);
  }
  const doomedFlows = doomed.filter((e) => e.kind === 'flow');
  for (const e of doomedFlows) {
    await labelled(`replace: true would delete flow ${e.key}`, () => assertFlowEditable(tx, e.id));
    const held = await openMembershipFor(tx, { kind: 'flow', targetId: e.id });
    if (held) throw new BusinessError(`replace: true would delete flow ${e.key}, which is part of ${held.code}: name it in flows, or finish ${held.code} first`);
  }
  const doomedActors = doomed.filter((e) => e.kind === 'actor');
  for (const e of doomedActors) {
    // Steps of flows this call deletes go with them.
    const used = await tx.flowStepActor.count({ where: { actorId: e.id, step: { flowId: { notIn: doomedFlows.map((f) => f.id) } } } });
    if (used) throw new BusinessError(`replace: true would delete actor ${e.key}: ${actorInUseMessage(used)}. Name it in actors, or take it off those steps first`);
  }

  // The approved locks, before the first write: the overview (its body, its actors), then each flow written.
  if (overviewRow && (overview || actors.length || doomedActors.length || releaseOverview)) {
    await labelled('the project overview (and its actors)', () => assertOverviewEditable(tx, overviewRow.id));
  }
  for (const [i, f] of flows.entries()) {
    const row = flowRows.get(f.key);
    if (!row) continue;
    await labelled(`flows[${i}]: flow ${f.key}`, () => assertFlowEditable(tx, row.id));
  }

  // Only a deleted row that came from the files (linked to a piece) comes back with the next import.
  const fromFiles = [...doomedShared, ...doomedActors].length
    ? (await tx.sourceLink.count({
        where: { pieceId: { not: null }, OR: [{ sharedSpecId: { in: doomedShared.map((e) => e.id) } }, { actorId: { in: doomedActors.map((e) => e.id) } }] },
      })) > 0
    : false;

  return {
    sourceIds,
    shared: shared.map((s) => ({ ...s, row: sharedRows.get(s.key) ?? null, src: srcOf(s) })),
    overview: overview && { body: overview.body, src: srcOf(overview) },
    overviewRow,
    actors: actors.map((a) => ({ ...a, row: actorRows.get(a.key) ?? null, src: srcOf(a) })),
    flows: flows.map((f) => ({
      ...f,
      row: flowRows.get(f.key) ?? null,
      src: srcOf(f),
      steps: f.steps.map((s) => ({ screenDbId: s.screen ? screenDbId.get(s.screen)! : null, external: s.external ?? null, note: s.note })),
    })),
    dropped: dropped.map((d) => ({ piece: pieces.get(d.piece)!, reason: d.reason })),
    doomed: { shared: doomedShared, actors: doomedActors, flows: doomedFlows, fromFiles },
    releaseOverview,
    primary,
  };
}

async function apply(
  tx: PrismaTx,
  actor: SessionUser,
  input: ParsedReadingProjectInput,
  syncId: string,
  p: Awaited<ReturnType<typeof plan>>,
): Promise<Pick<ReadingProjectResult, 'written' | 'deleted' | 'refreshedStale'>> {
  const { projectId } = input;
  const { primary } = p;
  const written: ReadingProjectResult['written'] = [];
  const deleted: ReadingProjectResult['deleted'] = [];
  const refreshedStale: RefreshedStale[] = [];
  const own = async (el: Parameters<typeof writeOwnedLinks>[1]['el'], src: OwnedSource, key: string) => {
    const pieces = await writeOwnedLinks(tx, { projectId, syncId, el, src });
    if (pieces.length) refreshedStale.push({ kind: el.kind, key, pieces });
  };

  // ---- shared specs ----
  let codeCursor: number | null = null;
  for (const s of p.shared) {
    let id = s.row?.id;
    if (s.row) {
      const logicChanged = textOf(s.row.logic, primary) !== s.logic;
      const patch = { ...(s.row.name !== s.name ? { name: s.name } : {}), ...(logicChanged ? { logic: { [primary]: s.logic } } : {}) };
      // The core's own write: consumer screens locked (an approved one refuses the call), change
      // requests settled, the new text fanned out to the items linked to it.
      if (patch.name !== undefined || patch.logic !== undefined) await updateSharedSpecInTx(tx, actor, s.row.id, patch, { via: 'agent', versionReason: input.reason ?? null });
      await tx.sharedSpec.update({ where: { id: s.row.id }, data: { importHash: sharedHash(s.name, s.logic) } });
    } else {
      if (codeCursor === null) codeCursor = Number.parseInt((await nextSharedSpecCode(tx, projectId)).slice(3), 10);
      const code = `CS-${String(codeCursor++).padStart(2, '0')}`;
      id = (
        await tx.sharedSpec.create({
          data: { projectId, code, name: s.name, logic: json({ [primary]: s.logic }), externalKey: s.key, importHash: sharedHash(s.name, s.logic) },
          select: { id: true },
        })
      ).id;
    }
    await own({ kind: 'shared', id: id! }, s.src, s.key);
    written.push({ kind: 'shared', key: s.key, action: s.row ? 'updated' : 'created' });
  }

  // ---- overview and actors ----
  let overviewId = p.overviewRow?.id ?? null;
  const ensureOverview = async () => (overviewId ??= (await tx.projectOverview.upsert({ where: { projectId }, create: { projectId }, update: {}, select: { id: true } })).id);
  if (p.overview) {
    const id = await ensureOverview();
    const body = withPrimary(p.overviewRow?.body, primary, p.overview.body);
    await tx.projectOverview.update({ where: { id }, data: { body: json(body), importHash: overviewHash(p.overview.body) } });
    await own({ kind: 'overview', id }, p.overview.src, OVERVIEW_KEY);
    written.push({ kind: 'overview', key: OVERVIEW_KEY, action: p.overviewRow ? 'updated' : 'created' });
  }
  if (p.actors.length) {
    const ovId = await ensureOverview();
    let order = ((await tx.actor.aggregate({ where: { overviewId: ovId }, _max: { order: true } }))._max.order ?? -1) + 1;
    for (const a of p.actors) {
      const name = withPrimary(a.row?.name, primary, a.name);
      const description = withPrimary(a.row?.description, primary, a.description);
      const data = { name: json(name), description: json(description), importHash: actorHash(a.name, a.description ?? '') };
      const id = a.row
        ? (await tx.actor.update({ where: { id: a.row.id }, data, select: { id: true } })).id
        : (await tx.actor.create({ data: { overviewId: ovId, externalKey: a.key, order: order++, ...data }, select: { id: true } })).id;
      await own({ kind: 'actor', id }, a.src, a.key);
      written.push({ kind: 'actor', key: a.key, action: a.row ? 'updated' : 'created' });
    }
  }

  // ---- flows: steps replaced in order, as set_flow_steps does (step i keeps the i-th step's row and users) ----
  for (const f of p.flows) {
    let id = f.row?.id;
    if (f.row) {
      await tx.flow.update({ where: { id: f.row.id }, data: { name: json(withPrimary(f.row.name, primary, f.name)), purpose: json(withPrimary(f.row.purpose, primary, f.purpose)) } });
    } else {
      id = (await createFlowInTx(tx, { projectId, name: { [primary]: f.name }, externalKey: f.key })).id;
      if (f.purpose) await tx.flow.update({ where: { id }, data: { purpose: json({ [primary]: f.purpose }) } });
    }
    const current = f.row?.steps ?? [];
    const steps: FlowStepSync[] = f.steps.map((s, i) => ({
      ...(current[i] ? { stepId: current[i].id } : {}),
      target: s.screenDbId ? { kind: 'screen', screenId: s.screenDbId } : { kind: 'external' },
      ...(s.external ? { title: { [primary]: s.external } } : {}),
      note: { [primary]: s.note },
    }));
    await setFlowStepsInTx(tx, { flowId: id!, steps, deleteStepIds: current.slice(f.steps.length).map((s) => s.id) });
    await own({ kind: 'flow', id: id! }, f.src, f.key);
    written.push({ kind: 'flow', key: f.key, action: f.row ? 'updated' : 'created' });
  }

  await undropSources(tx, p.sourceIds);
  await writeDroppedLinks(tx, { projectId, syncId, dropped: p.dropped });

  if (input.replace) {
    // Flows first: their steps go with them, so an actor only they used can go too.
    const { flows, actors, shared } = p.doomed;
    if (flows.length) await tx.flow.deleteMany({ where: { id: { in: flows.map((e) => e.id) }, projectId } });
    if (actors.length) await tx.actor.deleteMany({ where: { id: { in: actors.map((e) => e.id) } } });
    if (shared.length) await tx.sharedSpec.deleteMany({ where: { id: { in: shared.map((e) => e.id) }, projectId } });
    for (const e of [...shared, ...actors, ...flows]) deleted.push({ kind: e.kind, key: e.key, why: 'replace' });
    if (p.releaseOverview) {
      // The overview stays: its body follows the file again from the next import.
      const row = await tx.projectOverview.findUniqueOrThrow({ where: { id: p.releaseOverview.id }, select: { body: true } });
      await releaseOwnedLinks(tx, { syncId, el: { kind: 'overview', id: p.releaseOverview.id } });
      await tx.projectOverview.update({ where: { id: p.releaseOverview.id }, data: { importHash: overviewHash(textOf(row.body, primary)) } });
      deleted.push({ kind: 'overview', key: OVERVIEW_KEY, why: 'replace' });
    }
    const keep = new Set(p.dropped.map((d) => d.piece.id));
    for (const key of await removeUnlistedDropped(tx, { projectId, scope: '', keep })) deleted.push({ kind: 'dropped', key, why: 'replace' });
  }
  return { written, deleted, refreshedStale };
}

export async function writeReadingProjectCore(actor: SessionUser, rawInput: ReadingProjectInput): Promise<ActionResult<ReadingProjectResult>> {
  try {
    const parsed = readingProjectInputSchema.safeParse(rawInput);
    if (!parsed.success) return { success: false, error: formatInputError(parsed.error) };
    const input = parsed.data;
    const shapeError = checkShape(input);
    if (shapeError) return { success: false, error: shapeError };

    const data = await prisma.$transaction(
      async (tx) => {
        // A project import running alongside would read the links before this write and write them back after.
        await lockProjectSource(tx, input.projectId);
        const sync = await newestFinishedSync(tx, input.projectId);
        if (!sync) throw new BusinessError(NO_SYNC_ERROR);
        const primary = await primaryLanguageFor(tx, { projectId: input.projectId });
        const planned = await plan(tx, input, primary);
        const out = await apply(tx, actor, input, sync.id, planned);
        const status = await readingStatus(tx, { projectId: input.projectId, scope: '' });
        const check = await runProjectReadingChecks(tx, input.projectId, status);
        refuseOnErrors(check);
        // A deleted shared spec or actor from the files comes back verbatim with the next import (a flow does not: the files have none).
        const reimport = planned.doomed.fromFiles ? reimportCommand(sync) : null;
        return { ...out, notShown: status.notShown, reimport, check };
      },
      { timeout: TX_TIMEOUT_MS },
    );
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, LOG_CONTEXT) };
  }
}
