// Plain mapping helper for SpecRevision rows (Phase 6, 2026-08-13-audit-collaboration), same
// rationale as review-dto.ts/node-dto.ts: kept out of the 'use server' actions file so it stays
// a synchronous mapper, shared between the actions file and any future server-rendered initial
// data.
import type { SpecRevisionSnapshot } from '@screen-spec/shared';

export interface SpecRevisionDTO {
  id: string;
  nodeId: string;
  createdAt: string;
  actorId: string;
  actorName: string | null;
  actorGithubLogin: string | null;
  data: SpecRevisionSnapshot;
}

export function toSpecRevisionDTO(revision: {
  id: string;
  nodeId: string;
  createdAt: Date;
  actorId: string;
  data: unknown;
  actor: { name: string | null; githubLogin: string | null };
}): SpecRevisionDTO {
  return {
    id: revision.id,
    nodeId: revision.nodeId,
    createdAt: revision.createdAt.toISOString(),
    actorId: revision.actorId,
    actorName: revision.actor.name,
    actorGithubLogin: revision.actor.githubLogin,
    data: revision.data as unknown as SpecRevisionSnapshot,
  };
}
