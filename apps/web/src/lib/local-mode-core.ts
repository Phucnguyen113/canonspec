// The parts of local mode (lib/local-mode.ts) with no server-only or Prisma import, so the
// realtime process (relative imports only) can use them too.

/** The id of the admin the packaged CLI signs a local browser in as (local mode only). */
export const LOCAL_USER_ID = 'local-user';

/** Local mode: SCREEN_SPEC_LOCAL=1 on a loopback NEXTAUTH_URL. Never true on a team server. */
export function localModeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.SCREEN_SPEC_LOCAL !== '1') return false;
  try {
    const { hostname } = new URL(env.NEXTAUTH_URL ?? '');
    return hostname === '127.0.0.1' || hostname === 'localhost';
  } catch {
    return false;
  }
}

/** Whether a credential (session or API key) of `userId` may be used here: the local user's only
 * in local mode. A local backup restored onto a team server carries that user's sessions and keys;
 * they must not sign anyone in there. */
export function localUserAllowed(userId: string, env: Record<string, string | undefined> = process.env): boolean {
  return userId !== LOCAL_USER_ID || localModeEnabled(env);
}
