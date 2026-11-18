import { describe, expect, it } from 'vitest';
import { effectiveAllowAgentReopen } from '@/lib/agent-reopen';

describe('effectiveAllowAgentReopen', () => {
  it('follows the project switch outside local mode', () => {
    expect(effectiveAllowAgentReopen({ allowAgentReopen: false }, {})).toBe(false);
    expect(effectiveAllowAgentReopen({ allowAgentReopen: true }, {})).toBe(true);
  });

  it('is always on in local mode', () => {
    expect(effectiveAllowAgentReopen({ allowAgentReopen: false }, { CANONSPEC_LOCAL: '1', NEXTAUTH_URL: 'http://127.0.0.1:3000' })).toBe(true);
  });
});
