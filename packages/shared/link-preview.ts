// Link-preview crawlers (docs/adr/0003-link-preview-lo-ten-screen-va-item.md). A crawler has no
// session, so without this every protected screen URL unfurls as the sign-in page. proxy.ts
// asks two questions -- is this a preview bot, and is this a screen URL -- and only when both
// hold (and no session cookie is present) rewrites to the names-only link-preview page.
//
// Own subpath export rather than the barrel: proxy.ts runs before every request and should not
// load the whole shared package to answer a regex.

// Substrings of the User-Agent each unfurler sends. Not a security boundary -- a UA is trivially
// spoofed, which is why the preview page shows only what the ADR accepted showing to anyone
// holding the link.
const PREVIEW_BOT_UA = /Slackbot|facebookexternalhit|Facebot|Twitterbot|LinkedInBot|Discordbot|TelegramBot|WhatsApp|SkypeUriPreview|Zalo/i;

export function isLinkPreviewBot(userAgent: string | null | undefined): boolean {
  return !!userAgent && PREVIEW_BOT_UA.test(userAgent);
}

export interface ScreenLinkTarget {
  locale: string;
  projectId: string;
  screenId: string;
}

// `/{locale}/projects/{projectId}/screens/{screenId}/{any sub-page}`, basePath already stripped.
// Requires a sub-page so `/screens/new`-style siblings and the screen list never match.
const SCREEN_PATH = /^\/([a-z]{2})\/projects\/([^/]+)\/screens\/([^/]+)\/[^/]+\/?$/;

export function matchScreenLink(pathname: string, locales: readonly string[]): ScreenLinkTarget | null {
  const match = SCREEN_PATH.exec(pathname);
  if (!match || !locales.includes(match[1])) return null;
  try {
    return { locale: match[1], projectId: decodeURIComponent(match[2]), screenId: decodeURIComponent(match[3]) };
  } catch {
    return null; // malformed %-escape: not a link we built
  }
}
