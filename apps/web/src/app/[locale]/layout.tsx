import type { Metadata } from 'next';
import Script from 'next/script';
import { Be_Vietnam_Pro, IBM_Plex_Mono } from 'next/font/google';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { routing } from '@/i18n/routing';
import { AuthProvider } from '@/components/auth-provider';
import { AppShell } from '@/components/app-shell';
import { SIDEBAR_INIT_SCRIPT, THEME_INIT_SCRIPT } from '@/lib/init-scripts';
import { appUrlBase } from '@/lib/app-url';
import { SITE_DESCRIPTION, SITE_TITLE } from '@/lib/site-metadata';
import '../globals.css';

// Be Vietnam Pro carries full Vietnamese diacritics (Geist/Inter don't) -- ja glyphs
// fall through to the system stack configured in globals.css.
const sans = Be_Vietnam_Pro({
  subsets: ['latin', 'vietnamese'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans-base',
});

const mono = IBM_Plex_Mono({
  subsets: ['latin', 'vietnamese'],
  weight: ['400', '500'],
  variable: '--font-mono-base',
});

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

// generateMetadata, not a `metadata` constant: metadataBase reads NEXTAUTH_URL, which must come
// from the running server's env, not whatever the build machine had. og:image has to be absolute
// for Slack/Facebook to fetch the card from ./opengraph-image.tsx. The base path goes into
// metadataBase by hand: Next does NOT prefix it onto the generated image path (verified with a
// /screen-spec build -- origin alone yielded https://host/vi/opengraph-image, a 404).
export function generateMetadata(): Metadata {
  let metadataBase: URL | undefined;
  try {
    const { origin, basePath } = appUrlBase();
    metadataBase = new URL(`${origin}${basePath}/`);
  } catch {
    // No NEXTAUTH_URL: the preview card degrades to a relative URL; every page must still render.
  }
  return {
    metadataBase,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    openGraph: { type: 'website', siteName: SITE_TITLE, title: SITE_TITLE, description: SITE_DESCRIPTION },
    twitter: { card: 'summary_large_image', title: SITE_TITLE, description: SITE_DESCRIPTION },
  };
}

type Props = {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
};

export default async function LocaleLayout({ children, params }: Props) {
  const { locale } = await params;

  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }

  setRequestLocale(locale);

  return (
    // `suppressHydrationWarning` is required and is narrowly scoped to this element: the
    // inline script below writes `data-theme` and `data-sidebar` onto <html> before React
    // hydrates, so the server's markup and the client's DOM legitimately differ by those.
    // Without it React logs a mismatch on every load for a difference we caused on purpose.
    <html lang={locale} data-theme="dark" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <body>
        {/* Inside <body>, but it does NOT run here: `beforeInteractive` scripts are always
            hoisted into the initial HTML's <head> by Next regardless of where they sit in the
            tree, and execute before any Next.js module or hydration. Writing it as a child of
            <html> instead -- which is where it visually belongs -- makes React render a
            <script> directly inside <html>, which is invalid HTML and a hydration error.
            It has to run before first paint: a bundled or deferred script runs after the
            browser has painted, so a reader whose OS is light would watch the dark theme flash
            white. That flash is the whole reason this tag exists.
            `id` is required for Next to track an inline script. Soft navigations do not re-run
            it and need not: `data-theme` lives on <html>, which a route change never replaces. */}
        <Script id="theme-init" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: `${THEME_INIT_SCRIPT}\n${SIDEBAR_INIT_SCRIPT}` }} />
        <NextIntlClientProvider>
          <AuthProvider>
            {/* `.shell` deliberately lives on each page, not here: the viewer page needs to
                decide its own stage width, and wrapping <main> would take that away. */}
            <AppShell>{children}</AppShell>
          </AuthProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
