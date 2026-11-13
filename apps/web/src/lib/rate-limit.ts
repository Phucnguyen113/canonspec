// Rate limits for the API-key surfaces (/api/mcp, /api/plugin/*). In-memory token buckets: prod is
// ONE systemd process (docs/deployment.md), so a Map is the whole shared state. A second instance
// would give each its own budget -- move this to Postgres/Redis before scaling out. A restart
// resets every bucket, which only ever errs toward letting someone through.
//
// Per-IP flood protection is nginx's job (limit_req); this layer knows who the caller is, so it
// limits per user (not per key: five keys must not buy five budgets).
//
// RATE_LIMIT_MODE: 'enforce' refuses, 'log' (the default) only warns "would refuse" so the limits
// can be checked against real traffic first, 'off' skips everything -- except checkLimits calls
// made with alwaysEnforce (html_render, html_analyze), which refuse in every mode. Each limit except
// those two can be overridden without a rebuild: RATE_LIMIT_<NAME>="limit/windowSec[/burst]", e.g.
// RATE_LIMIT_PLUGIN_UPLOAD="20/60".
import 'server-only';

type LimitSpec = { limit: number; windowSec: number; burst?: number };

// Sized at 3-5x the per-user peaks in UsageEvent (mcp 13/min, plugin 27/min) so real use never hits them.
const DEFAULT_LIMITS = {
  mcp: { limit: 60, windowSec: 60, burst: 30 },
  mcp_write: { limit: 30, windowSec: 60 },
  // An agent stuck in a loop is LLM-paced and slips under any per-minute cap; this is what stops it.
  mcp_write_hourly: { limit: 500, windowSec: 3600 },
  // Every call decodes and resizes a design PNG with sharp.
  mcp_image: { limit: 10, windowSec: 60 },
  plugin: { limit: 90, windowSec: 60, burst: 40 },
  plugin_upload: { limit: 20, windowSec: 60 },
  auth_fail: { limit: 20, windowSec: 300 },
  // Each one drives a whole Chromium render (HTML designs). A DoS guard, so callers check it with
  // alwaysEnforce (it refuses whatever RATE_LIMIT_MODE says), and no env override applies.
  html_render: { limit: 10, windowSec: 600 },
  // The static scan of an uploaded HTML file blocks the event loop for up to ~1 s on a hostile
  // 5MB file. Same posture as html_render: alwaysEnforce, no env override.
  html_analyze: { limit: 30, windowSec: 600 },
} satisfies Record<string, LimitSpec>;

export type LimitName = keyof typeof DEFAULT_LIMITS;

const AUTH_LOCKOUT_SEC = 15 * 60;
const MAX_TRACKED = 10_000;
const LOG_EVERY_MS = 60_000;

type Mode = 'off' | 'log' | 'enforce';

function mode(): Mode {
  const raw = process.env.RATE_LIMIT_MODE;
  return raw === 'off' || raw === 'enforce' ? raw : 'log';
}

// Not tunable from the environment: a DoS guard must not depend on configuration (HTML design
// spec §4 layer 0).
const FIXED_LIMITS: ReadonlySet<LimitName> = new Set(['html_render', 'html_analyze']);

function spec(name: LimitName): LimitSpec {
  if (FIXED_LIMITS.has(name)) return DEFAULT_LIMITS[name];
  const envName = `RATE_LIMIT_${name.toUpperCase()}`;
  const raw = process.env[envName];
  if (!raw) return DEFAULT_LIMITS[name];
  const parts = raw.split('/').map(Number);
  const valid = (parts.length === 2 || parts.length === 3) && parts.every((n) => Number.isFinite(n) && n > 0);
  if (!valid) {
    console.warn(`[rate-limit] ignoring ${envName}="${raw}": expected limit/windowSec[/burst]`);
    return DEFAULT_LIMITS[name];
  }
  return { limit: parts[0], windowSec: parts[1], burst: parts[2] };
}

export class RateLimitedError extends Error {
  constructor(readonly retryAfterSec: number) {
    super(`Too many requests. Try again in ${retryAfterSec} seconds.`);
    this.name = 'RateLimitedError';
  }
}

type Bucket = { tokens: number; at: number };

const buckets = new Map<string, Bucket>();
const slots = new Map<string, number>();
const lockouts = new Map<string, number>();
const lastWarned = new Map<string, number>();

/** Tests only: every bucket, slot and lockout back to empty. */
export function resetRateLimits(): void {
  buckets.clear();
  slots.clear();
  lockouts.clear();
  lastWarned.clear();
}

// Bounds memory when many distinct subjects show up (the auth_fail buckets are keyed by IP). Map
// iterates in insertion order, so this drops the longest-tracked entries first.
function trim<V>(map: Map<string, V>): void {
  if (map.size <= MAX_TRACKED) return;
  for (const key of map.keys()) {
    map.delete(key);
    if (map.size <= MAX_TRACKED * 0.9) return;
  }
}

