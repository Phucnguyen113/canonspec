import { describe, expect, it } from 'vitest';
import { GRANTABLE_ROLES, PROJECT_ROLES, TEAM_GRANTABLE_ROLES, hasProjectRole, normalizeGrantRoles, normalizeTeamGrantRoles, resolveProjectRoles } from '../project-access';

const set = (roles: ReadonlySet<string> | null) => (roles ? [...roles].sort() : null);

describe('resolveProjectRoles', () => {
  it('no grant and not admin means no access at all', () => {
    expect(resolveProjectRoles({ globalRole: 'editor', directGrant: null })).toBeNull();
    expect(resolveProjectRoles({ globalRole: 'reviewer', directGrant: null, teamGrants: [] })).toBeNull();
  });

  it('an empty grant is viewer only', () => {
    expect(set(resolveProjectRoles({ globalRole: 'editor', directGrant: [] }))).toEqual(['viewer']);
  });

  it('a grant adds its roles on top of viewer', () => {
    expect(set(resolveProjectRoles({ globalRole: 'editor', directGrant: ['reviewer'] }))).toEqual(['reviewer', 'viewer']);
  });

  it('the global role grants nothing on a project by itself (only admin does)', () => {
    // A global editor with a reviewer grant is NOT an editor on that project.
    expect(set(resolveProjectRoles({ globalRole: 'editor', directGrant: ['reviewer'] }))).not.toContain('editor');
  });

  it('direct and team grants are unioned, never ranked', () => {
    const roles = resolveProjectRoles({ globalRole: 'reviewer', directGrant: ['editor'], teamGrants: [['reviewer'], []] });
    expect(set(roles)).toEqual(['editor', 'reviewer', 'viewer']);
  });

  it('a team grant alone is enough for access', () => {
    expect(set(resolveProjectRoles({ globalRole: 'editor', directGrant: null, teamGrants: [[]] }))).toEqual(['viewer']);
  });

  it('admin holds every project role, grant or not', () => {
    expect(set(resolveProjectRoles({ globalRole: 'admin', directGrant: null }))).toEqual([...PROJECT_ROLES].sort());
  });

  it('ignores unknown role strings in a stored grant instead of trusting them', () => {
    expect(set(resolveProjectRoles({ globalRole: 'editor', directGrant: ['owner', 'editor'] }))).toEqual(['editor', 'viewer']);
  });
});

describe('hasProjectRole', () => {
  const viewer = new Set(['viewer'] as const);
  const editor = new Set(['viewer', 'editor'] as const);

  it('an empty need is satisfied by any access', () => {
    expect(hasProjectRole(viewer, [])).toBe(true);
  });

  it('needs any one of the listed roles', () => {
    expect(hasProjectRole(editor, ['editor'])).toBe(true);
    expect(hasProjectRole(editor, ['reviewer', 'editor'])).toBe(true);
    expect(hasProjectRole(viewer, ['editor'])).toBe(false);
  });
});

describe('normalizeGrantRoles', () => {
  it('dedupes, drops the implied viewer and orders like GRANTABLE_ROLES', () => {
    expect(normalizeGrantRoles(['maintainer', 'viewer', 'editor', 'editor'])).toEqual(['editor', 'maintainer']);
  });

  it('accepts an empty list (viewer only)', () => {
    expect(normalizeGrantRoles([])).toEqual([]);
  });

  it('rejects the whole list when any entry is unknown', () => {
    expect(normalizeGrantRoles(['editor', 'admin'])).toBeNull();
  });

  it('GRANTABLE_ROLES never contains viewer', () => {
    expect(GRANTABLE_ROLES).not.toContain('viewer');
  });
});

describe('team grants', () => {
  it('ignores maintainer in a team grant (access control is never handed to a team)', () => {
    const roles = resolveProjectRoles({ globalRole: 'member', directGrant: null, teamGrants: [['maintainer', 'editor']] });
    expect(set(roles)).toEqual(['editor', 'viewer']);
  });

  it('still honours maintainer in a direct grant alongside team grants', () => {
    const roles = resolveProjectRoles({ globalRole: 'member', directGrant: ['maintainer'], teamGrants: [['reviewer']] });
    expect(set(roles)).toEqual(['maintainer', 'reviewer', 'viewer']);
  });

  it('normalizeTeamGrantRoles accepts editor/reviewer, drops viewer, rejects maintainer', () => {
    expect(normalizeTeamGrantRoles(['reviewer', 'viewer', 'editor', 'editor'])).toEqual(['editor', 'reviewer']);
    expect(normalizeTeamGrantRoles([])).toEqual([]);
    expect(normalizeTeamGrantRoles(['maintainer'])).toBeNull();
    expect(TEAM_GRANTABLE_ROLES).toEqual(['editor', 'reviewer']);
  });
});
