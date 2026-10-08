import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import { isLinkPreviewBot, matchScreenLink } from '@screen-spec/shared/link-preview';
import { routing } from './i18n/routing';

const intl = createMiddleware(routing);

export default function proxy(request: NextRequest) {
  // A Slack/Facebook/... unfurler asking for a screen URL would otherwise follow the sign-in
  // redirect and unfurl as "Screen Spec". Rewrite it -- not redirect, so the card keeps the
  // shared URL -- to the names-only preview page (docs/adr/0003-link-preview-lo-ten-screen-va-item.md).
  // Any session cookie (plain or __Secure-) means a real browser: leave it to the normal flow.
  const hasSession = request.cookies.getAll().some((cookie) => cookie.name.endsWith('next-auth.session-token'));
  if (!hasSession && isLinkPreviewBot(request.headers.get('user-agent'))) {
    const target = matchScreenLink(request.nextUrl.pathname, routing.locales);
    if (target) {
      const url = request.nextUrl.clone();
      url.pathname = `/${target.locale}/link-preview/${encodeURIComponent(target.projectId)}/${encodeURIComponent(target.screenId)}`;
      return NextResponse.rewrite(url);
    }
  }
  return intl(request);
}

export const config = {
  matcher: '/((?!api|_next|_vercel|.*\\..*).*)',
};