function refill(key: string, s: LimitSpec, now: number): Bucket {
  const capacity = s.burst ?? s.limit;
  const ratePerMs = s.limit / (s.windowSec * 1000);
  const bucket = buckets.get(key) ?? { tokens: capacity, at: now };
  bucket.tokens = Math.min(capacity, bucket.tokens + (now - bucket.at) * ratePerMs);
  bucket.at = now;
  return bucket;
}

function warnThrottled(key: string, message: string): void {
  const now = Date.now();
  if (now - (lastWarned.get(key) ?? 0) < LOG_EVERY_MS) return;
  lastWarned.set(key, now);
  trim(lastWarned);
  console.warn(message);
}

export type LimitDecision = { allowed: true } | { allowed: false; retryAfterSec: number };

/** Charges one call to every named limit of `subject`, all or nothing. `alwaysEnforce` refuses
 * past the limit even when RATE_LIMIT_MODE is 'off' or 'log' (for limits that guard the server
 * itself rather than being tuned against traffic). */
export function checkLimits(subject: string, names: LimitName[], opts?: { alwaysEnforce?: boolean }): LimitDecision {
  const m = opts?.alwaysEnforce ? 'enforce' : mode();
  if (m === 'off') return { allowed: true };
  const now = Date.now();
  const charged = names.map((name) => {
    const s = spec(name);
    const key = `${name}:${subject}`;
    return { name, key, s, bucket: refill(key, s, now) };
  });
  const short = charged.filter((c) => c.bucket.tokens < 1);
  if (short.length === 0) {
    for (const c of charged) {
      c.bucket.tokens -= 1;
      buckets.set(c.key, c.bucket);
    }
    trim(buckets);
    return { allowed: true };
  }
  const retryAfterSec = Math.max(
    ...short.map((c) => Math.ceil(((1 - c.bucket.tokens) * c.s.windowSec) / c.s.limit)),
  );
  if (m === 'log') {
    const which = short.map((c) => c.name).join(',');
    warnThrottled(`${which}:${subject}`, `[rate-limit] would refuse ${which} for ${subject} (retry in ${retryAfterSec}s)`);
    return { allowed: true };
  }
  return { allowed: false, retryAfterSec };
}

/** Caps calls of `subject` running at once. Returns a release function, or null when full. */
export function acquireSlot(subject: string, name: LimitName, max: number): (() => void) | null {
  const m = mode();
  if (m === 'off') return () => {};
  const key = `${name}:${subject}`;
  const inUse = slots.get(key) ?? 0;
  if (inUse >= max) {
    if (m === 'enforce') return null;
    warnThrottled(`slot:${key}`, `[rate-limit] would refuse a concurrent ${name} for ${subject} (${inUse} running)`);
  }
  slots.set(key, inUse + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (slots.get(key) ?? 1) - 1;
    if (left <= 0) slots.delete(key);
    else slots.set(key, left);
  };
}

/** The caller's address as nginx forwards it. The app only listens on 127.0.0.1 behind nginx, which
 * overwrites X-Real-IP, so the header cannot be spoofed in prod. Without it (local dev, tests)
 * every caller shares one 'direct' budget. */
export function clientIp(request: Request): string {
  return request.headers.get('x-real-ip')?.trim() || 'direct';
}

/** Throws RateLimitedError while `ip` is locked out for too many failed API-key attempts. Checked
 * before the key lookup, so a locked-out address costs no database query. */
export function assertNotLockedOut(ip: string): void {
  const m = mode();
  if (m === 'off') return;
  const until = lockouts.get(ip);
  if (until === undefined) return;
  const now = Date.now();
  if (now >= until) {
    lockouts.delete(ip);
    return;
  }
  if (m === 'enforce') throw new RateLimitedError(Math.ceil((until - now) / 1000));
  warnThrottled(`lockout:${ip}`, `[rate-limit] would refuse ${ip}: locked out after repeated bad API keys`);
}

/** Records a failed API-key attempt from `ip`; past the auth_fail limit the address is locked out. */
export function noteAuthFailure(ip: string): void {
  if (mode() === 'off') return;
  const now = Date.now();
  const key = `auth_fail:${ip}`;
  const bucket = refill(key, spec('auth_fail'), now);
  // Floored at 0: failures that keep arriving during a lockout (log mode) must not dig a debt
  // that re-locks the address the moment the lockout ends.
  bucket.tokens = Math.max(0, bucket.tokens - 1);
  buckets.set(key, bucket);
  trim(buckets);
  if (bucket.tokens < 1 && !lockouts.has(ip)) {
    lockouts.set(ip, now + AUTH_LOCKOUT_SEC * 1000);
    trim(lockouts);
  }
}
