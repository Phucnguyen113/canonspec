// The ACs of `write_reading_screen` (design 2026-12-22-spec-rewrite §5.6): upserted by key, each
// with a title, exactly one target (an item or part of the screen), the target's section, and the
// question it waits on. Numbers and order as the import gives them (apply-ac-questions.ts); an
// `AcRevision` per change, as ac-write-core.ts writes one. Runs inside the caller's transaction:
// `planAcs` checks and resolves everything before the first write, `writeAcs` writes.
import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import type { PrismaTx } from '@/lib/prisma';
import { resolveQuestionCode } from '@/lib/questions/core';
import { BusinessError } from '@/lib/spec-write/errors';
import { writeOwnedLinks, type OwnedSource, type RefreshedStale } from './owned-links';
import { questionExternalKey } from './write-questions';
import type { ParsedReadingScreenInput } from './write-schema';

type AcInput = NonNullable<ParsedReadingScreenInput['acs']>[number];
type Screen = { id: string; screenId: string; projectId: string };

/** The question an AC waits on: an existing row, or a question this call creates (by stored key). */
type WaitRef = { id: string } | { externalKey: string } | null;

export type AcPlan = {
  label: string;
  key: string;
  src: OwnedSource;
  title: string;
  given: string;
  when: string;
  then: string;
  verify: AcInput['verify'];
  target: string;
  wait: WaitRef;
};

const BARE_QUESTION = /^(?:Q\d+|I-\d+)$/;

/**
 * Checks the call's ACs: the target must be a node the screen keeps (`nodeKnown` throws
 * otherwise); the wait question must exist or be one of this call's questions, and not be one
 * the call deletes (`leavingQuestionIds`).
 */
export async function planAcs(
  tx: PrismaTx,
  args: {
    screen: Screen;
    acs: AcInput[];
    srcOf: (e: AcInput) => OwnedSource;
    nodeKnown: (label: string, key: string) => void;
    /** Stored keys of the call's questions. */
    callQuestions: ReadonlySet<string>;
    leavingQuestionIds: ReadonlySet<string>;
  },
): Promise<AcPlan[]> {
  const { screen, acs } = args;
  if (!acs.length) return [];
  const questions = acs.some((a) => a.waitQuestion)
    ? await tx.question.findMany({ where: { projectId: screen.projectId }, select: { id: true, number: true, externalKey: true } })
    : [];
  const waitOf = (label: string, code: string | undefined): WaitRef => {
    if (!code) return null;
    const unknown = () => new BusinessError(`${label}: unknown wait question "${code}"`);
    const full = BARE_QUESTION.test(code) ? questionExternalKey(screen.screenId, code) : code.includes('/') ? code : null;
    let id: string;
    if (full) {
      if (args.callQuestions.has(full)) return { externalKey: full };
      const hit = questions.find((q) => q.externalKey === full);
      if (!hit) throw unknown();
      id = hit.id;
    } else {
      const r = resolveQuestionCode(questions, code);
      if ('error' in r) throw unknown();
      id = r.id;
    }
    if (args.leavingQuestionIds.has(id)) throw new BusinessError(`${label}: wait question "${code}" is not in this call, and replace: true deletes it`);
    return { id };
  };
  return acs.map((a, i) => {
    const label = `acs[${i}]`;
    args.nodeKnown(label, a.target);
    return {
      label,
      key: a.key,
      src: args.srcOf(a),
      title: a.title,
      given: a.given,
      when: a.when,
      then: a.then,
      verify: a.verify,
      target: a.target,
      wait: waitOf(label, a.waitQuestion),
    };
  });
}

/** What an `AcRevision` holds (ac-write-core.ts). */
type RevisionData = { given: string; when: string; then: string; verify: string; status: string; sectionId: string | null; targetIds: string[] };

