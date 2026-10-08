import { describe, expect, it } from 'vitest';
import { ROLES, hasRole, isRole } from '../rbac';

describe('global roles (admin | member)', () => {
  it('has exactly member and admin', () => {
    expect(ROLES).toEqual(['member', 'admin']);
  });

  it('admin passes any allowed list; member passes only when listed', () => {
    expect(hasRole('admin', [])).toBe(true);
    expect(hasRole('member', ['member'])).toBe(true);
    expect(hasRole('member', ['admin'])).toBe(false);
  });

  it('the retired editor/reviewer values are no longer roles', () => {
    expect(isRole('member')).toBe(true);
    expect(isRole('editor')).toBe(false);
    expect(isRole('reviewer')).toBe(false);
  });
});
