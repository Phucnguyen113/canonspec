import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';

/**
 * Without this file a bad URL fell through to Next's built-in 404: a white page, system
 * font, no header, no way back. On a dark-themed app that is not merely unstyled, it reads
 * as having left the product entirely -- and the only route out was the browser's back
 * button, because the built-in page carries no navigation.
 *
 * Sits inside `[locale]` so it inherits the locale layout, which means it gets the header,
 * the fonts, the theme and a translated string. A `not-found.tsx` at the app root would
 * render outside that layout and reintroduce the same bare page in a different shape.
 */
export default async function NotFound() {
  const t = await getTranslations('NotFound');

  return (
    <div className="shell">
      <div className="shell-narrow py-10 sm:py-20">
        <p className="font-mono text-sm text-ink-faint">404</p>
        <h1 className="mt-2 text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>
        <p className="mt-3 text-ink-muted">{t('body')}</p>
        {/* A link, not a "go back" button: the reader arrived here from a URL that does not
            exist, and history.back() would very often just return them to whatever produced
            the bad link. The project list is somewhere that definitely exists. */}
        <Link href="/" className="btn btn-primary mt-6">
          {t('backToProjects')}
        </Link>
      </div>
    </div>
  );
}
