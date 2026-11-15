// The single door every authenticated entry point goes through (Phase 3). Two exits:
// `requireSession()` throws for Server Actions / Route Handlers, `requirePageSession()`
// redirects for page Server Components.
//
// Gating lives HERE and in each page's own body -- deliberately not in `[locale]/layout.tsx`.
// Next 16's bundled auth guide (node_modules/next/dist/docs/01-app/02-guides/authentication.md)
// warns a layout does not re-render on client-side navigation, so a session revoked mid-visit
// would keep streaming data through the RSC payload; that layout also runs
// `generateStaticParams` for next-intl, and reading cookies there would break static
// rendering. Nor can proxy.ts stand in: it does not run for Server Actions.
import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { hasRole, parseBearerToken, type Role } from '@screen-spec/shared';
import { authOptions } from '@/lib/auth';
import { hashApiKey } from '@/lib/api-key';
import { localUserAllowed } from '@/lib/local-mode-core';
import { prisma } from '@/lib/prisma';
import { assertNotLockedOut, clientIp, noteAuthFailure } from '@/lib/rate-limit';

export const DEV_FALLBACK_USER_ID = 'dev-fallback-user';

export interface SessionUser {
  id: string;
  role: string;
  githubLogin: string | null;
}

export class UnauthorizedError extends Error {
  constructor() {
    super('Unauthorized -- sign in to perform this action.');
    this.name = 'UnauthorizedError';
  }
}

// Distinct from UnauthorizedError (401, "you aren't signed in") -- this is 403, "you're
// signed in but your role doesn't cover this". Kept separate so callers/tests can tell the
// two failure modes apart instead of matching on a message string.
export class ForbiddenError extends Error {
  constructor() {
    super('Forbidden -- your role does not allow this action.');
    this.name = 'ForbiddenError';
  }
}

// Two conditions, not one. NODE_ENV alone is fail-open in the scenario that actually bites:
// running `next dev` against a production database would silently hand out an authenticated
// admin. The extra explicit flag never exists in a production environment.
function devFallbackAllowed(): boolean {
  return process.env.NODE_ENV === 'development' && process.env.ALLOW_DEV_AUTH_FALLBACK === '1';
}

let warnedAboutFallback = false;

async function devFallbackUser(): Promise<SessionUser> {
  if (!warnedAboutFallback) {
    warnedAboutFallback = true;
    console.warn(
      '[auth-guard] ALLOW_DEV_AUTH_FALLBACK=1 in development -- requests are running as the ' +
        'unauthenticated dev fallback user. Never set this outside local development.',
    );
  }
  // Role 'admin' on BOTH branches so a developer isn't locked out of admin-only surfaces
  // (inert until Phase 4 gives roles meaning). Setting it on update too is what makes this
  // self-healing: the row predates this code on existing dev databases, where it was created
  // with the schema default 'editor' -- a create-only default would silently never apply
  // there, which is exactly the database this was written for.
  const user = await prisma.user.upsert({
    where: { id: DEV_FALLBACK_USER_ID },
    update: { role: 'admin' },
    create: { id: DEV_FALLBACK_USER_ID, name: 'Dev (no login yet)', role: 'admin' },
  });
  return { id: user.id, role: user.role, githubLogin: user.githubLogin };
}

// Thân hàm giữ nguyên từng dòng, chỉ đổi tên (bản gốc ở auth-guard.ts:74).
async function resolveSessionUserUncached(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  if (session?.user?.id) {
    // Deactivation deletes the user's sessions, but a request already in flight, or a session
    // created in the same instant, must not outlive it. Signed out -- and never the dev
    // fallback either.
    if (session.user.deactivated) return null;
    // The local user's session (CLI local mode) signs nobody in outside local mode, e.g. on a
    // team server that restored a local backup.
    if (!localUserAllowed(session.user.id)) return null;
    return {
      id: session.user.id,
      role: session.user.role,
      githubLogin: session.user.githubLogin ?? null,
    };
  }
  if (devFallbackAllowed()) return devFallbackUser();
  return null;
}

// Dedupe trong phạm vi MỘT request (2026-09-08-usage-analytics): withUsage resolve session một
// lần cho analytics, thân action resolve lần nữa cho phân quyền. Không có cache() thì mỗi
// action tốn hai lần đọc session thay vì một.
const resolveSessionUser = cache(resolveSessionUserUncached);

/** For Server Actions: throws when there is no usable session. */
export async function requireSession(): Promise<SessionUser> {
  const user = await resolveSessionUser();
  if (!user) throw new UnauthorizedError();
  return user;
}

