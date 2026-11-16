import { getTranslations, setRequestLocale } from 'next-intl/server';
import { requirePageSession } from '@/lib/auth-guard';
import { listApiKeys } from '@/lib/actions/api-keys';
import { ApiKeysManager } from '@/components/api-keys-manager';
import { recordPageView } from '@/lib/usage/record';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string }>;
};

export default async function ApiKeysPage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx: a layout does not re-render on
  // client-side navigation, so a revoked session could keep streaming data through it.
  await requirePageSession();
  await recordPageView('settings-api-keys');

  const t = await getTranslations('ApiKeysPage');
  const keys = await listApiKeys();

  return (
    <div className="shell">
      <div className="shell-narrow">
        <h1 className="text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>
        <p className="mt-1.5 mb-8 text-sm text-ink-muted">{t('description')}</p>

        <ApiKeysManager initialKeys={keys} />
      </div>
    </div>
  );
}
