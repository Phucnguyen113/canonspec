import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  assertNotLockedOut,
  checkLimits,
  acquireSlot,
  clientIp,
  noteAuthFailure,
  RateLimitedError,
  resetRateLimits,
} = await import('@/lib/rate-limit');

function advance(seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
  vi.stubEnv('RATE_LIMIT_MODE', 'enforce');
  resetRateLimits();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('checkLimits', () => {
  it('lets a burst through, then refuses with the seconds until the next token', () => {
    // plugin_upload: 20 per 60 s, burst 20 -> one token every 3 s.
    for (let i = 0; i < 20; i++) expect(checkLimits('u1', ['plugin_upload'])).toEqual({ allowed: true });
    expect(checkLimits('u1', ['plugin_upload'])).toEqual({ allowed: false, retryAfterSec: 3 });

    advance(3);
    expect(checkLimits('u1', ['plugin_upload'])).toEqual({ allowed: true });
  });

  it('keeps one subject from spending another subject\'s budget', () => {
    for (let i = 0; i < 20; i++) checkLimits('u1', ['plugin_upload']);
    expect(checkLimits('u2', ['plugin_upload'])).toEqual({ allowed: true });
  });

  it('charges every named limit or none of them', () => {
    // mcp_image (10/min) runs out first; the refused call must not also drain `mcp`.
    for (let i = 0; i < 10; i++) checkLimits('u1', ['mcp', 'mcp_image']);
    expect(checkLimits('u1', ['mcp', 'mcp_image']).allowed).toBe(false);
    // `mcp` has burst 30: 10 spent, so 20 more read calls fit.
    for (let i = 0; i < 20; i++) expect(checkLimits('u1', ['mcp']).allowed).toBe(true);
    expect(checkLimits('u1', ['mcp']).allowed).toBe(false);
  });

  it('reads an env override as limit/windowSec[/burst]', () => {
    vi.stubEnv('RATE_LIMIT_PLUGIN_UPLOAD', '2/60');
    checkLimits('u1', ['plugin_upload']);
    checkLimits('u1', ['plugin_upload']);
    expect(checkLimits('u1', ['plugin_upload'])).toEqual({ allowed: false, retryAfterSec: 30 });
  });

  it('falls back to the default on a malformed override, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('RATE_LIMIT_PLUGIN_UPLOAD', 'lots');
    for (let i = 0; i < 20; i++) expect(checkLimits('u1', ['plugin_upload']).allowed).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('RATE_LIMIT_PLUGIN_UPLOAD'));
  });

  it('in log mode never refuses, but warns once the limit would have refused', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'log');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 25; i++) expect(checkLimits('u1', ['plugin_upload'])).toEqual({ allowed: true });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[rate-limit] would refuse plugin_upload for u1'));
  });

  it('defaults to log mode when RATE_LIMIT_MODE is unset or unknown', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const mode of ['', 'yes']) {
      vi.stubEnv('RATE_LIMIT_MODE', mode);
      resetRateLimits();
      for (let i = 0; i < 25; i++) expect(checkLimits('u1', ['plugin_upload']).allowed).toBe(true);
    }
  });

  it('does nothing at all when off', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'off');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 25; i++) checkLimits('u1', ['plugin_upload']);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('html_analyze (always enforced, fixed)', () => {
  it('allows 30 analyses per 600 s per user, refuses the 31st even with limiting off, and ignores an env override', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'off');
    vi.stubEnv('RATE_LIMIT_HTML_ANALYZE', '100000/1');
    for (let i = 0; i < 30; i++) expect(checkLimits('u1', ['html_analyze'], { alwaysEnforce: true }).allowed).toBe(true);
    expect(checkLimits('u1', ['html_analyze'], { alwaysEnforce: true })).toEqual({ allowed: false, retryAfterSec: 20 });
    expect(checkLimits('u2', ['html_analyze'], { alwaysEnforce: true }).allowed).toBe(true);
  });
});

