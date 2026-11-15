// Realtime upgrade auth: the local user's session (CLI local mode) is refused outside local mode,
// like the app's own session check (lib/auth-guard.ts).
import { describe, expect, it } from 'vitest';
import { loadSessionUser, type SessionDb } from '../../../realtime/auth';

const NOW = Date.parse('2026-11-15T00:00:00Z');

function dbWith(userId: string): SessionDb {
  return {
    session: {
      findUnique: async () => ({
        expires: new Date(NOW + 3_600_000),
        user: { id: userId, name: 'Local', githubLogin: null, image: null, role: 'admin', deactivatedAt: null },
      }),
    },
  };
}

const LOCAL = { SCREEN_SPEC_LOCAL: '1', NEXTAUTH_URL: 'http://127.0.0.1:3911' };
const TEAM = { NEXTAUTH_URL: 'https://spec.example.com' };

describe('loadSessionUser', () => {
  it('refuses the local user\'s session when local mode is off', async () => {
    expect(await loadSessionUser(dbWith('local-user'), 'token', NOW, TEAM)).toBeNull();
    expect(await loadSessionUser(dbWith('local-user'), 'token', NOW, { ...TEAM, SCREEN_SPEC_LOCAL: '1' })).toBeNull();
  });

  it('accepts the local user\'s session under local mode', async () => {
    expect(await loadSessionUser(dbWith('local-user'), 'token', NOW, LOCAL)).toMatchObject({ id: 'local-user' });
  });

  it('control: another user is accepted either way', async () => {
    expect(await loadSessionUser(dbWith('u1'), 'token', NOW, TEAM)).toMatchObject({ id: 'u1' });
  });
});
