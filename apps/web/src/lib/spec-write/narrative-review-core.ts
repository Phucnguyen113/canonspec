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
import { classifySpecWriteError } from './errors';
import { transitionReviewSubject, type ReviewTransitionData } from './review-subject-core';

type Client = PrismaTx | PrismaClientExtended;
const EVENT_INCLUDE = { actor: { select: { name: true, githubLogin: true } } } as const;

export function toNarrativeEventDTO(e: { id: string; action: string; note: string | null; createdAt: Date; actorId: string; actor: { name: string | null; githubLogin: string | null } }): ReviewEventDTO {
  return { id: e.id, action: e.action, note: e.note, via: 'ui', createdAt: e.createdAt.toISOString(), actorId: e.actorId, actorName: e.actor.name, actorGithubLogin: e.actor.githubLogin };
}

export async function loadFlowReadiness(flowId: string, client: Client = prisma): Promise<FlowSubmitReadiness | null> {
  const flow = await client.flow.findUnique({
    where: { id: flowId },
    include: { project: { select: { primaryLanguage: true } }, steps: { orderBy: [{ order: 'asc' }, { id: 'asc' }], include: { screen: { select: { status: true } }, actors: { select: { actorId: true } } } } },
  });
  if (!flow) return null;
  const screenStatusById = new Map(flow.steps.filter((s) => s.screenId && s.screen).map((s) => [s.screenId as string, s.screen!.status]));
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
  return transitionReviewSubject(
    actor,
    {
      projectId: flow.projectId,
      staleMessage: 'This flow’s status has already changed. Reload and try again.',
      logContext: 'transitionFlowStatusCore',
      readStatus: async (tx) => (await tx.flow.findUnique({ where: { id: flowId }, select: { status: true } }))?.status ?? null,
      readinessVerdict: async (tx) => (await loadFlowReadiness(flowId, tx))?.verdict ?? null,
      setStatus: async (tx, from, to) => (await tx.flow.updateMany({ where: { id: flowId, status: from }, data: { status: to } })).count,
      recordEvent: async (tx, actorId, act, n) =>
        toNarrativeEventDTO(await tx.narrativeReviewEvent.create({ data: { flowId, actorId, action: act, note: n }, include: EVENT_INCLUDE })),
    },
    action,
    note,
    options,
  );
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
  const overviewId = overview.id;
  return transitionReviewSubject(
    actor,
    {
      projectId,
      staleMessage: 'The overview’s status has already changed. Reload and try again.',
      logContext: 'transitionOverviewStatusCore',
      readStatus: async (tx) => (await tx.projectOverview.findUnique({ where: { id: overviewId }, select: { status: true } }))?.status ?? null,
      readinessVerdict: async (tx) => (await loadOverviewReadiness(projectId, tx))?.verdict ?? null,
      setStatus: async (tx, from, to) => (await tx.projectOverview.updateMany({ where: { id: overviewId, status: from }, data: { status: to } })).count,
      recordEvent: async (tx, actorId, act, n) =>
        toNarrativeEventDTO(await tx.narrativeReviewEvent.create({ data: { overviewId, actorId, action: act, note: n }, include: EVENT_INCLUDE })),
    },
    action,
    note,
    options,
  );
}
