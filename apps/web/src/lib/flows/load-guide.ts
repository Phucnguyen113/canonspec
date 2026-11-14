import 'server-only';
import { prisma } from '@/lib/prisma';
import { flowActorIds, screensWithoutFlow, type LocMap } from '@screen-spec/shared';
import { OVERVIEW_INCLUDE, STEP_ACTORS_SELECT, toOverviewDTO, type OverviewDTO } from '@/lib/flow-dto';

export interface GuideFlow {
  id: string;
  code: string;
  name: LocMap;
  purpose: LocMap;
  status: string;
  stepCount: number;
  actorIds: string[];
}

export interface GuideData {
  project: { id: string; name: string; languages: string[]; primaryLanguage: string; allowAgentAnchorConfirm: boolean };
  overview: OverviewDTO | null;
  flows: GuideFlow[];
  screensWithoutFlow: { id: string; screenId: string; name: string }[];
}

const asLoc = (v: unknown): LocMap => (v && typeof v === 'object' ? (v as LocMap) : {});

/** The start page for someone new to the project: what it is, who uses it, the journeys through
 * it, and which screens no journey explains yet. Null when the project does not exist. */
export async function loadGuide(projectId: string): Promise<GuideData | null> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, languages: true, primaryLanguage: true, allowAgentAnchorConfirm: true },
  });
  if (!project) return null;
  const [overview, flows, screens] = await Promise.all([
    prisma.projectOverview.findUnique({ where: { projectId }, include: OVERVIEW_INCLUDE }),
    prisma.flow.findMany({
      where: { projectId },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
      include: { steps: { orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { screenId: true, actors: STEP_ACTORS_SELECT } } },
    }),
    prisma.screen.findMany({ where: { projectId }, orderBy: { screenId: 'asc' }, select: { id: true, screenId: true, name: true } }),
  ]);
  const allSteps = flows.flatMap((f) => f.steps);
  const without = new Set(screensWithoutFlow(screens.map((s) => s.id), allSteps));
  return {
    project,
    overview: overview ? toOverviewDTO(overview) : null,
    flows: flows.map((f) => ({
      id: f.id,
      code: f.code,
      name: asLoc(f.name),
      purpose: asLoc(f.purpose),
      status: f.status,
      stepCount: f.steps.length,
      actorIds: flowActorIds(f.steps.map((s) => ({ actorIds: s.actors.map((a) => a.actorId) }))),
    })),
    screensWithoutFlow: screens.filter((s) => without.has(s.id)),
  };
}