export async function writeAcs(
  tx: PrismaTx,
  args: {
    actor: SessionUser;
    screen: Screen;
    syncId: string;
    changeRequestId: string | null;
    plans: AcPlan[];
    nodeOf: ReadonlyMap<string, { id: string; sectionId: string | null }>;
    questionIdOf: ReadonlyMap<string, string>;
    /** Gets the ACs whose stale links the write refreshed. */
    refreshed: RefreshedStale[];
  },
): Promise<{ kind: 'ac'; key: string; action: 'created' | 'updated' }[]> {
  const { screen, plans } = args;
  if (!plans.length) return [];
  const rows = await tx.acceptanceCriterion.findMany({ where: { screenId: screen.id }, include: { targets: { select: { nodeId: true } } } });
  const byKey = new Map(rows.filter((r) => r.externalKey).map((r) => [r.externalKey!, r]));

  // Numbers as the import gives them: the key's own n when free on the screen, else max + 1.
  const taken = new Set(rows.map((r) => r.number));
  const numberOf = new Map<string, number>();
  for (const p of plans) {
    if (byKey.has(p.key)) continue;
    const n = Number(/^AC-(\d+)$/.exec(p.key)?.[1]);
    if (Number.isSafeInteger(n) && n > 0 && !taken.has(n)) {
      taken.add(n);
      numberOf.set(p.key, n);
    }
  }
  let nextNumber = Math.max(0, ...taken);
  let nextOrder = Math.max(-1, ...rows.map((r) => r.order)) + 1;

  const written: { kind: 'ac'; key: string; action: 'created' | 'updated' }[] = [];
  const revisions: Prisma.AcRevisionCreateManyInput[] = [];
  for (const p of plans) {
    const target = args.nodeOf.get(p.target)!;
    const waitQuestionId = p.wait === null ? null : 'id' in p.wait ? p.wait.id : args.questionIdOf.get(p.wait.externalKey)!;
    const row = byKey.get(p.key);
    const fields = { title: p.title, given: p.given, when: p.when, then: p.then, sectionId: target.sectionId, waitQuestionId };
    let id: string;
    let snapshot: RevisionData;
    if (row) {
      id = row.id;
      const verify = p.verify ?? row.verify;
      snapshot = { given: p.given, when: p.when, then: p.then, verify, status: row.status, sectionId: target.sectionId, targetIds: [target.id] };
      const sameTarget = row.targets.length === 1 && row.targets[0].nodeId === target.id;
      const same =
        sameTarget &&
        row.title === p.title &&
        row.given === p.given &&
        row.when === p.when &&
        row.then === p.then &&
        row.verify === verify &&
        row.sectionId === target.sectionId &&
        row.waitQuestionId === waitQuestionId;
      if (!same) {
        await tx.acceptanceCriterion.update({ where: { id }, data: { ...fields, verify } });
        if (!sameTarget) {
          await tx.acceptanceCriterionTarget.deleteMany({ where: { acId: id } });
          await tx.acceptanceCriterionTarget.create({ data: { acId: id, nodeId: target.id } });
        }
        revisions.push({ acId: id, actorId: args.actor.id, changeRequestId: args.changeRequestId, data: snapshot });
      }
    } else {
      const verify = p.verify ?? 'manual';
      id = (
        await tx.acceptanceCriterion.create({
          data: {
            screenId: screen.id,
            number: numberOf.get(p.key) ?? ++nextNumber,
            order: nextOrder++,
            externalKey: p.key,
            ...fields,
            verify,
            status: 'confirmed',
            targets: { create: { nodeId: target.id } },
          },
          select: { id: true },
        })
      ).id;
      snapshot = { given: p.given, when: p.when, then: p.then, verify, status: 'confirmed', sectionId: target.sectionId, targetIds: [target.id] };
      revisions.push({ acId: id, actorId: args.actor.id, changeRequestId: args.changeRequestId, data: snapshot });
    }
    const refreshed = await writeOwnedLinks(tx, { projectId: screen.projectId, syncId: args.syncId, el: { kind: 'ac', id }, src: p.src });
    if (refreshed.length) args.refreshed.push({ kind: 'ac', key: p.key, pieces: refreshed });
    written.push({ kind: 'ac', key: p.key, action: row ? 'updated' : 'created' });
  }
  if (revisions.length) await tx.acRevision.createMany({ data: revisions });
  return written;
}
