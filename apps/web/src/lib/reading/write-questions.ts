// The questions of `write_reading_screen` (design 2026-12-22-spec-rewrite §5.6). A BrSE question
// (`Qn`, imported from the spec file) gets its rewritten body, item and spec issue; its status,
// answer and priority keep following the file (`Qn#state` stays a verbatim link). A spec issue found
// while rewriting (`I-n`) is the reading layer's own question, created with the next project
// number. Runs inside the caller's transaction: `planQuestions` checks and resolves everything
// before the first write, `writeQuestions` writes.
import 'server-only';
import type { LocMap, ReadingIssue } from '@canonspec/shared';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import type { PrismaTx } from '@/lib/prisma';
import { questionRowHash } from '@/lib/spec-import/apply-ac-questions';
import { BusinessError } from '@/lib/spec-write/errors';
import { resolveIssue } from './issue';
import { releaseOwnedLinks, writeOwnedLinks, type OwnedSource, type RefreshedStale } from './owned-links';
import { BRSE_QUESTION_KEY, type ParsedReadingScreenInput } from './write-schema';

type QuestionInput = NonNullable<ParsedReadingScreenInput['questions']>[number];
type Screen = { id: string; screenId: string; projectId: string };

export type QuestionPlan = {
  label: string;
  key: string;
  externalKey: string;
  row: { id: string; body: unknown } | null;
  src: OwnedSource;
  body: string;
  item: string | null;
  priority: QuestionInput['priority'];
  issue: ReadingIssue | null;
};

/** A question's stored key: `<screenId>/Q3`, `<screenId>/I-2`. */
export const questionExternalKey = (screenId: string, key: string) => `${screenId}/${key}`;

/**
 * Checks the call's questions: a `Qn` must exist (the spec file made it) and takes no priority (the
 * file sets it, with its status and answer), `item` must be a node the
 * screen keeps (`nodeKnown` throws otherwise), and an issue's quotes must be in the pieces they name.
 */
export async function planQuestions(
  tx: PrismaTx,
  args: {
    screen: Screen;
    questions: QuestionInput[];
    srcOf: (e: QuestionInput) => OwnedSource;
    nodeKnown: (label: string, key: string) => void;
    sync: { id: string; commit: string | null };
  },
): Promise<QuestionPlan[]> {
  const { screen, questions } = args;
  if (!questions.length) return [];
  const rows = await tx.question.findMany({
    where: { projectId: screen.projectId, externalKey: { in: questions.map((q) => questionExternalKey(screen.screenId, q.key)) } },
    select: { id: true, externalKey: true, body: true },
  });
  const plans: QuestionPlan[] = [];
  for (const [i, q] of questions.entries()) {
    const label = `questions[${i}]`;
    const externalKey = questionExternalKey(screen.screenId, q.key);
    const row = rows.find((r) => r.externalKey === externalKey) ?? null;
    const brse = BRSE_QUESTION_KEY.test(q.key);
    if (brse && q.priority) throw new BusinessError(`${label}: the priority of Qn follows the spec file; set it only on I-n questions`);
    if (!row && brse) {
      throw new BusinessError(`${label}: no question "${q.key}" on this screen: a Qn question comes from the spec file; write a spec issue as I-n`);
    }
    if (q.item) args.nodeKnown(label, q.item);
    const issue = q.issue ? await resolveIssue(tx, screen.projectId, screen.screenId, q.issue, args.sync, `${label}.issue`) : null;
    plans.push({ label, key: q.key, externalKey, row, src: args.srcOf(q), body: q.body, item: q.item ?? null, priority: q.priority, issue });
  }
  return plans;
}

/** Writes the questions; returns each one's id by its stored key. */
export async function writeQuestions(
  tx: PrismaTx,
  args: {
    actor: SessionUser;
    screen: Screen;
    syncId: string;
    primary: string;
    plans: QuestionPlan[];
    nodeIdOf: ReadonlyMap<string, string>;
    /** Gets the questions whose stale links the write refreshed. */
    refreshed: RefreshedStale[];
  },
): Promise<{ written: { kind: 'question'; key: string; action: 'created' | 'updated' }[]; idOf: Map<string, string> }> {
  const { screen, plans, primary } = args;
  const written: { kind: 'question'; key: string; action: 'created' | 'updated' }[] = [];
  const idOf = new Map<string, string>();
  if (!plans.length) return { written, idOf };

  let next = 0;
  if (plans.some((p) => !p.row)) {
    // Same serialization as createQuestionsCore and the import.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`question:${screen.projectId}`}))`;
    next = ((await tx.question.aggregate({ where: { projectId: screen.projectId }, _max: { number: true } }))._max.number ?? 0) + 1;
  }
  for (const p of plans) {
    const nodeId = p.item ? args.nodeIdOf.get(p.item)! : null;
    const issue = p.issue ? (p.issue as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
    let id: string;
    if (p.row) {
      const body: LocMap = { ...((p.row.body ?? {}) as LocMap), [primary]: p.body };
      await tx.question.update({
        where: { id: p.row.id },
        data: { body: body as Prisma.InputJsonValue, nodeId, screenId: screen.id, issue, ...(p.priority ? { priority: p.priority } : {}) },
      });
      id = p.row.id;
    } else {
      id = (
        await tx.question.create({
          data: {
            projectId: screen.projectId,
            number: next++,
            externalKey: p.externalKey,
            screenId: screen.id,
            nodeId,
            body: { [primary]: p.body } as Prisma.InputJsonValue,
            priority: p.priority ?? 'normal',
            status: 'open',
            issue,
            createdById: args.actor.id,
            createdVia: 'agent',
          },
          select: { id: true },
        })
      ).id;
    }
    const refreshed = await writeOwnedLinks(tx, { projectId: screen.projectId, syncId: args.syncId, el: { kind: 'question', id }, src: p.src });
    if (refreshed.length) args.refreshed.push({ kind: 'question', key: p.key, pieces: refreshed });
    idOf.set(p.externalKey, id);
    written.push({ kind: 'question', key: p.key, action: p.row ? 'updated' : 'created' });
  }
  return { written, idOf };
}

/**
 * Gives a BrSE question back to the file (`replace: true` without it): its rewritten links become
 * verbatim, its spec issue goes, and its import hash is what it holds now, so the next import
 * writes the file's body and item.
 */
export async function releaseQuestion(tx: PrismaTx, args: { syncId: string; id: string }): Promise<void> {
  await releaseOwnedLinks(tx, { syncId: args.syncId, el: { kind: 'question', id: args.id } });
  const row = await tx.question.findUniqueOrThrow({ where: { id: args.id }, select: { body: true, node: { select: { id: true, externalKey: true } } } });
  await tx.question.update({ where: { id: args.id }, data: { issue: Prisma.DbNull, importHash: questionRowHash(row) } });
}
