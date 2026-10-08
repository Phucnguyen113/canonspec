import 'server-only';
import { prisma } from '@/lib/prisma';
import { withBasePath } from '@/lib/base-path';
import { flowStepKind, type FlowStepKind, type FlowSubmitReadiness } from '@screen-spec/shared';
import { OVERVIEW_INCLUDE, STEP_ACTORS_SELECT, toFlowDTO, toOverviewDTO, type ActorDTO, type FlowDTO, type FlowStepDTO } from '@/lib/flow-dto';
import { loadFlowReadiness, toNarrativeEventDTO } from '@/lib/spec-write/narrative-review-core';
import type { ReviewEventDTO } from '@/lib/review-dto';

export interface FlowStepView extends FlowStepDTO {
  kind: FlowStepKind;
  screen: { id: string; screenId: string; name: string; status: string } | null;
  /** The chosen design, else the screen's first design; withBasePath applied. */
  thumbnail: string | null;
  designName: string | null;
}

export interface FlowPageData {
  project: { id: string; languages: string[]; primaryLanguage: string };
  flow: Omit<FlowDTO, 'steps'> & { steps: FlowStepView[] };
  actors: ActorDTO[];
  events: ReviewEventDTO[];
  readiness: FlowSubmitReadiness | null;
}

/** Everything the flow editor needs; null when the flow does not belong to the project. */
export async function loadFlowPage(projectId: string, flowId: string): Promise<FlowPageData | null> {
  const row = await prisma.flow.findUnique({
    where: { id: flowId },
    include: {
      project: { select: { id: true, languages: true, primaryLanguage: true } },
      events: { orderBy: { createdAt: 'desc' }, include: { actor: { select: { name: true, githubLogin: true } } } },
      steps: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        include: {
          screen: {
            select: {
              id: true,
              screenId: true,
              name: true,
              status: true,
              designs: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }], take: 1, select: { backgroundImage: true } },
            },
          },
          design: { select: { label: true, backgroundImage: true } },
          actors: STEP_ACTORS_SELECT,
        },
      },
    },
  });
  if (!row || row.projectId !== projectId) return null;
  const [overview, readiness] = await Promise.all([
    prisma.projectOverview.findUnique({ where: { projectId }, include: OVERVIEW_INCLUDE }),
    loadFlowReadiness(flowId),
  ]);
  const dto = toFlowDTO(row);
  const steps: FlowStepView[] = dto.steps.map((s, i) => {
    const src = row.steps[i];
    const image = src.design?.backgroundImage ?? src.screen?.designs[0]?.backgroundImage ?? null;
    return {
      ...s,
      kind: flowStepKind(s),
      screen: src.screen ? { id: src.screen.id, screenId: src.screen.screenId, name: src.screen.name, status: src.screen.status } : null,
      thumbnail: image ? withBasePath(image) : null,
      designName: src.design?.label ?? null,
    };
  });
  return {
    project: row.project,
    flow: { ...dto, steps },
    actors: overview ? toOverviewDTO(overview).actors : [],
    events: row.events.map(toNarrativeEventDTO),
    readiness,
  };
}
