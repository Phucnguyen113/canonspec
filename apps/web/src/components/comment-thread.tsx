'use client';

// Per-node comment thread (Phase 5, 2026-08-13-audit-collaboration). Any signed-in role can
// post; resolve is limited to the comment's author or a reviewer on this project -- enforced for real
// in lib/actions/comments.ts, mirrored here only to avoid offering a button that would just
// 403. Lives inside SpecFormModal's edit panel, so it only ever shows for a saved item
// (nodeId), never the create-form (which has no node yet to attach comments to).
import { useState } from 'react';
import { createComment, resolveComment } from '@/lib/actions/comments';
import type { NodeCommentDTO } from '@/lib/review-dto';
import { useLocale } from 'next-intl';
import { formatDateTime } from '@/lib/format-date';

export type CommentThreadLabels = Record<
  'title' | 'placeholder' | 'postButton' | 'posting' | 'resolveButton' | 'unresolveButton' | 'resolvedTag' | 'empty',
  string
> & { badgeTag: string };

function authorLabel(comment: Pick<NodeCommentDTO, 'authorName' | 'authorGithubLogin' | 'authorId'>): string {
  return comment.authorGithubLogin ?? comment.authorName ?? comment.authorId;
}

export function CommentThread({
  nodeId,
  currentUserId,
  canResolveAnyComment,
  comments,
  onCommentChanged,
  labels,
}: {
  nodeId: string;
  currentUserId: string;
  canResolveAnyComment: boolean;
  // Controlled by the parent (AuthoringBoard), not owned here -- the unresolved-count badge
  // on the item row needs the same data this thread edits, so there is one source of truth
  // instead of two copies that could drift (see AuthoringBoard's `comments` state).
  comments: NodeCommentDTO[];
  onCommentChanged: (comment: NodeCommentDTO) => void;
  labels: CommentThreadLabels;
}) {
  const appLocale = useLocale();
  const [body, setBody] = useState('');
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handlePost(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!body.trim()) return;
    setPosting(true);
    setError(null);
    const result = await createComment(nodeId, body);
    setPosting(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    onCommentChanged(result.data);
    setBody('');
  }

  async function handleToggleResolve(comment: NodeCommentDTO) {
    const result = await resolveComment(comment.id, comment.resolvedAt == null);
    if (!result.success) {
      setError(result.error);
      return;
    }
    onCommentChanged(result.data);
  }

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3">
      <p className="text-sm font-medium">{labels.title}</p>

      {comments.length === 0 ? (
        <p className="text-sm text-ink-muted">{labels.empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {comments.map((comment) => {
            const canResolve = comment.authorId === currentUserId || canResolveAnyComment;
            return (
              <li key={comment.id} className={`rounded-md border border-line p-2 text-sm ${comment.resolvedAt ? 'opacity-60' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{authorLabel(comment)}</span>
                  <span className="text-xs text-ink-faint">{formatDateTime(comment.createdAt, appLocale)}</span>
                </div>
                <p className="whitespace-pre-wrap">{comment.body}</p>
                <div className="mt-1 flex items-center gap-2">
                  {comment.resolvedAt && <span className="tag tag-positive">{labels.resolvedTag}</span>}
                  {canResolve && (
                    <button type="button" onClick={() => handleToggleResolve(comment)} className="link text-xs">
                      {comment.resolvedAt ? labels.unresolveButton : labels.resolveButton}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <form onSubmit={handlePost} className="flex flex-col gap-2">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={labels.placeholder}
          rows={2}
          className="input"
        />
        <button type="submit" disabled={posting || !body.trim()} className="btn btn-sm btn-outline self-start">
          {posting ? labels.posting : labels.postButton}
        </button>
        {error && <p className="text-sm text-danger-text">{error}</p>}
      </form>
    </div>
  );
}
