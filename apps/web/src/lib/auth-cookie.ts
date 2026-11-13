// next-auth cookie naming, shared by lib/auth.ts and the realtime WebSocket process (which reads
// the session cookie on upgrade). No '@/' imports, no 'server-only', no 'next/*': the realtime
// process runs under tsx outside Next.
//
// Mirrors next-auth 4's own defaults (node_modules/next-auth/core/lib/cookie.js): secure cookies
// when NEXTAUTH_URL is https, and then every cookie name carries the `__Secure-` prefix.

// Not named use…: eslint's rules-of-hooks would treat it as a React hook at module scope.
export function secureCookiesFor(nextAuthUrl: string | undefined): boolean {
  return (nextAuthUrl ?? '').startsWith('https://');
}

export function cookiePrefixFor(nextAuthUrl: string | undefined): string {
  return secureCookiesFor(nextAuthUrl) ? '__Secure-' : '';
}

/** The session cookie's name. `basePath` changes the cookie's `path` (lib/auth.ts), never its
 * name, so both configurations resolve to the same value as next-auth's default. */
export function sessionCookieName(nextAuthUrl: string, basePath: string | undefined): string {
  void basePath;
  return `${cookiePrefixFor(nextAuthUrl)}next-auth.session-token`;
}
