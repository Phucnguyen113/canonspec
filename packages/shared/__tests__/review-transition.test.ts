import { describe, expect, it } from 'vitest';
import { PROJECT_ROLES } from '../project-access';
import { resolveReviewTransition } from '../review-transition';

const ALL = [...PROJECT_ROLES]; // what an admin holds on every project

describe('resolveReviewTransition (project roles)', () => {
  it('submit: editor, draft -> review', () => {
    expect(resolveReviewTransition('submit', ['viewer', 'editor'])).toEqual({ from: 'draft', to: 'review', roles: ['editor'], noteRequired: false });
    expect(resolveReviewTransition('submit', ['viewer', 'reviewer'])).toBeNull();
    expect(resolveReviewTransition('submit', ['viewer', 'maintainer'])).toBeNull();
  });

  it('approve: reviewer, review -> approved', () => {
    const rule = resolveReviewTransition('approve', ['viewer', 'reviewer']);
    expect(rule?.from).toBe('review');
    expect(rule?.to).toBe('approved');
    expect(resolveReviewTransition('approve', ['viewer', 'editor'])).toBeNull();
  });

  it('reject: reviewer, review -> draft, note required', () => {
    expect(resolveReviewTransition('reject', ['reviewer'])?.noteRequired).toBe(true);
    expect(resolveReviewTransition('reject', ['editor'])).toBeNull();
  });

  it('reopen: maintainer, approved -> draft', () => {
    expect(resolveReviewTransition('reopen', ['viewer', 'maintainer'])).toEqual({ from: 'approved', to: 'draft', roles: ['maintainer'], noteRequired: false });
    expect(resolveReviewTransition('reopen', ['editor', 'reviewer'])).toBeNull();
  });

  it('editor + reviewer on one project may both submit and approve (union, by design)', () => {
    expect(resolveReviewTransition('submit', ['editor', 'reviewer'])).toBeTruthy();
    expect(resolveReviewTransition('approve', ['editor', 'reviewer'])).toBeTruthy();
  });

  it('an admin (every project role) may do everything; a viewer nothing', () => {
    for (const action of ['submit', 'approve', 'reject', 'reopen'] as const) {
      expect(resolveReviewTransition(action, ALL)).toBeTruthy();
      expect(resolveReviewTransition(action, ['viewer'])).toBeNull();
    }
  });

  it('an unknown action resolves to null', () => {
    expect(resolveReviewTransition('publish' as never, ALL)).toBeNull();
  });
});
