// Signs the browser in as the local admin (see lib/local-mode.ts). 404 unless local mode is on.
import { NextResponse } from 'next/server';
import { sessionCookieName } from '@/lib/auth-cookie';
import {
  LOCAL_SESSION_MAX_AGE,
  createLocalSession,
  ensureLocalUser,
  localModeEnabled,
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

export async function GET(request: Request) {
  if (!localModeEnabled() || !hostMatches(request)) return new NextResponse(null, { status: 404 });

  await ensureLocalUser();
  const { sessionToken, expires } = await createLocalSession();

  const basePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const nextAuthUrl = process.env.NEXTAUTH_URL ?? '';
  const target = safeCallback(new URL(request.url).searchParams.get('callbackUrl'));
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
