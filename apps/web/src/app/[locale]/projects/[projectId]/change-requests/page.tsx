import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { CHANGE_REQUEST_STATUSES, type ChangeRequestStatus } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { recordPageView } from '@/lib/usage/record';
import { formatDate } from '@/lib/format-date';
import { loadChangeRequestList } from '@/lib/change-request/page-data';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { ChangeRequestStatusTag } from '@/components/change-request-status-tag';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
  searchParams: Promise<{ status?: string | string[] }>;
};

/** Read-only list of the project's change requests. Agents change them over MCP; the web only shows them. */
export default async function ChangeRequestsPage({ params, searchParams }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);

  await requireProjectPage(projectId);
  await recordPageView('project-change-requests', { projectId });
  const t = await getTranslations('ChangeRequests');
  const eyebrow = await getTranslations('Eyebrow');
  const nav = await getTranslations('Nav');

  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } });
  if (!project) notFound();

  const raw = (await searchParams).status;
  const wanted = Array.isArray(raw) ? raw[0] : raw;
  const status = (CHANGE_REQUEST_STATUSES as readonly string[]).includes(wanted ?? '') ? (wanted as ChangeRequestStatus) : undefined;
  const rows = await loadChangeRequestList(projectId, status);
  const base = `/projects/${projectId}/change-requests`;

  return (
    <div className="shell">
      <ProjectBreadcrumbs projectId={projectId} current={nav('changeRequests')} />

      <div className="page-header">
        <div>
          <p className="eyebrow mb-1.5">{eyebrow('changeRequests')}</p>
          <h1 className="text-xl font-extrabold sm:text-2xl">
            {t('title')} <span className="font-normal text-ink-faint">&mdash; {project.name}</span>
          </h1>
        </div>
      </div>

      <nav aria-label={t('filterLabel')} className="mb-4 flex flex-wrap gap-2">
        {[undefined, ...CHANGE_REQUEST_STATUSES].map((s) => (
          <Link
            key={s ?? 'all'}
            href={s ? `${base}?status=${s}` : base}
            aria-current={s === status ? 'page' : undefined}
            className={`rounded border px-2.5 py-1 text-sm ${s === status ? 'border-accent bg-accent-soft text-accent-text' : 'border-line text-ink-muted hover:bg-surface-2'}`}
          >
            {s ? t(`status.${s}`) : t('filterAll')}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <p className="empty-state">{status ? t('emptyFiltered') : t('empty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-ink-faint">
                <th className="py-2 pr-4 font-medium">{t('colCode')}</th>
                <th className="py-2 pr-4 font-medium">{t('colTitle')}</th>
                <th className="py-2 pr-4 font-medium">{t('colStatus')}</th>
                <th className="py-2 pr-4 font-medium">{t('colMembers')}</th>
                <th className="py-2 pr-4 font-medium">{t('colCreatedBy')}</th>
                <th className="py-2 font-medium">{t('colCreated')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.number} className="border-b border-line">
                  <td className="py-2 pr-4 font-mono">
                    <Link href={`${base}/${r.number}`} className="text-accent-text hover:underline">{r.code}</Link>
                  </td>
                  <td className="py-2 pr-4">{r.title}</td>
                  <td className="py-2 pr-4"><ChangeRequestStatusTag status={r.status} /></td>
                  <td className="py-2 pr-4">{r.memberCount}</td>
                  <td className="py-2 pr-4">{r.createdByName ?? t('unknownUser')}</td>
                  <td className="py-2 whitespace-nowrap">{formatDate(r.createdAt, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
