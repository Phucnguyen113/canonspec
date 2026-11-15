// Upgrade authentication for the realtime process: Origin, then the next-auth DB session cookie.
// Relative imports only. Never log the cookie header or the session token.
import type { IncomingMessage } from 'node:http';
import { localUserAllowed } from '../src/lib/local-mode-core';

export type RealtimeUser = { id: string; name: string; image: string | null; role: string };

/** `sessionToken` is kept (in memory only) for the periodic re-check; never log it. */
export type AuthResult = { ok: true; user: RealtimeUser; sessionToken: string } | { ok: false; status: 401 | 403 };

/** Structural, like project-access-core.ts: the app's extended client and a plain PrismaClient fit. */
export interface SessionDb {
  session: {
    findUnique(args: {
      where: { sessionToken: string };
      select: {
        expires: true;
        user: { select: { id: true; name: true; githubLogin: true; image: true; role: true; deactivatedAt: true } };
      };
    }): PromiseLike<{
      expires: Date;
      user: { id: string; name: string | null; githubLogin: string | null; image: string | null; role: string; deactivatedAt: Date | null };
    } | null>;
  };
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export async function authenticateUpgrade(
  db: SessionDb,
  req: IncomingMessage,
  opts: { expectedOrigin: string; cookieName: string; now: number },
): Promise<AuthResult> {
  // A browser always sends Origin on a WebSocket handshake; a missing one is not a browser page
  // of this app, so it is refused like a foreign one.
  if (req.headers.origin !== opts.expectedOrigin) return { ok: false, status: 403 };
  const sessionToken = readCookie(req.headers.cookie, opts.cookieName);
  if (!sessionToken) return { ok: false, status: 401 };
  const user = await loadSessionUser(db, sessionToken, opts.now);
  return user ? { ok: true, user, sessionToken } : { ok: false, status: 401 };
}

/** The session's user when the session exists, has not expired and its user is not deactivated,
 * nor the local user (CLI local mode) outside local mode. */
export async function loadSessionUser(
  db: SessionDb,
  sessionToken: string,
  now: number,
  env: Record<string, string | undefined> = process.env,
): Promise<RealtimeUser | null> {
  const session = await db.session.findUnique({
    where: { sessionToken },
    select: { expires: true, user: { select: { id: true, name: true, githubLogin: true, image: true, role: true, deactivatedAt: true } } },
  });
  if (!session || session.expires.getTime() <= now || session.user.deactivatedAt) return null;
  if (!localUserAllowed(session.user.id, env)) return null;
  const { id, name, githubLogin, image, role } = session.user;
  return { id, name: name ?? githubLogin ?? '', image, role };
}
