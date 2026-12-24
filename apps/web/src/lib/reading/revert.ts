// Back to verbatim (design 2026-12-22-spec-rewrite §5.6, §11): elements of a screen leave the
// reading layer, so the file speaks for them again. A section, item, part, AC or spec issue (`I-n`)
// is deleted; its pieces are not shown until the next `canonspec import`, which recreates it
// verbatim (the builder lives in the CLI). A BrSE question (`Qn`) and the screen's own fields are
// never deleted: their links turn verbatim and the next import writes the file's text. One screen
// version, source `rewrite`. Runs inside the caller's transaction.
import 'server-only';
import type { SessionUser } from '@/lib/auth-guard';
import type { PrismaTx } from '@/lib/prisma';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { assertScreenEditable } from '@/lib/screen-editable';
import { withScreenVersions } from '@/lib/screen-versions/record';
import { linkColumn } from '@/lib/source/links';
import { BusinessError } from '@/lib/spec-write/errors';
import { runReadingChecks, type CheckResult } from './checks';
import { resolveElements, screenOf, type ElementKey, type ResolvedElement } from './element-keys';
import { deleteScreenElements, reimportCommand, releaseScreenFields, type NamedElement } from './screen-elements';
import { newestFinishedSync, readingStatus } from './status';
import { releaseQuestion } from './write-questions';
import { ISSUE_QUESTION_KEY } from './write-schema';
import { NO_SYNC_ERROR } from './write-screen';

export const REVERT_REASON = 'revert to verbatim';

export type RevertInput = { projectId: string; screen: string; elements: ElementKey[]; via?: 'agent' | 'ui' };
export type RevertResult = {
  /** As the call named them, in its order. A `Qn` question and `screen` stay as rows and follow the file again. */
  deleted: { kind: string; key: string }[];
  /** The screen's pieces now in no element, until the next import. */
  notShown: string[];
  /** The command that recreates the deleted elements verbatim. */
  reimport: string;
  check: CheckResult;
};

/** What one element becomes: deleted, or (a BrSE question, the screen's fields) given back to the file. */
function plan(el: ResolvedElement): { release: 'question' | 'screen' } | { delete: NamedElement } {
  const { ref, key } = el;
  if (ref.kind === 'screen') return { release: 'screen' };
  if (ref.kind === 'question') {
    return ISSUE_QUESTION_KEY.test(el.storedKey.replace(/^.*\//, '')) ? { delete: { kind: 'question', id: ref.id, key } } : { release: 'question' };
  }
  if (ref.kind === 'node') return { delete: { kind: el.kind === 'item' ? 'item' : 'part', id: ref.id, key } };
  if (ref.kind === 'section' || ref.kind === 'ac') return { delete: { kind: ref.kind, id: ref.id, key } };
  throw new BusinessError(`${el.kind} ${key}: revert_to_verbatim reverts a screen's sections, items, parts, ACs, questions and fields`);
}

export async function revertToVerbatim(tx: PrismaTx, actor: SessionUser, input: RevertInput): Promise<RevertResult> {
  const { projectId } = input;
  if (!input.elements.length) throw new BusinessError('nothing to revert: give elements');
  const screen = await screenOf(tx, projectId, input.screen);
  await assertScreenEditable(tx, screen.id);
  const sync = await newestFinishedSync(tx, projectId);
  if (!sync) throw new BusinessError(NO_SYNC_ERROR);

  const resolved = await resolveElements(tx, projectId, screen, input.elements);
  const plans = resolved.map((el) => ({ el, what: plan(el) }));
  for (const { el } of plans) {
    const owned = await tx.sourceLink.findFirst({ where: { [linkColumn(el.ref.kind)]: el.ref.id, mode: { in: ['rewritten', 'added'] } }, select: { id: true } });
    if (!owned) throw new BusinessError(`${el.kind} ${el.key} is already verbatim`);
  }

  return withScreenVersions(tx, [screen.id], { actorId: actor.id, source: 'rewrite', reason: REVERT_REASON }, async () => {
    const doomed: NamedElement[] = [];
    for (const { el, what } of plans) {
      if ('delete' in what) doomed.push(what.delete);
      else if (what.release === 'question') await releaseQuestion(tx, { syncId: sync.id, id: el.ref.id });
      else await releaseScreenFields(tx, { syncId: sync.id, screenDbId: screen.id });
    }
    await deleteScreenElements(tx, { projectId, screenDbId: screen.id, elements: doomed });

    const via = input.via ?? 'agent';
    if (doomed.some((e) => e.kind === 'item' || e.kind === 'part' || e.kind === 'section')) await publishScreenChange(tx, screen.id, 'nodes.bulk', { userId: actor.id, via });
    if (doomed.some((e) => e.kind === 'ac')) await publishScreenChange(tx, screen.id, 'ac.changed', { userId: actor.id, via });
    await publishScreenChange(tx, screen.id, 'screen.changed', { userId: actor.id, via });

    const status = await readingStatus(tx, { projectId, scope: screen.screenId, rewriting: true });
    const check = await runReadingChecks(tx, { projectId, screenDbId: screen.id }, status);
    return { deleted: resolved.map((el) => ({ kind: el.kind, key: el.key })), notShown: status.notShown, reimport: reimportCommand(sync), check };
  });
}
