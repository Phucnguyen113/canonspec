// Local mode: the packaged CLI runs this app on loopback with SCREEN_SPEC_LOCAL=1 and the user
// lands signed in as a local admin, no OAuth. The sessions are ordinary next-auth database
// sessions, so getServerSession and the realtime process (which reads the Session table) are
// unaffected. Inert unless BOTH the flag and a loopback NEXTAUTH_URL hold.
import 'server-only';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { prisma } from '@/lib/prisma';

export const LOCAL_USER_ID = 'local-user';

const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const LOCAL_SESSION_MAX_AGE = SESSION_MAX_AGE_SECONDS;

export function localModeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.SCREEN_SPEC_LOCAL !== '1') return false;
  try {
    const { hostname } = new URL(env.NEXTAUTH_URL ?? '');
    return hostname === '127.0.0.1' || hostname === 'localhost';
  } catch {
    return false;
  }
}

// Hashed first so the comparison takes the same time whatever the lengths.
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/**
 * Whether `token` is this install's UI token. The launcher passes it as SCREEN_SPEC_UI_TOKEN and
 * `screen-spec ui` puts it in the address it prints, so only the OS user who owns the install
 * (who can read server.json) can open a signed-in UI; any other user of the machine reaches
 * loopback too. No token configured signs nobody in.
 */
export function localUiTokenMatches(
  token: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const expected = env.SCREEN_SPEC_UI_TOKEN;
  if (!expected || !token) return false;
  return timingSafeEqual(digest(token), digest(expected));
}

export async function ensureLocalUser(): Promise<void> {
  await prisma.user.upsert({
    where: { id: LOCAL_USER_ID },
    update: { role: 'admin' },
    create: { id: LOCAL_USER_ID, name: 'Local', role: 'admin' },
  });
}

export async function createLocalSession(): Promise<{ sessionToken: string; expires: Date }> {
  const sessionToken = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  await prisma.session.create({ data: { sessionToken, userId: LOCAL_USER_ID, expires } });
  return { sessionToken, expires };
}
