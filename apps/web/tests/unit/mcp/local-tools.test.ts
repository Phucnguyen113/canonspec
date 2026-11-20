import { SharedSpecLockedError } from '@/lib/spec-write/errors';
import { MemberOfChangeRequestError } from '@/lib/change-request/errors';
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
    expect(text).toMatch(/propose one change request instead \(`create_change_request`\)/);
  });
});

describe('approved flow / overview refusal', () => {
  it('the app says "reopen it"; an agent is pointed at a change request', () => {
    expect(NARRATIVE_LOCKED_MESSAGE).toBe('This is approved -- reopen it to make changes.');
    const result = mapCoreError(NARRATIVE_LOCKED_MESSAGE);
    const text = (result.content[0] as { text: string }).text;
    expect(result.isError).toBe(true);
    expect(text).toBe(NARRATIVE_LOCKED_MCP_MESSAGE);
    expect(text).toBe('This is approved. Ask the person first; to change it, put it in a change request (`create_change_request`), or a person reopens it in the app.');
  });
});

describe('shared spec / member refusals an agent sees', () => {
  it('names create_change_request for a locked shared spec', () => {
    const text = (mapCoreError(new SharedSpecLockedError(['Login'], { suggestChangeRequest: true }).message).content[0] as { text: string }).text;
    expect(text).toMatch(/ -- or put them in one change request \(`create_change_request`\)\.$/);
  });
  it('says where to look for a member refusal: the app text is UI-neutral, the agent is pointed at get_change_request', () => {
    const message = new MemberOfChangeRequestError('CR-3').message;
    expect(message).toBe('This is part of CR-3 -- change its status from the change request.');
    const textOf = (error: string) => (mapCoreError(error).content[0] as { text: string }).text;
    expect(textOf(message)).toBe('This is part of CR-3 -- change its status from the change request (see `get_change_request`).');
    expect(textOf(`create[2]: ${message}`)).toBe('create[2]: This is part of CR-3 -- change its status from the change request (see `get_change_request`).');
  });
});
