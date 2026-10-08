import type { LocMap } from '@screen-spec/shared';

export interface FlowStepDTO {
  id: string;
  order: number;
  screenId: string | null;
  designId: string | null;
  title: LocMap | null;
  targetLabel: string | null;
  /** The step's actors (product users), in the overview's actor order. */
  actorIds: string[];
  note: LocMap;
}
export interface FlowDTO {
  id: string;
  projectId: string;
  code: string;
  name: LocMap;
  purpose: LocMap;
  status: string;
  order: number;
  steps: FlowStepDTO[];
}
export interface ActorDTO {
  id: string;
  name: LocMap;
  description: LocMap;
  order: number;
}
export interface OverviewDTO {
  id: string;
  projectId: string;
  body: LocMap;
  status: string;
  actors: ActorDTO[];
}

/** A step's actor links, in the overview's actor order (the join table itself is unordered). */
export const STEP_ACTORS_SELECT = { select: { actorId: true }, orderBy: [{ actor: { order: 'asc' as const } }, { actorId: 'asc' as const }] };
export const FLOW_INCLUDE = { steps: { orderBy: [{ order: 'asc' as const }, { id: 'asc' as const }], include: { actors: STEP_ACTORS_SELECT } } };
export const OVERVIEW_INCLUDE = { actors: { orderBy: [{ order: 'asc' as const }, { id: 'asc' as const }] } };

const asLoc = (v: unknown): LocMap => (v && typeof v === 'object' ? (v as LocMap) : {});

export function toFlowDTO(row: {
  id: string; projectId: string; code: string; name: unknown; purpose: unknown; status: string; order: number;
  steps: { id: string; order: number; screenId: string | null; designId: string | null; title: unknown; targetLabel: string | null; actors: { actorId: string }[]; note: unknown }[];
}): FlowDTO {
  return {
    id: row.id, projectId: row.projectId, code: row.code, name: asLoc(row.name), purpose: asLoc(row.purpose), status: row.status, order: row.order,
    steps: row.steps.map((s) => ({
      id: s.id, order: s.order, screenId: s.screenId, designId: s.designId,
      title: s.title == null ? null : asLoc(s.title), targetLabel: s.targetLabel, actorIds: s.actors.map((a) => a.actorId), note: asLoc(s.note),
    })),
  };
}

export function toOverviewDTO(row: { id: string; projectId: string; body: unknown; status: string; actors: { id: string; name: unknown; description: unknown; order: number }[] }): OverviewDTO {
  return {
    id: row.id, projectId: row.projectId, body: asLoc(row.body), status: row.status,
    actors: row.actors.map((a) => ({ id: a.id, name: asLoc(a.name), description: asLoc(a.description), order: a.order })),
  };
}
