// Chi tiết một tính năng trên /admin/usage (2026-09-30): ai đã gọi nó, mỗi người bao nhiêu lượt.
// Cùng quy tắc với trang tổng: chỉ admin, và KHÔNG gọi recordPageView (có trong
// EXEMPT_PAGE_PATHS của registry.ts).
//
// `surface` phải nằm trong USAGE_SURFACES, nhưng `name` thì KHÔNG đối chiếu với registry: một tool
// đã xoá khỏi code vẫn còn event cũ, và trang này phải xem được chúng. Tên không có event nào
// chỉ đơn giản ra bảng rỗng.
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link, redirect } from '@/i18n/navigation';
import { requirePageSession } from '@/lib/auth-guard';
import { decodeRouteParam, usageFeatureHref } from '@/lib/usage/links';
import { getFeatureActors } from '@/lib/usage/queries';
import { now, parseRangeDays, sinceDaysAgo } from '@/lib/usage/range';
import type { UsageSurface } from '@/lib/usage/record';
import { USAGE_SURFACES } from '@/lib/usage/registry';
import { UsageActorName } from '@/components/usage-actor-name';
import { UsageLastSeen } from '@/components/usage-last-seen';
import { UsageRangeNav } from '@/components/usage-range-nav';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; surface: string; name: string }>;
  searchParams: Promise<{ days?: string }>;
};

function isUsageSurface(value: string): value is UsageSurface {
  return (USAGE_SURFACES as readonly string[]).includes(value);
}

export default async function AdminUsageFeaturePage({ params, searchParams }: Props) {
  const { locale, surface, name: rawName } = await params;
  setRequestLocale(locale);

  const viewer = await requirePageSession();
  if (viewer.role !== 'admin') {
    redirect({ href: '/', locale });
  }

  if (!isUsageSurface(surface)) {
    notFound();
  }

  const name = decodeRouteParam(rawName);
  const { days: rawDays } = await searchParams;
  const days = parseRangeDays(rawDays);
  const rows = await getFeatureActors(surface, name, sinceDaysAgo(days));

  const t = await getTranslations('AdminUsagePage');
  const showOutcomes = surface === 'mcp_tool' || surface === 'mcp_prompt' || surface === 'plugin_api';
  const note = surface === 'action' ? t('actionOutcomeNote') : surface === 'page' ? t('pagesRenderNote') : null;
  const renderedAt = now();
  const actorLabels = { anonymous: t('anonymous'), deletedUser: t('deletedUser') };

  return (
    <div className="shell">
      <Link href={`/admin/usage?days=${days}`} className="link mb-4 inline-block text-sm">
        ← {t('title')}
      </Link>
      <h1 className="font-mono text-2xl font-extrabold">{name}</h1>
      <p className="mb-6 text-sm text-ink-muted">{t(`surfaces.${surface}`)}</p>

      <UsageRangeNav
        basePath={usageFeatureHref(surface, name)}
        days={days}
        label={t('rangeLabel')}
        rangeLabels={{ 7: t('range7'), 30: t('range30'), 90: t('range90') }}
      />

      <section>
        <h2 className="mb-2 text-lg font-semibold">{t('featureActors')}</h2>
        {note ? <p className="mb-3 max-w-2xl text-sm text-ink-muted">{note}</p> : null}
        {rows.length === 0 ? (
          <p className="empty-state">{t('featureNoActors')}</p>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
                  <th className="px-3 py-2">{t('colUser')}</th>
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
                {rows.map((row) => (
                  <tr key={row.actorId ?? '__anonymous'}>
                    <td className="px-3 py-2">
                      <UsageActorName actorId={row.actorId} user={row.user} days={days} labels={actorLabels} />
                    </td>
                    <td className="px-3 py-2 text-right">{row.calls}</td>
                    {showOutcomes ? (
                      <>
                        <td className="px-3 py-2 text-right">{row.ok}</td>
                        <td className="px-3 py-2 text-right">{row.business}</td>
                        <td className="px-3 py-2 text-right">{row.internal}</td>
                      </>
                    ) : null}
                    <td className="px-3 py-2 text-right text-ink-muted">
                      <UsageLastSeen at={row.lastSeenAt} now={renderedAt} />
                    </td>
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

