// Review subjects for flows and the project overview (2026-10-07-project-flows-overview): the
// shared state machine is transitionReviewSubject; this file only says where the status and the
// events live and how readiness is computed (packages/shared flow-narrative.ts).
import 'server-only';
import { prisma, type PrismaClientExtended, type PrismaTx } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import {
  assessFlowSubmitReadiness,
  assessOverviewSubmitReadiness,
  type FlowSubmitReadiness,
  type LocMap,
  type ReviewAction,
  type SubmitVerdict,
} from '@canonspec/shared';
import type { ReviewEventDTO } from '@/lib/review-dto';
import type { ActionResult } from './action-result';
import { BusinessError, classifySpecWriteError } from './errors';
import { transitionReviewSubject, type ReviewSubject, type ReviewTransitionData } from './review-subject-core';

type Client = PrismaTx | PrismaClientExtended;
const EVENT_INCLUDE = { actor: { select: { name: true, githubLogin: true } } } as const;

export function toNarrativeEventDTO(e: { id: string; action: string; note: string | null; createdAt: Date; actorId: string; actor: { name: string | null; githubLogin: string | null } }): ReviewEventDTO {
  return { id: e.id, action: e.action, note: e.note, via: 'ui', createdAt: e.createdAt.toISOString(), actorId: e.actorId, actorName: e.actor.name, actorGithubLogin: e.actor.githubLogin };
}

/** `approvedTogether`: screens that count as approved for this check -- a change request submits a
 * flow together with its sibling screen members, which are approved with it. Empty outside a CR. */
export async function loadFlowReadiness(flowId: string, client: Client = prisma, approvedTogether: ReadonlySet<string> = new Set()): Promise<FlowSubmitReadiness | null> {
  const flow = await client.flow.findUnique({
    where: { id: flowId },
    include: { project: { select: { primaryLanguage: true } }, steps: { orderBy: [{ order: 'asc' }, { id: 'asc' }], include: { screen: { select: { status: true } }, actors: { select: { actorId: true } } } } },
  });
  if (!flow) return null;
  const screenStatusById = new Map(
    flow.steps.filter((s) => s.screenId && s.screen).map((s) => [s.screenId as string, approvedTogether.has(s.screenId as string) ? 'approved' : s.screen!.status]),
  );
  return assessFlowSubmitReadiness({
    flow: {
      name: flow.name as LocMap,
      purpose: flow.purpose as LocMap,
      steps: flow.steps.map((s) => ({ id: s.id, screenId: s.screenId, title: (s.title as LocMap | null) ?? null, actorIds: s.actors.map((a) => a.actorId), note: s.note as LocMap })),
    },
    primaryLanguage: flow.project.primaryLanguage,
    screenStatusById,
  });
}

export async function loadOverviewReadiness(projectId: string, client: Client = prisma): Promise<{ verdict: SubmitVerdict; missingTexts: number } | null> {
  const overview = await client.projectOverview.findUnique({
    where: { projectId },
    include: { project: { select: { primaryLanguage: true } }, actors: { select: { name: true } } },
  });
  if (!overview) return null;
  return assessOverviewSubmitReadiness({
    overview: { body: overview.body as LocMap, actors: overview.actors.map((a) => ({ name: a.name as LocMap })) },
    primaryLanguage: overview.project.primaryLanguage,
  });
}

/** The flow as a ReviewSubject. Its row lock comes first: the change request hook may claim it.
 * `approvedTogether`: see loadFlowReadiness (set only by the change request core). */
export function flowReviewSubject(flowId: string, projectId: string, options: { approvedTogether?: ReadonlySet<string> } = {}): ReviewSubject {
  return {
    projectId,
    memberTarget: { kind: 'flow', targetId: flowId },
    staleMessage: 'This flow’s status has already changed. Reload and try again.',
    logContext: 'transitionFlowStatusCore',
    lock: async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Flow" WHERE id = ${flowId} FOR UPDATE`;
      if (!rows[0]) throw new BusinessError('Flow not found');
    },
    readStatus: async (tx) => (await tx.flow.findUnique({ where: { id: flowId }, select: { status: true } }))?.status ?? null,
    readinessVerdict: async (tx) => (await loadFlowReadiness(flowId, tx, options.approvedTogether))?.verdict ?? null,
    setStatus: async (tx, from, to) => (await tx.flow.updateMany({ where: { id: flowId, status: from }, data: { status: to } })).count,
    recordEvent: async (tx, actorId, act, n, changeRequestId) =>
      toNarrativeEventDTO(await tx.narrativeReviewEvent.create({ data: { flowId, actorId, action: act, note: n, changeRequestId }, include: EVENT_INCLUDE })),
  };
}

/** The project overview as a ReviewSubject (`overviewId` = ProjectOverview.id). */
export function overviewReviewSubject(overviewId: string, projectId: string): ReviewSubject {
  return {
    projectId,
    memberTarget: { kind: 'overview', targetId: overviewId },
    staleMessage: 'The overview’s status has already changed. Reload and try again.',
    logContext: 'transitionOverviewStatusCore',
    lock: async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ProjectOverview" WHERE id = ${overviewId} FOR UPDATE`;
      if (!rows[0]) throw new BusinessError('Overview not found');
    },
    readStatus: async (tx) => (await tx.projectOverview.findUnique({ where: { id: overviewId }, select: { status: true } }))?.status ?? null,
    readinessVerdict: async (tx) => (await loadOverviewReadiness(projectId, tx))?.verdict ?? null,
    setStatus: async (tx, from, to) => (await tx.projectOverview.updateMany({ where: { id: overviewId, status: from }, data: { status: to } })).count,
    recordEvent: async (tx, actorId, act, n, changeRequestId) =>
      toNarrativeEventDTO(await tx.narrativeReviewEvent.create({ data: { overviewId, actorId, action: act, note: n, changeRequestId }, include: EVENT_INCLUDE })),
  };
}

export async function transitionFlowStatusCore(
  actor: SessionUser,
  flowId: string,
  action: ReviewAction,
  note?: string,
  options: { acknowledgeIncomplete?: boolean } = {},
): Promise<ActionResult<ReviewTransitionData>> {
  let flow: { projectId: string } | null;
  try {
    flow = await prisma.flow.findUnique({ where: { id: flowId }, select: { projectId: true } });
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'transitionFlowStatusCore') };
  }
  if (!flow) return { success: false, error: 'Flow not found' };
  return transitionReviewSubject(actor, flowReviewSubject(flowId, flow.projectId), action, note, options);
}

export async function transitionOverviewStatusCore(
  actor: SessionUser,
  projectId: string,
  action: ReviewAction,
  note?: string,
  options: { acknowledgeIncomplete?: boolean } = {},
): Promise<ActionResult<ReviewTransitionData>> {
  let overview: { id: string } | null;
  try {
    overview = await prisma.projectOverview.findUnique({ where: { projectId }, select: { id: true } });
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'transitionOverviewStatusCore') };
  }
  if (!overview) return { success: false, error: 'Overview not found' };
  return transitionReviewSubject(actor, overviewReviewSubject(overview.id, projectId), action, note, options);
}
