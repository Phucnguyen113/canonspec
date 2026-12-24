// The project's state in a few lines (`get_project_brief`, `canonspec brief`): what is waiting on someone. Counts plus one line per non-empty item; an empty `lines`
// means nothing is waiting. Callers authorize (viewer) first.
import 'server-only';
import { questionCodeLabel } from '@/lib/questions/core';
import { acCodeLabel, changeRequestCode, OPEN_CHANGE_REQUEST_STATUSES } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { specChangedAfter } from '@/lib/ac/ac-read-core';

export interface ProjectBrief {
  openQuestions: number;
  answeredNotApplied: number;
  ng: number;
  hold: number;
  untested: number;
  staleAc: number;
  suggestedAc: number;
  screensInReview: number;
  openChangeRequests: number;
  lines: string[];
}

const LIST_CAP = 10;
const list = (items: string[]) => (items.length > LIST_CAP ? `${items.slice(0, LIST_CAP).join(', ')}, +${items.length - LIST_CAP} more` : items.join(', '));

/** "EXP_001: AC-1, AC-3; EXP_002: AC-2" */
function byScreen(items: { screen: string; number: number; externalKey?: string | null }[]): string {
  const grouped = new Map<string, { number: number; externalKey?: string | null }[]>();
  for (const i of items) grouped.set(i.screen, [...(grouped.get(i.screen) ?? []), i]);
  const parts = [...grouped].map(([s, ns]) => `${s}: ${list(ns.sort((a, b) => a.number - b.number).map(acCodeLabel))}`);
  return parts.length > LIST_CAP ? `${parts.slice(0, LIST_CAP).join('; ')}; +${parts.length - LIST_CAP} more screens` : parts.join('; ');
}

export async function projectBriefCore(projectId: string): Promise<ProjectBrief> {
  const [questions, acs, specChanges, review, crs] = await Promise.all([
    prisma.question.findMany({ where: { projectId, status: { in: ['open', 'answered'] } }, select: { number: true, externalKey: true, status: true }, orderBy: { number: 'asc' } }),
    prisma.acceptanceCriterion.findMany({
      where: { screen: { projectId } },
      select: { number: true, externalKey: true, status: true, lastResult: true, updatedAt: true, targets: { select: { nodeId: true } }, screen: { select: { screenId: true } } },
      orderBy: [{ screen: { screenId: 'asc' } }, { number: 'asc' }],
    }),
    prisma.specRevision.groupBy({ by: ['nodeId'], where: { node: { screen: { projectId } } }, _max: { createdAt: true } }),
    prisma.screen.findMany({ where: { projectId, status: 'review' }, select: { screenId: true }, orderBy: { screenId: 'asc' } }),
    prisma.changeRequest.findMany({
      where: { projectId, status: { in: [...OPEN_CHANGE_REQUEST_STATUSES] } },
      select: { number: true, title: true, status: true },
      orderBy: { number: 'asc' },
    }),
  ]);
  const lastChange = new Map(specChanges.flatMap((r) => (r._max.createdAt ? [[r.nodeId, r._max.createdAt] as const] : [])));
  const ref = (a: (typeof acs)[number]) => ({ screen: a.screen.screenId, number: a.number, externalKey: a.externalKey });
  const open = questions.filter((q) => q.status === 'open');
  const answered = questions.filter((q) => q.status === 'answered');
  const ng = acs.filter((a) => a.lastResult === 'ng');
  const hold = acs.filter((a) => a.lastResult === 'hold');
  const untested = acs.filter((a) => a.lastResult === null);
  const stale = acs.filter((a) => specChangedAfter(a.updatedAt, a.targets.map((t) => t.nodeId), lastChange));
  const suggested = acs.filter((a) => a.status === 'suggested');

  const lines: string[] = [];
  if (open.length) lines.push(`Questions waiting for the client: ${open.length} (${list(open.map((q) => questionCodeLabel(q)))})`);
  if (answered.length) lines.push(`Answered by the client, not applied to the spec yet: ${list(answered.map((q) => questionCodeLabel(q)))}`);
  if (ng.length) lines.push(`Failing tests (NG): ${byScreen(ng.map(ref))}`);
  if (hold.length) lines.push(`Tests on hold: ${byScreen(hold.map(ref))}`);
  if (untested.length && acs.length) lines.push(`Criteria never tested: ${untested.length} of ${acs.length}`);
  if (stale.length) lines.push(`Criteria to re-check (their spec changed after them): ${byScreen(stale.map(ref))}`);
  if (suggested.length) lines.push(`Criteria not confirmed by a person yet: ${byScreen(suggested.map(ref))}`);
  if (review.length) lines.push(`Screens waiting for review: ${list(review.map((s) => s.screenId))}`);
  if (crs.length) lines.push(`Open change requests: ${list(crs.map((c) => `${changeRequestCode(c.number)} ${c.title} (${c.status})`))}`);

  return {
    openQuestions: open.length,
    answeredNotApplied: answered.length,
    ng: ng.length,
    hold: hold.length,
    untested: untested.length,
    staleAc: stale.length,
    suggestedAc: suggested.length,
    screensInReview: review.length,
    openChangeRequests: crs.length,
    lines,
  };
}
