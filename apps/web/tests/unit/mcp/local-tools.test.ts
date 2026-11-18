import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/usage/record', () => ({ recordUsage: vi.fn() }));

import { mapCoreError, registerWriteTools } from '@/lib/mcp/write-tools';
import { SCREEN_LOCKED_MCP_MESSAGE, SCREEN_LOCKED_MESSAGE } from '@/lib/screen-editable';
import { NARRATIVE_LOCKED_MCP_MESSAGE, NARRATIVE_LOCKED_MESSAGE } from '@/lib/spec-write/narrative-lock';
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

describe('screen-locked refusal an agent sees', () => {
  it('asks the person before a reopen instead of saying "reopen it"', () => {
    const result = mapCoreError(SCREEN_LOCKED_MESSAGE);
    const text = (result.content[0] as { text: string }).text;
    expect(result.isError).toBe(true);
    expect(text).toBe(SCREEN_LOCKED_MCP_MESSAGE);
    expect(text).toMatch(/ask the person first/);
    expect(text).not.toMatch(/reopen it to make changes/);
  });
});

describe('approved flow / overview refusal', () => {
  it('the app says "reopen it"; an agent hears that a person must reopen it in the app', () => {
    expect(NARRATIVE_LOCKED_MESSAGE).toBe('This is approved -- reopen it to make changes.');
    const result = mapCoreError(NARRATIVE_LOCKED_MESSAGE);
    const text = (result.content[0] as { text: string }).text;
    expect(result.isError).toBe(true);
    expect(text).toBe(NARRATIVE_LOCKED_MCP_MESSAGE);
    expect(text).toBe('This is approved -- a person must reopen it in the app to make changes.');
  });
});