describe('checkLimits with alwaysEnforce (html_render)', () => {
  it('allows 10 renders per 600 s and refuses the 11th', () => {
    for (let i = 0; i < 10; i++) expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true })).toEqual({ allowed: true });
    expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true })).toEqual({ allowed: false, retryAfterSec: 60 });
    expect(checkLimits('u2', ['html_render'], { alwaysEnforce: true })).toEqual({ allowed: true });
  });

  it('refuses even in log mode, without the "would refuse" warning', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'log');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 10; i++) expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true }).allowed).toBe(true);
    expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true }).allowed).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses even when rate limiting is off', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'off');
    for (let i = 0; i < 10; i++) expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true }).allowed).toBe(true);
    expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true }).allowed).toBe(false);
  });

  it('refills over the 600 s window', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'off');
    for (let i = 0; i < 10; i++) checkLimits('u1', ['html_render'], { alwaysEnforce: true });
    advance(60);
    expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true }).allowed).toBe(true);
    expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true }).allowed).toBe(false);
  });

  it('ignores an env override: the DoS limit does not depend on configuration', () => {
    vi.stubEnv('RATE_LIMIT_HTML_RENDER', '100000/1');
    for (let i = 0; i < 10; i++) expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true }).allowed).toBe(true);
    expect(checkLimits('u1', ['html_render'], { alwaysEnforce: true })).toEqual({ allowed: false, retryAfterSec: 60 });
  });

  it('leaves the mode in charge without the option', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'off');
    for (let i = 0; i < 20; i++) expect(checkLimits('u1', ['html_render']).allowed).toBe(true);
  });
});

describe('acquireSlot', () => {
  it('admits up to the cap at once and frees a slot on release', () => {
    const a = acquireSlot('u1', 'plugin_upload', 2);
    const b = acquireSlot('u1', 'plugin_upload', 2);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(acquireSlot('u1', 'plugin_upload', 2)).toBeNull();
    expect(acquireSlot('u2', 'plugin_upload', 2)).not.toBeNull();

    a!();
    a!(); // releasing twice must not free a slot someone else holds
    expect(acquireSlot('u1', 'plugin_upload', 2)).not.toBeNull();
    expect(acquireSlot('u1', 'plugin_upload', 2)).toBeNull();
  });

  it('admits everyone in log mode', () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'log');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 5; i++) expect(acquireSlot('u1', 'plugin_upload', 2)).not.toBeNull();
  });
});

describe('auth lockout', () => {
  it('locks an address out for 15 minutes after 20 failures, then lets it try again', () => {
    for (let i = 0; i < 20; i++) {
      assertNotLockedOut('1.2.3.4');
      noteAuthFailure('1.2.3.4');
    }
    expect(() => assertNotLockedOut('1.2.3.4')).toThrow(RateLimitedError);
    try {
      assertNotLockedOut('1.2.3.4');
    } catch (error) {
      expect((error as InstanceType<typeof RateLimitedError>).retryAfterSec).toBe(900);
    }
    expect(() => assertNotLockedOut('5.6.7.8')).not.toThrow();

    advance(900);
    expect(() => assertNotLockedOut('1.2.3.4')).not.toThrow();
  });

  it('forgives failures spread out over time', () => {
    for (let i = 0; i < 40; i++) {
      noteAuthFailure('1.2.3.4');
      advance(20); // one failure per 20 s is under 20 per 5 min
    }
    expect(() => assertNotLockedOut('1.2.3.4')).not.toThrow();
  });
});

describe('clientIp', () => {
  it('reads the address nginx forwards, and pools requests that bypass nginx', () => {
    expect(clientIp(new Request('http://x/', { headers: { 'x-real-ip': '1.2.3.4' } }))).toBe('1.2.3.4');
    expect(clientIp(new Request('http://x/'))).toBe('direct');
  });
});