/**
 * For Server Actions that are role-gated (Phase 4): throws UnauthorizedError when there is no
 * session at all, ForbiddenError when there is one but its role isn't in `allowed`. Reads
 * `session.user.role` straight off the session -- this app uses database sessions, so the
 * role is fresh on every request and never needs a second query (see plan.md's constraint
 * against ever switching to the `jwt` strategy). `admin` always passes, regardless of `allowed`
 * (see packages/shared/rbac.ts).
 */
export async function requireRole(allowed: Role[]): Promise<SessionUser> {
  const user = await requireSession();
  if (!hasRole(user.role, allowed)) throw new ForbiddenError();
  return user;
}

/**
 * For Route Handlers, which should answer 401 rather than let a throw surface as a 500.
 * Same resolution (and same dev-fallback rules) as the two require* functions.
 */
export async function getOptionalSession(): Promise<SessionUser | null> {
  return resolveSessionUser();
}

/**
 * For page Server Components: redirects to sign-in when there is no usable session.
 *
 * No `callbackUrl` is threaded through, so a signed-out user opening a deep link lands on
 * `/` after signing in rather than back on that link. Server Components have no API for
 * "which URL am I rendering", and the only ways to supply one -- forwarding the pathname as
 * a request header from proxy.ts, or passing it in from all nine call sites -- cost more
 * fragility next to the auth path than the papercut is worth.
 */
export async function requirePageSession(): Promise<SessionUser> {
  const user = await resolveSessionUser();
  // Empirically verified (2026-08-28, local basePath build): `next/navigation`'s redirect()
  // DOES auto-prefix with basePath in this Next.js version, unlike the bundled basePath.md
  // doc's list (Link/router/next-image) would suggest -- do NOT wrap this in withBasePath(),
  // that double-prefixes to /screen-spec/screen-spec/signin.
  //
  // Target is the app's own sign-in page, not next-auth's `/api/auth/signin`. It carries no
  // locale prefix: proxy.ts's next-intl middleware negotiates that. Note authOptions.pages
  // .signIn holds the same logical path but MUST be wrapped -- next-auth emits it as a raw
  // Location header, which Next does not touch. Same destination, opposite handling.
  if (!user) redirect('/signin');
  return user;
}

/**
 * For Route Handlers reached by machine clients (Phase 3's MCP route): validates the
 * `Authorization: Bearer <key>` header against `ApiKey.keyHash`. Checks, in order: header
 * parses -> hash found -> not revoked -> user not deactivated (re-checked per request, so
 * deactivating someone kills every key on the very next request even before revocation
 * lands). Every failure throws the same `UnauthorizedError` so callers can't distinguish
 * "key unknown" from "key revoked" from "user deactivated" -- a uniform 401 with no oracle
 * to probe.
 *
 * A key owned by the dev-fallback user is also refused unless devFallbackAllowed() holds right
 * now. That row is an admin, never deactivated, and lives in whatever database `next dev` ran
 * against -- without this, a key minted under the fallback would keep working under
 * `next start` on the same database. Keyed on the fixed id, never on `githubLogin == null`,
 * which is a normal value on real (pre-added) rows too.
 *
 * Likewise a key owned by the local user (CLI local mode) is refused unless local mode holds:
 * a local backup restored onto a team server would otherwise keep that admin's keys working.
 */
export async function requireApiKey(request: Request): Promise<SessionUser> {
  // An address that keeps sending bad keys is locked out before the lookup (lib/rate-limit.ts),
  // so a flood of guesses stops costing database queries. A locked-out caller gets
  // RateLimitedError (429), not the uniform 401.
  const ip = clientIp(request);
  assertNotLockedOut(ip);
  try {
    return await resolveApiKey(request);
  } catch (error) {
    if (error instanceof UnauthorizedError) noteAuthFailure(ip);
    throw error;
  }
}

async function resolveApiKey(request: Request): Promise<SessionUser> {
  const token = parseBearerToken(request.headers.get('authorization'));
  if (!token) throw new UnauthorizedError();

  const apiKey = await prisma.apiKey.findUnique({
    where: { keyHash: hashApiKey(token) },
    include: { user: true },
  });
  if (!apiKey || apiKey.revokedAt) throw new UnauthorizedError();

  const { user } = apiKey;
  const devFallbackKeyOutsideDev = user.id === DEV_FALLBACK_USER_ID && !devFallbackAllowed();
  if (user.deactivatedAt || devFallbackKeyOutsideDev || !localUserAllowed(user.id)) throw new UnauthorizedError();

  // Fire-and-forget bookkeeping. Never awaited and always caught -- an unhandled
  // rejection on a bare Prisma promise crashes the Node 22 process, and a `lastUsedAt`
  // write is not worth that risk. No throttling: this is a low-traffic internal surface.
  prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsedAt: new Date() } }).catch(() => {});

  return { id: user.id, role: user.role, githubLogin: user.githubLogin };
}
