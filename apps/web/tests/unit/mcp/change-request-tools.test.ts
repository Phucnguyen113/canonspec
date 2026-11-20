// Which change request tools a server registers (2026-11-20-change-request-mcp, Task 4):
// approving a CR is a reviewer's act in the app on a team server, so approve_change_request
// exists only on a local install. Mirrors local-tools.test.ts (approve_screen).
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

  it('registers approve_change_request on a local install, with the six lifecycle tools', () => {
    vi.stubEnv('CANONSPEC_LOCAL', '1');
    vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
    const names = registeredNames();
    expect(names).toContain('approve_change_request');
    for (const name of ALWAYS) expect(names).toContain(name);
  });

  it('leaves approve_change_request out without CANONSPEC_LOCAL; the six are still there', () => {
    vi.stubEnv('CANONSPEC_LOCAL', '');
    vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
    const names = registeredNames();
    expect(names).not.toContain('approve_change_request');
    for (const name of ALWAYS) expect(names).toContain(name);
  });
});
