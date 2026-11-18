// Plain mapping helpers for review-gate events and node comments (Phase 5), same rationale
// as node-dto.ts/candidate-dto.ts: kept out of the 'use server' actions files so they can
// stay synchronous mappers, and shared between those actions and the curate/view pages'
// initial server-rendered data.

export interface ReviewEventDTO {
  id: string;
  action: string;
  note: string | null;
  via: 'ui' | 'agent';
  createdAt: string;
  actorId: string;
  actorName: string | null;
  actorGithubLogin: string | null;
}

export function toReviewEventDTO(event: {
  id: string;
  action: string;
  note: string | null;
  via?: string;
  createdAt: Date;
  actorId: string;
  actor: { name: string | null; githubLogin: string | null };
}): ReviewEventDTO {
  return {
    id: event.id,
    action: event.action,
    note: event.note,
    via: event.via === 'agent' ? 'agent' : 'ui',
    createdAt: event.createdAt.toISOString(),
    actorId: event.actorId,
    actorName: event.actor.name,
    actorGithubLogin: event.actor.githubLogin,
  };
}

export interface NodeCommentDTO {
  id: string;
  nodeId: string;
  body: string;
  createdAt: string;
  resolvedAt: string | null;
  authorId: string;
  authorName: string | null;
  authorGithubLogin: string | null;
}

export function toNodeCommentDTO(comment: {
  id: string;
  nodeId: string;
  body: string;
  createdAt: Date;
  resolvedAt: Date | null;
  authorId: string;
  author: { name: string | null; githubLogin: string | null };
}): NodeCommentDTO {
  return {
    id: comment.id,
    nodeId: comment.nodeId,
    body: comment.body,
    createdAt: comment.createdAt.toISOString(),
    resolvedAt: comment.resolvedAt?.toISOString() ?? null,
    authorId: comment.authorId,
    authorName: comment.author.name,
    authorGithubLogin: comment.author.githubLogin,
  };
}
