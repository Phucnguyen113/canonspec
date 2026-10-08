// Matches a GitHub username against a comma-separated list. Now serves only ADMIN_GITHUB_LOGINS
// (the first-admin bootstrap); who may sign in is decided from the database, in
// apps/web/src/lib/org-sign-in.ts. It began as the sign-in allowlist and the history below still
// applies to any list matched this way. Lives here
// rather than beside the NextAuth config because it is pure string logic that must not
// regress: the Phase 2 foundation review caught a fail-open version of this exact check
// (`if (!allowlist) return true`), which would have admitted every account on the host the
// moment the env var went missing. Keeping it next to the repo's other TDD'd pure modules is
// what makes that regression testable at all -- apps/web has no unit-test runner.
//
// Deliberately not an email-domain check: next-auth's GitHub provider reads the primary
// address from /user/emails and discards GitHub's `verified` flag, so an address proves
// nothing. A username is the one identity GitHub actually guarantees.

/**
 * @param login GitHub username from the OAuth profile (`profile.login`).
 * @param rawAllowlist Raw env value, e.g. "alice, bob". Empty/undefined denies everyone.
 */
export function isGithubLoginAllowed(login: string | null | undefined, rawAllowlist: string | null | undefined): boolean {
  const allowed = (rawAllowlist ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  // Fail closed. A missing or misconfigured allowlist must deny everyone, never admit
  // everyone -- the whole point of the Phase 2 fix.
  if (allowed.length === 0) return false;
  if (!login) return false;

  // GitHub usernames are case-insensitive and ASCII-only, so lowering both sides is safe
  // (no locale-dependent casing pitfalls). Exact membership only -- never substring or
  // prefix matching, which would let "phuc" in on an allowlist of "phucnguyen".
  return allowed.includes(login.toLowerCase());
}
