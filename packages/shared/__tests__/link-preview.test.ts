import { describe, expect, it } from 'vitest';
import { isLinkPreviewBot, matchScreenLink } from '../link-preview';

const LOCALES = ['vi', 'en', 'ja'];

describe('isLinkPreviewBot', () => {
  it.each([
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Twitterbot/1.0',
    'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
    'TelegramBot (like TwitterBot)',
    'WhatsApp/2.23.20.0',
    'Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5',
  ])('recognises %s', (ua) => {
    expect(isLinkPreviewBot(ua)).toBe(true);
  });

  it.each([
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36',
    'curl/8.7.1',
    '',
    null,
    undefined,
  ])('leaves %s to the normal flow', (ua) => {
    expect(isLinkPreviewBot(ua)).toBe(false);
  });
});

describe('matchScreenLink', () => {
  it('matches every screen sub-page', () => {
    for (const page of ['view', 'curate', 'edit', 'export']) {
      expect(matchScreenLink(`/vi/projects/p1/screens/s1/${page}`, LOCALES)).toEqual({ locale: 'vi', projectId: 'p1', screenId: 's1' });
    }
  });

  it('decodes ids', () => {
    expect(matchScreenLink('/en/projects/p%201/screens/s1/view/', LOCALES)).toEqual({ locale: 'en', projectId: 'p 1', screenId: 's1' });
  });

  it.each([
    '/vi/projects/p1',
    '/vi/projects/p1/screens',
    '/vi/projects/p1/screens/s1',
    '/vi/projects/p1/screens/s1/view/extra',
    '/ko/projects/p1/screens/s1/view', // not a UI locale
    '/screen-spec/vi/projects/p1/screens/s1/view', // basePath must already be stripped
    '/vi/projects/p1/screens/%E0%A4%A/view', // malformed escape
  ])('ignores %s', (pathname) => {
    expect(matchScreenLink(pathname, LOCALES)).toBeNull();
  });
});
