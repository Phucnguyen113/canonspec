// Pure `Authorization: Bearer <token>` parsing, split out of auth-guard.ts's
// `requireApiKey` (apps/web) so the malformed-header edge cases are covered by shared's
// vitest suite instead of waiting on Phase 3's DB-backed integration tests. No
// `node:crypto` here -- hashing the extracted token is `apps/web/src/lib/api-key.ts`'s job.

/**
 * @param header Raw `Authorization` header value, or null when absent.
 * @returns The bearer token, or null when the header is missing, the scheme isn't
 * exactly "Bearer" (case-sensitive per RFC 6750), or the token is empty.
 */
export function parseBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;

  // Exactly one space between scheme and token -- reject "Bearer  x" (double space) and
  // "Bearer\tx" the same way as a missing scheme, rather than trying to be lenient about
  // whitespace variants that no real client sends.
  const match = /^Bearer ([^\s]+)$/.exec(header);
  if (!match) return null;

  return match[1];
}
