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

// Same-origin relative path only: one leading '/', never '//' or '/\' (both read as a host).
function safeCallback(raw: string | null): string {
  if (raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\')) return raw;
  return '/';
}

export async function GET(request: Request) {
  if (!localModeEnabled()) return new NextResponse(null, { status: 404 });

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
