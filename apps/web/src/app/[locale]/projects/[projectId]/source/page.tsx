import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { recordPageView } from '@/lib/usage/record';
import { formatDateTime } from '@/lib/format-date';
import { loadSourceOverview } from '@/lib/reading/source-overview';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { SourceAcksList } from '@/components/source-acks-list';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ locale: string; projectId: string }> };

/** Where the reading layer stands against the imported spec folder: imports, screens, acks to review. */
export default async function SourcePage({ params }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);
  const { access } = await requireProjectPage(projectId);
  await recordPageView('source', { projectId });
  const t = await getTranslations('SourcePage');
  const eyebrow = await getTranslations('Eyebrow');

  const overview = await loadSourceOverview(projectId);

  const header = (
    <>
      <ProjectBreadcrumbs projectId={projectId} current={t('title')} />
      <div className="page-header">
        <div>
          <p className="eyebrow mb-1.5">{eyebrow('source')}</p>
          <h1 className="text-xl font-extrabold sm:text-2xl">{t('title')}</h1>
          <p className="mt-2 max-w-3xl text-sm text-ink-muted">{t('intro')}</p>
        </div>
      </div>
    </>
  );
  if (!overview) {
    return (
      <div className="shell">
        {header}
        <p className="empty-state">{t('noSync')}</p>
      </div>
    );
  }

  const { syncs, last, screens, project, acks } = overview;
  const status = (s: string) => (t.has(`status.${s}`) ? t(`status.${s}`) : s);
  const byScreenId = new Map(screens.map((s) => [s.screenId, s]));
  const problems = [
    ...(last && last.project.status === 'failed' ? [{ screenId: null, ...last.project }] : []),
    ...(last?.screens.filter((s) => s.status === 'failed' || s.status === 'blocked') ?? []),
  ];
  const unclaimed = last?.screens.filter((s) => s.unclaimed > 0) ?? [];

  /** A count that opens Table filtered to it; zero is plain text. */
  const filtered = (screenDbId: string, filter: 'stale' | 'notRewritten', count: number) =>
    count ? (
      <Link href={`/projects/${projectId}/screens/${screenDbId}/view?mode=table&filter=${filter}`} className="link">
        {count}
      </Link>
    ) : (
      <span className="text-ink-faint">0</span>
    );
  const th = 'px-3 py-2 font-medium';
  const td = 'px-3 py-2';

  return (
    <div className="shell">
      {header}

      <section className="mb-8">
        <h2 className="mb-2 text-sm font-semibold">{t('syncsTitle')}</h2>
        <div className="card overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="source-syncs">
            <thead className="text-ink-faint">
              <tr>
                {(['ref', 'commit', 'date', 'result'] as const).map((c) => (
                  <th key={c} className={th}>
                    {t(`col.${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {syncs.map((s) => (
                <tr key={s.id} className="border-t border-line">
                  <td className={`${td} break-all`}>{s.ref ?? '-'}</td>
                  <td className={td}>
                    <span className="font-mono">{s.commit?.slice(0, 7) ?? '-'}</span>
                    {s.dirty && <span className="tag tag-warning ml-2">{t('dirty')}</span>}
                  </td>
                  <td className={td}>{s.finishedAt ? formatDateTime(s.finishedAt, locale) : t('unfinished')}</td>
                  <td className={td}>
                    {s.exitCode === null ? (
                      <span className="text-ink-faint">-</span>
                    ) : (
                      <span className={`tag ${s.exitCode === 0 ? 'tag-neutral' : 'tag-danger'}`}>{t('exitCode', { code: s.exitCode })}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-8">
        <h2 className="mb-2 text-sm font-semibold">{t('screensTitle')}</h2>
        <div className="card overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="source-screens">
            <thead className="text-ink-faint">
              <tr>
                {(['screen', 'owned', 'stale', 'notRewritten', 'notShown', 'acks', 'testable'] as const).map((c) => (
                  <th key={c} className={th}>
                    {t(`col.${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {screens.map((s) => (
                <tr key={s.screenDbId} className="border-t border-line">
                  <td className={td}>
                    <Link href={`/projects/${projectId}/screens/${s.screenDbId}/view`} className="link">
                      <span className="font-mono">{s.screenId}</span> {s.name}
                    </Link>
                  </td>
                  <td className={td}>{s.owned ? t('yes') : <span className="text-ink-faint">{t('no')}</span>}</td>
                  <td className={`${td} tabular-nums`}>
                    {filtered(s.screenDbId, 'stale', s.stale)}
                    {s.staleDropped > 0 && <span className="ml-1 text-xs text-ink-faint">{t('staleDropped', { count: s.staleDropped })}</span>}
                  </td>
                  <td className={`${td} tabular-nums`}>{filtered(s.screenDbId, 'notRewritten', s.notRewritten)}</td>
                  <td className={`${td} tabular-nums`}>{s.notShown}</td>
                  <td className={`${td} tabular-nums`}>{s.acks}</td>
                  <td className={`${td} tabular-nums`}>
                    {s.acsTestableNow} / {s.acs}
                  </td>
                </tr>
              ))}
              <tr className="border-t border-line">
                <td className={td}>{t('projectParts')}</td>
                <td className={td}>-</td>
                <td className={`${td} tabular-nums`}>{project.stale}</td>
                <td className={`${td} tabular-nums`}>{project.notRewritten}</td>
                <td className={`${td} tabular-nums`}>{project.notShown}</td>
                <td className={`${td} tabular-nums`}>{project.acks}</td>
                <td className={td}>-</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-2 max-w-3xl text-xs text-ink-faint" data-testid="source-counts-note">
          {t('countsNote')}
        </p>

        {problems.length > 0 && (
          <div className="card mt-3 p-4 text-sm" data-testid="source-problems">
            <h3 className="mb-2 font-semibold">{t('problemsTitle')}</h3>
            <ul className="flex flex-col gap-1.5">
              {problems.map((p) => (
                <li key={p.screenId ?? ''} className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono">{p.screenId ?? t('projectParts')}</span>
                  <span className="tag tag-danger">{status(p.status)}</span>
                  {p.error && <span className="whitespace-pre-wrap break-all text-ink-muted">{p.error}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {unclaimed.length > 0 && (
          <div className="card mt-3 p-4 text-sm" data-testid="source-unclaimed">
            <h3 className="mb-1 font-semibold">{t('unclaimedTitle')}</h3>
            <p className="mb-2 text-ink-faint">{t('unclaimedHint')}</p>
            <ul className="flex flex-col gap-1">
              {unclaimed.map((u) => {
                const screen = byScreenId.get(u.screenId);
                return (
                  <li key={u.screenId}>
                    <span className="font-mono">{u.screenId}</span>
                    {screen ? ` ${screen.name}` : ''}: {t('unclaimedCount', { count: u.unclaimed })}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      <section data-testid="source-acks">
        <h2 className="mb-1 text-sm font-semibold">{t('acksTitle', { count: acks.length })}</h2>
        <p className="mb-3 max-w-3xl text-sm text-ink-muted">{t('acksIntro')}</p>
        <SourceAcksList projectId={projectId} acks={acks} canEdit={access.roles.has('editor')} />
      </section>
    </div>
  );
}
