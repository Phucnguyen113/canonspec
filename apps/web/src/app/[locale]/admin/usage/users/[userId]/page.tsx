// Chi tiết một người trên /admin/usage (2026-09-30): người này đã dùng những gì, trên project nào.
// Cùng quy tắc với trang tổng: chỉ admin, và KHÔNG gọi recordPageView (có trong
// EXEMPT_PAGE_PATHS của registry.ts) -- người đọc analytics không được làm nhiễu chính nó.
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link, redirect } from '@/i18n/navigation';
import { requirePageSession } from '@/lib/auth-guard';
import { decodeRouteParam, usageFeatureHref, usageUserHref } from '@/lib/usage/links';
import { getUserActivity } from '@/lib/usage/queries';
import { now, parseRangeDays, sinceDaysAgo } from '@/lib/usage/range';
import { UsageLastSeen } from '@/components/usage-last-seen';
import { UsageRangeNav } from '@/components/usage-range-nav';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; userId: string }>;
  searchParams: Promise<{ days?: string }>;
};

export default async function AdminUsageUserPage({ params, searchParams }: Props) {
  const { locale, userId: rawUserId } = await params;
  setRequestLocale(locale);

  const viewer = await requirePageSession();
  if (viewer.role !== 'admin') {
    redirect({ href: '/', locale });
  }

  const userId = decodeRouteParam(rawUserId);
  const { days: rawDays } = await searchParams;
  const days = parseRangeDays(rawDays);
  const activity = await getUserActivity(userId, sinceDaysAgo(days));

  // Không có user VÀ không có event: id rác (gõ tay, link hỏng). User đã xoá mà còn event thì
  // vẫn render -- đó chính là trường hợp không có FK sinh ra để giữ lại.
  if (!activity.user && activity.features.length === 0) {
    notFound();
  }

  const t = await getTranslations('AdminUsagePage');
  const { user, features, projects } = activity;
  const title = user ? (user.githubLogin ?? user.name ?? user.email ?? user.id) : t('deletedUser');
  const subtitle = user ? [user.name, user.email].filter((part) => part && part !== title).join(' · ') : userId;
  const renderedAt = now();
  // Outcome chỉ có nghĩa cho MCP -- action gần như luôn 'ok', page luôn 'ok' (xem showOutcomes
  // trong usage-table.tsx). User chỉ dùng web thì ẩn hẳn ba cột; dòng web lẫn trong bảng có MCP
  // hiện "—" thay vì một con số gây hiểu lầm.
  const isMcp = (surface: string) => surface === 'mcp_tool' || surface === 'mcp_prompt';
  const showOutcomes = features.some((row) => isMcp(row.surface));

  return (
    <div className="shell">
      <Link href={`/admin/usage?days=${days}`} className="link mb-4 inline-block text-sm">
        ← {t('title')}
      </Link>
      <h1 className="text-2xl font-extrabold">{title}</h1>
      {subtitle ? <p className="mb-6 text-sm text-ink-muted">{subtitle}</p> : <div className="mb-6" />}

      <UsageRangeNav
        basePath={usageUserHref(userId)}
        days={days}
        label={t('rangeLabel')}
        rangeLabels={{ 7: t('range7'), 30: t('range30'), 90: t('range90') }}
      />

      <section className="mb-10">
        <h2 className="mb-2 text-lg font-semibold">{t('userFeatures')}</h2>
        {features.length === 0 ? (
          <p className="empty-state">{t('userNoActivity')}</p>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
                  <th className="px-3 py-2">{t('colName')}</th>
                  <th className="px-3 py-2">{t('colSurface')}</th>
                  <th className="px-3 py-2 text-right">{t('colCalls')}</th>
                  {showOutcomes ? (
                    <>
                      <th className="px-3 py-2 text-right">{t('colOk')}</th>
                      <th className="px-3 py-2 text-right">{t('colBusiness')}</th>
                      <th className="px-3 py-2 text-right">{t('colInternal')}</th>
                    </>
                  ) : null}
                  <th className="px-3 py-2 text-right">{t('colLastSeen')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {features.map((row) => {
                  const hasOutcomes = isMcp(row.surface);
                  return (
                    <tr key={`${row.surface}:${row.name}`}>
                      <td className="px-3 py-2 font-mono text-xs">
                        <Link href={usageFeatureHref(row.surface, row.name, days)} className="link">
                          {row.name}
                        </Link>
                      </td>
                      <td className="px-3 py-2 text-ink-muted">{t(`surfaces.${row.surface}`)}</td>
                      <td className="px-3 py-2 text-right">{row.calls}</td>
                      {showOutcomes ? (
                        <>
                          <td className="px-3 py-2 text-right">{hasOutcomes ? row.ok : '—'}</td>
                          <td className="px-3 py-2 text-right">{hasOutcomes ? row.business : '—'}</td>
                          <td className="px-3 py-2 text-right">{hasOutcomes ? row.internal : '—'}</td>
                        </>
                      ) : null}
                      <td className="px-3 py-2 text-right text-ink-muted">
                        <UsageLastSeen at={row.lastSeenAt} now={renderedAt} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">{t('projects')}</h2>
        {projects.length === 0 ? (
          <p className="empty-state">{t('userNoProjects')}</p>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
                  <th className="px-3 py-2">{t('colName')}</th>
                  <th className="px-3 py-2 text-right">{t('colCalls')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {projects.map((row) => (
                  <tr key={row.projectId}>
                    <td className="px-3 py-2">
                      {row.projectName ? (
                        <Link href={`/projects/${row.projectId}`} className="link">
                          {row.projectName}
                        </Link>
                      ) : (
                        t('deletedProject')
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">{row.calls}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

