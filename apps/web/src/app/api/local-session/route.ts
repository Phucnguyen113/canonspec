// Signs the browser in as the local admin (see lib/local-mode.ts). 404 unless local mode is on.
// `screen-spec ui` opens /api/local-session?token=<uiToken>; the browser then keeps an ordinary
// session cookie. Without the token the browser lands on the sign-in page, which says to run
// `screen-spec ui`.
import { NextResponse } from 'next/server';
import { sessionCookieName } from '@/lib/auth-cookie';
import {
  LOCAL_SESSION_MAX_AGE,
  createLocalSession,
  ensureLocalUser,
  localModeEnabled,
  localUiTokenMatches,
} from '@/lib/local-mode';

export const dynamic = 'force-dynamic';

// Same-origin relative path only. Decided by resolving against a dummy origin, as the browser
// would (it strips tabs/newlines and treats '\\' as '/'), never by string prefix.
function safeCallback(raw: string | null): string {
  if (!raw) return '/';
  try {
    const base = 'http://x.invalid';
    const u = new URL(raw, base);
    if (u.origin !== base || !raw.startsWith('/')) return '/';
    const target = u.pathname + u.search + u.hash;
    // Normalising can leave a protocol-relative path ('/.//evil.example' -> '//evil.example').
    return target.startsWith('//') || target.startsWith('/\\') ? '/' : target;
  } catch {
    return '/';
  }
}

// The request must carry the Host NEXTAUTH_URL names; anything else (DNS rebinding, a foreign
// Host) gets 404 even though local mode is on. The Host header, not request.url: Next builds
// request.url from its own bind address, and the front proxy preserves the client's Host.
function hostMatches(request: Request): boolean {
  try {
    return request.headers.get('host') === new URL(process.env.NEXTAUTH_URL ?? '').host;
  } catch {
    return false;
  }
}

// Something another site embeds or fetches (an <img src>, an iframe, a fetch) never signs anyone
// in, token or not. A top-level navigation from another site may: `screen-spec ui --open` opens a
// local file that redirects to the token link, and browsers mark that navigation cross-site (a
// file: page is another site); the token alone decides it. A missing header (curl, an old
// browser) is judged by the token alone too.
function embeddedByAnotherSite(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site !== 'cross-site' && site !== 'same-site') return false;
  const topLevel =
    request.headers.get('sec-fetch-mode') === 'navigate' && request.headers.get('sec-fetch-dest') === 'document';
  return !topLevel;
}

export async function GET(request: Request) {
  if (!localModeEnabled() || !hostMatches(request)) return new NextResponse(null, { status: 404 });

  // Refused requests land on the sign-in page, which says to run `screen-spec ui`.
  const basePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const toSignIn = () => new NextResponse(null, { status: 303, headers: { Location: `${basePath ?? ''}/signin` } });
  const params = new URL(request.url).searchParams;
  if (embeddedByAnotherSite(request) || !localUiTokenMatches(params.get('token'))) return toSignIn();

  await ensureLocalUser();
  const { sessionToken, expires } = await createLocalSession();

  const nextAuthUrl = process.env.NEXTAUTH_URL ?? '';
  const target = safeCallback(params.get('callbackUrl'));
  // A relative Location keeps the redirect on whatever origin the browser used.
  const res = new NextResponse(null, { status: 303, headers: { Location: target } });
  res.cookies.set(sessionCookieName(nextAuthUrl, basePath), sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: nextAuthUrl.startsWith('https://'),
    path: basePath || '/',
    maxAge: LOCAL_SESSION_MAX_AGE,
    expires,
  });
  return res;
}
