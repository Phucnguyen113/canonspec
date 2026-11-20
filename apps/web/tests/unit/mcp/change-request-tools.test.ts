// Which change request tools a server registers: the review tools (approve, reject) and
// update_change_request exist on every server, local or team.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/usage/record', () => ({ recordUsage: vi.fn() }));

import { registerChangeRequestTools } from '@/lib/mcp/change-request-tools';
import type { SessionUser } from '@/lib/auth-guard';

const ALWAYS = [
  'create_change_request',
  'add_change_request_members',
  'remove_change_request_member',
  'approve_change_request_scope',
  'submit_change_request',
  'cancel_change_request',
];

function registeredNames(): string[] {
  const registerTool = vi.fn();
  registerChangeRequestTools({ registerTool } as never, { id: 'u', role: 'admin' } as unknown as SessionUser);
  return registerTool.mock.calls.map((c) => c[0] as string);
}

describe('change request tool registration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('registers approve_change_request, reject_change_request and update_change_request with and without CANONSPEC_LOCAL', () => {
    for (const local of ['1', '']) {
      vi.stubEnv('CANONSPEC_LOCAL', local);
      vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
      const names = registeredNames();
      for (const name of ['approve_change_request', 'reject_change_request', 'update_change_request', ...ALWAYS]) expect(names, `${name} local=${local}`).toContain(name);
    }
  });
});
