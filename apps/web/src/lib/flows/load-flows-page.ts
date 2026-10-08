import 'server-only';
import { prisma } from '@/lib/prisma';
import {
  flowActorIds,
  flowTexts,
  narrativeCompleteness,
  narrativeTranslationCoverage,
  type LocMap,
  type NarrativeCompleteness,
  type SubmitVerdict,
  type TranslationCoverage,
} from '@screen-spec/shared';
import { FLOW_INCLUDE, OVERVIEW_INCLUDE, toFlowDTO, toOverviewDTO, type OverviewDTO } from '@/lib/flow-dto';
import { loadOverviewReadiness, toNarrativeEventDTO } from '@/lib/spec-write/narrative-review-core';
import type { ReviewEventDTO } from '@/lib/review-dto';

export interface FlowListRow {
  id: string;
  code: string;
  name: LocMap;
  status: string;
  stepCount: number;
  completeness: NarrativeCompleteness;
  coverage: TranslationCoverage;
  actorIds: string[];
}

export interface FlowsPageData {
  project: { id: string; languages: string[]; primaryLanguage: string };
  overview: OverviewDTO | null;
  overviewEvents: ReviewEventDTO[];
  overviewReadiness: { verdict: SubmitVerdict; missingTexts: number } | null;
  flows: FlowListRow[];
}

export async function loadFlowsPage(projectId: string): Promise<FlowsPageData | null> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, languages: true, primaryLanguage: true } });
  if (!project) return null;
  const [overviewRow, flowRows] = await Promise.all([
    prisma.projectOverview.findUnique({
      where: { projectId },
      include: { ...OVERVIEW_INCLUDE, events: { orderBy: { createdAt: 'desc' }, include: { actor: { select: { name: true, githubLogin: true } } } } },
    }),
    prisma.flow.findMany({ where: { projectId }, orderBy: [{ order: 'asc' }, { id: 'asc' }], include: FLOW_INCLUDE }),
  ]);
  const flows = flowRows.map((row) => {
    const flow = toFlowDTO(row);
    const texts = flowTexts(flow);
    return {
      id: flow.id,
      code: flow.code,
      name: flow.name,
      status: flow.status,
      stepCount: flow.steps.length,
      completeness: narrativeCompleteness(texts, project.primaryLanguage),
      coverage: narrativeTranslationCoverage(texts, project.languages, project.primaryLanguage),
      actorIds: flowActorIds(flow.steps),
    };
  });
  return {
    project,
    overview: overviewRow ? toOverviewDTO(overviewRow) : null,
    overviewEvents: overviewRow ? overviewRow.events.map(toNarrativeEventDTO) : [],
    overviewReadiness: overviewRow ? await loadOverviewReadiness(projectId) : null,
    flows,
  };
}
