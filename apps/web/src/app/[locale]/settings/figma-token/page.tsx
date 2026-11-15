import { getTranslations, setRequestLocale } from 'next-intl/server';
import { requirePageSession } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { FigmaTokenForm } from '@/components/figma-token-form';
import { FigmaPluginCard } from '@/components/figma-plugin-card';
import { recordPageView } from '@/lib/usage/record';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string }>;
};

export default async function FigmaTokenPage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx: a layout does not re-render on
  // client-side navigation, so a revoked session could keep streaming data through it.
  const { id: userId } = await requirePageSession();
  await recordPageView('settings-figma-token');

  const t = await getTranslations('FigmaTokenPage');
  const credential = await prisma.figmaCredential.findUnique({ where: { userId } });

  return (
    <div className="shell">
      <div className="shell-narrow">
        <h1 className="text-2xl font-extrabold sm:text-3xl">{t('pageTitle')}</h1>
        <p className="mt-1.5 mb-8 text-sm text-ink-muted">{t('pageIntro')}</p>

        <div className="flex flex-col gap-6">
          <FigmaTokenForm hasToken={!!credential} />
          {/* Lived on the API keys page, where nobody looking for Figma setup would find it. */}
          <FigmaPluginCard />
        </div>
      </div>
    </div>
  );
}
