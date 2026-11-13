import type { AuthOptions } from 'next-auth';
import GithubProvider, { type GithubProfile } from 'next-auth/providers/github';
import { PrismaAdapter } from '@next-auth/prisma-adapter';
import { isGithubLoginAllowed } from '@screen-spec/shared';
import { prisma } from '@/lib/prisma';
import { withBasePath } from '@/lib/base-path';
import { mayUserSignIn, warnIfRetiredAllowlistSet, withPreAddedClaim } from '@/lib/org-sign-in';
import { cookiePrefixFor, secureCookiesFor, sessionCookieName } from '@/lib/auth-cookie';

// The one deliberate mention of the retired variable in src: warn (once) if a deployment still
// sets it, because that usually means the phase-3 import has not been run.
warnIfRetiredAllowlistSet(process.env.ALLOWED_GITHUB_LOGINS);

// When deployed under a subpath (NEXT_PUBLIC_BASE_PATH set), NextAuth's default cookies all
// carry `path: "/"` (see node_modules/next-auth/core/lib/cookie.js) -- on a domain shared
// with a different, unrelated app at root, that sends this app's cookies to the other app on
// every request too. sessionToken/callbackUrl/state/pkceCodeVerifier/nonce are scoped to the
// basePath below to close that (state is live today via GithubProvider's default
// `checks: ["state"]`; pkceCodeVerifier/nonce are inert for this provider but scoped anyway
// so adding an OIDC provider later doesn't silently reopen the leak). csrfToken is
// deliberately left at NextAuth's own default: under HTTPS its name gets the `__Host-`
// prefix, which the cookie spec requires `Path=/` for -- scoping it would make the browser
// silently refuse to set it, breaking sign-in. It's a short-lived anti-CSRF nonce, not a
// session credential, so leaving it unscoped doesn't reopen the leak this override exists to
// close.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH;
// Naming lives in auth-cookie.ts so the realtime process reads the very same session cookie.
const useSecureCookies = secureCookiesFor(process.env.NEXTAUTH_URL);
const cookiePrefix = cookiePrefixFor(process.env.NEXTAUTH_URL);
const shortLivedCookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: useSecureCookies,
  path: basePath,
  maxAge: 60 * 15,
};

