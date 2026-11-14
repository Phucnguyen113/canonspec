import { getFormatter, getTranslations } from 'next-intl/server';
import { formatPluginVersion } from '@screen-spec/shared';
import { withBasePath } from '@/lib/base-path';
import { localModeEnabled } from '@/lib/local-mode';
import { readPluginBuildInfo } from '@/lib/figma-plugin-dist';

// Settings -> API keys: the plugin download sits next to the keys it needs. The running plugin
// links here when /api/plugin/me reports a newer build.
export async function FigmaPluginCard() {
  const [t, format, info] = await Promise.all([getTranslations('FigmaPluginCard'), getFormatter(), readPluginBuildInfo()]);

  return (
    <section className="card flex flex-col gap-3 p-5">
      <p className="text-sm font-medium">{t('heading')}</p>
      <p className="text-sm text-ink-muted">{t('description')}</p>
      {info ? (
        <>
          <p className="text-sm">
            {t('latest', {
              version: formatPluginVersion(info),
              date: format.dateTime(new Date(info.builtAt), { dateStyle: 'medium', timeStyle: 'short' }),
            })}
          </p>
          <a href={withBasePath('/api/figma-plugin/download')} download className="btn btn-primary self-start">
            {t('downloadButton')}
          </a>
          <ol className="list-decimal pl-5 text-sm text-ink-muted">
            <li>{t('stepUnzip')}</li>
            <li>{t('stepImport')}</li>
            <li>{t('stepKey')}</li>
          </ol>
          <p className="text-sm text-ink-muted">{t('updateHint')}</p>
          {localModeEnabled() && <p className="text-sm text-ink-muted">{t('localPortNote', { origin: new URL(process.env.NEXTAUTH_URL!).origin })}</p>}
        </>
      ) : (
        <p className="empty-state">{t('notBuilt')}</p>
      )}
    </section>
  );
}
