import type { Metadata } from 'next';
import { Archivo, Be_Vietnam_Pro, JetBrains_Mono } from 'next/font/google';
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

// Headings: Archivo, widened to 112% on its `wdth` axis (the Pest-like display face). A variable
// font, so no weight list -- every weight up to 900 comes in the one file. Has `vietnamese`.
const display = Archivo({
  subsets: ['latin', 'vietnamese'],
  axes: ['wdth'],
  variable: '--font-display-base',
});

// Screen codes, numbers, the `// label` eyebrows and tags. Has `vietnamese`.
const mono = JetBrains_Mono({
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
    <html lang={locale} data-theme="dark" className={`${sans.variable} ${display.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        {/* A plain inline <script> in <head>, not next/script. `strategy="beforeInteractive"`
            does not do what its name says in the App Router: Next serialises it into a
            `self.__next_s` queue that its client runtime drains once the JS bundle has loaded,
            so the page painted first -- a reader who chose Light watched the dark default
            flash before it (measured: `data-theme` still "dark" at DOMContentLoaded). A
            parser-blocking script in <head> runs before <body> exists, so before any paint.
            Soft navigations do not re-run it and need not: `data-theme` lives on <html>,
            which a route change never replaces. */}
        <script id="theme-init" dangerouslySetInnerHTML={{ __html: `${THEME_INIT_SCRIPT}\n${SIDEBAR_INIT_SCRIPT}` }} />
      </head>
      <body>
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