export const authOptions: AuthOptions = {
  adapter: withPreAddedClaim(PrismaAdapter(prisma), prisma),
  // Replaces next-auth's own sign-in screen with `[locale]/signin/page.tsx`.
  //
  // `withBasePath` is REQUIRED here, and this is the one place in the app where wrapping is
  // right: next-auth v4 uses this value verbatim as a `Location` header
  // (node_modules/next-auth/core/index.js, `case "signin"`) -- it never prepends an origin and
  // knows nothing about Next's basePath, which only auto-prefixes <Link>, router.push,
  // next/navigation's redirect(), and asset paths. Unwrapped, a subpath deploy would send
  // users to `<domain>/signin` -- the root of a domain this app SHARES with an unrelated app,
  // so they'd land in someone else's product rather than on a 404.
  //
  // No locale in the path: proxy.ts's next-intl middleware negotiates it (Next strips the
  // basePath before middleware sees the path and re-adds it after), so this resolves to
  // `<basePath>/<locale>/signin` with the query string intact.
  //
  // Contrast with auth-guard.ts's `redirect('/signin')`, which must NOT be wrapped -- see the
  // comment there. Two mechanisms, opposite treatment.
  pages: { signIn: withBasePath('/signin') },
  cookies: basePath
    ? {
        sessionToken: {
          name: sessionCookieName(process.env.NEXTAUTH_URL ?? '', basePath),
          options: { httpOnly: true, sameSite: 'lax', secure: useSecureCookies, path: basePath },
        },
        callbackUrl: {
          name: `${cookiePrefix}next-auth.callback-url`,
          options: { httpOnly: true, sameSite: 'lax', secure: useSecureCookies, path: basePath },
        },
        state: {
          name: `${cookiePrefix}next-auth.state`,
          options: shortLivedCookieOptions,
        },
        pkceCodeVerifier: {
          name: `${cookiePrefix}next-auth.pkce.code_verifier`,
          options: shortLivedCookieOptions,
        },
        nonce: {
          name: `${cookiePrefix}next-auth.nonce`,
          options: { httpOnly: true, sameSite: 'lax', secure: useSecureCookies, path: basePath },
        },
      }
    : undefined,
  providers: [
    GithubProvider({
      clientId: process.env.GITHUB_CLIENT_ID ?? '',
      clientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
      // Overridden solely to persist `login` onto the User row: it's the app's identity key
      // (sign-in membership lookup, and Phase 4's ADMIN_GITHUB_LOGINS bootstrap, which runs in
      // events.createUser where only the User row is available -- never the raw profile).
      // Every other field maps exactly as the stock provider does.
      profile(profile: GithubProfile) {
        return {
          id: profile.id.toString(),
          name: profile.name ?? profile.login,
          email: profile.email,
          image: profile.avatar_url,
          githubLogin: profile.login,
          // Hard-coded literal, never read from `profile` -- an OAuth response must never be
          // able to choose its own role. Mirrors the schema default; Phase 4 promotes admins
          // afterwards via events.createUser.
          role: 'member',
        };
      },
    }),
  ],
  callbacks: {
    async signIn({ profile, account }) {
      // Membership is a database fact now (phase 3): an active User row for this GitHub
      // account or login, or the ADMIN_GITHUB_LOGINS bootstrap for a login with no row at all.
      // Runs before the adapter creates anything, so a refused account leaves no row behind.
      return mayUserSignIn(prisma, {
        login: (profile as GithubProfile | undefined)?.login,
        providerAccountId: account?.provider === 'github' ? account.providerAccountId : null,
        adminLogins: process.env.ADMIN_GITHUB_LOGINS,
      });
    },
    async session({ session, user }) {
      session.user.id = user.id;
      session.user.role = user.role;
      session.user.githubLogin = user.githubLogin ?? null;
      session.user.deactivated = user.deactivatedAt != null;
      return session;
    },
  },
  events: {
    // `profile()` only runs when the adapter creates a user, so without this the stored
    // username would freeze at whatever it was on first sign-in. That matters because
    // githubLogin is the identity key: a user who renames on GitHub would keep passing the
    // (live-profile) sign-in gate while Phase 4's ADMIN_GITHUB_LOGINS bootstrap and the admin
    // page still matched them by a name that no longer exists -- and the @unique column would
    // eventually collide if someone else claimed the freed name.
    async signIn({ user, profile }) {
      const login = (profile as GithubProfile | undefined)?.login;
      if (!login || login === user.githubLogin) return;
      // Not resolved here: the new login already belongs to another row in some case (e.g. an
      // admin pre-added "Bob" before this user renamed to "bob"). Writing it would either hit the
      // case-sensitive @unique (exact case) or leave two rows that findUserByLogin cannot tell
      // apart (other case), so the stored login stays stale and an admin sorts it out on
      // /admin/users. Sign-in is unaffected: this user's linked Account still matches first.
      const clash = await prisma.user.count({ where: { id: { not: user.id }, githubLogin: { equals: login, mode: 'insensitive' } } });
      if (clash > 0) return;
      await prisma.user.update({ where: { id: user.id }, data: { githubLogin: login } });
    },
    // Admin bootstrap (Phase 4). Deliberately here, not in the `signIn` callback above: with
    // PrismaAdapter, `signIn` runs BEFORE the adapter creates the User row, so on a fresh DB
    // the very first admin's first sign-in would have no row yet to promote. `createUser`
    // fires exactly once per user, right after the adapter commits that row.
    //
    // Reuses isGithubLoginAllowed -- the same comma-list/case-insensitive/fail-closed matching
    // mayUserSignIn applies to ADMIN_GITHUB_LOGINS for its bootstrap branch.
    //
    // This also fires for a row an admin PRE-ADDED (addOrgUser, or the phase-3 import):
    // withPreAddedClaim returns that claimed row from adapter.createUser and next-auth treats it
    // as newly created. So a pre-added login that is also in ADMIN_GITHUB_LOGINS becomes admin
    // on its first sign-in (kept on purpose, ruling R9; documented in docs/deployment.md).
    // `roleSetBy: null` in the WHERE (a conditional write, not read-then-act) is what limits
    // that to rows whose role no admin has decided yet.
    async createUser({ user }) {
      if (!isGithubLoginAllowed(user.githubLogin, process.env.ADMIN_GITHUB_LOGINS)) return;
      await prisma.user.updateMany({ where: { id: user.id, roleSetBy: null }, data: { role: 'admin' } });
    },
  },
};
