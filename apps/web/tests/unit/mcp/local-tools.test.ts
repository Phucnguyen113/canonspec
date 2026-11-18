import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/usage/record', () => ({ recordUsage: vi.fn() }));

import { registerWriteTools } from '@/lib/mcp/write-tools';
import type { SessionUser } from '@/lib/auth-guard';

function registeredNames(): string[] {
  const registerTool = vi.fn();
  registerWriteTools({ registerTool } as never, { id: 'u', role: 'admin' } as unknown as SessionUser);
  return registerTool.mock.calls.map((c) => c[0] as string);
}

describe('approve_screen registration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is registered on a local install', () => {
    vi.stubEnv('CANONSPEC_LOCAL', '1');
    vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
    expect(registeredNames()).toContain('approve_screen');
  });

  it('is not registered without CANONSPEC_LOCAL', () => {
    vi.stubEnv('CANONSPEC_LOCAL', '');
    vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
    const names = registeredNames();
    expect(names).not.toContain('approve_screen');
    expect(names).toContain('reopen_screen');
  });
});
