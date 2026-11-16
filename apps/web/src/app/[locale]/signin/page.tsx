import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getOptionalSession } from '@/lib/auth-guard';
import { SignInButton } from '@/components/sign-in-button';
import { localModeEnabled } from '@/lib/local-mode';
import { recordPageView } from '@/lib/usage/record';
import { FxBackdrop } from '@/components/fx-backdrop';

// Reads the live session and the query string -- neither can be prerendered.
export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ callbackUrl?: string; error?: string }>;
};

export default async function SignInPage({ params, searchParams }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  // Local mode (CLI): no OAuth. /api/local-session signs the browser in, but only through the
  // link with the install's UI token that `screen-spec ui` prints or opens; everyone else, and a
  // bookmark of the bare address, lands here and is told to run it.
  if (localModeEnabled()) {
    if (await getOptionalSession()) redirect('/');
    return <LocalSignIn />;
  }

  // getOptionalSession, never requirePageSession: that one redirects here when signed out,
  // so gating this page with it would bounce the browser between the two forever.
  const session = await getOptionalSession();
  if (session) redirect('/');
  // Record the page view after the already-signed-in redirect: a visitor bounced straight to
  // '/' never sees this page, so counting them here would count a redirect as a visit --
  // same rule admin/users/page.tsx and projects/[projectId]/settings/page.tsx apply to their
  // own role-gate redirects.
  await recordPageView('signin');

  const { callbackUrl, error } = await searchParams;
  const t = await getTranslations('SignInPage');
  const nav = await getTranslations('Nav');

  // Sign-in is fail-closed on org membership (an active User row, lib/org-sign-in.ts), so a
  // valid GitHub account the admin has not added comes back here as ?error=AccessDenied.
  // Without this the page would just re-render identically and read as a broken app rather
  // than a permissions answer.
  const errorMessage = error
    ? error === 'AccessDenied'
      ? t('errorAccessDenied')
      : t('errorGeneric')
    : null;

  return (
    // No sidebar on this page (components/app-shell.tsx), so the mark sits above the title.
    <div className="relative isolate flex flex-1 items-center py-16">
      <FxBackdrop beams={3} className="inset-0" />
      <div className="shell">
        <div className="animate-blur-in max-w-xl">
          <svg viewBox="0 0 20 20" aria-hidden className="mb-6 h-10 w-10 text-accent">
            <rect x="1.5" y="1.5" width="17" height="17" rx="4" fill="none" stroke="currentColor" strokeWidth="2" />
            <rect x="6" y="6" width="8" height="8" rx="1.5" fill="currentColor" />
          </svg>
          <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">
            {nav('appName')}
          </h1>

          <p className="mt-5 text-lg leading-relaxed text-ink-muted">{t('tagline')}</p>

          <ul className="mt-8 flex flex-col gap-2.5 text-sm text-ink-muted">
            {[t('feature1'), t('feature2'), t('feature3')].map((feature) => (
              <li key={feature} className="flex items-center gap-2.5">
                <svg viewBox="0 0 16 16" aria-hidden className="h-4 w-4 shrink-0 text-accent-text" fill="none">
                  <path d="m3.5 8.5 3 3 6-7" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {feature}
              </li>
            ))}
          </ul>

          <div className="mt-10 max-w-xs">
            <SignInButton
              callbackUrl={callbackUrl}
              labels={{ signIn: t('signInWithGithub'), signingIn: t('signingIn') }}
            />
          </div>

          {errorMessage && (
            <p role="alert" className="mt-5 max-w-sm rounded-md bg-danger-soft px-3.5 py-2.5 text-sm text-danger-text">
              {errorMessage}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

const LOCAL_UI_COMMAND = 'screen-spec ui --open';

async function LocalSignIn() {
  const t = await getTranslations('SignInPage');
  const nav = await getTranslations('Nav');
  return (
    <div className="relative isolate flex flex-1 items-center py-16">
      <FxBackdrop beams={3} className="inset-0" />
      <div className="shell">
        <div className="animate-blur-in max-w-xl">
          <h1 className="text-4xl font-extrabold tracking-tight">{nav('appName')}</h1>
          <h2 className="mt-6 text-xl font-semibold">{t('localTitle')}</h2>
          <p className="mt-3 leading-relaxed text-ink-muted">{t('localBody')}</p>
          <pre className="mt-5 overflow-x-auto rounded-md bg-surface-2 px-3.5 py-2.5 text-sm">
            <code>{LOCAL_UI_COMMAND}</code>
          </pre>
          <p className="mt-3 text-sm text-ink-muted">{t('localCommandNote')}</p>
        </div>
      </div>
    </div>
  );
}
