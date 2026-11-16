import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { requirePageSession } from '@/lib/auth-guard';
import { getProjectBreakdown, getSurfaceBreakdown, getUserBreakdown } from '@/lib/usage/queries';
import { now, parseRangeDays, sinceDaysAgo } from '@/lib/usage/range';
import { usageFeatureHref } from '@/lib/usage/links';
import { ACTION_NAMES, MCP_PROMPT_NAMES, MCP_TOOL_NAMES, PAGE_NAMES, PLUGIN_API_NAMES, WEB_UPLOAD_NAMES } from '@/lib/usage/registry';
import type { UsageSurface } from '@/lib/usage/record';
import { UsageRangeNav } from '@/components/usage-range-nav';
import { UsageTable } from '@/components/usage-table';
import { UsageUsersTable } from '@/components/usage-users-table';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ days?: string }>;
};

export default async function AdminUsagePage({ params, searchParams }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  // Same shape as admin/users/page.tsx: gate at the data source, page-local role check plus
  // redirect (every other role check in this app lives inside a Server Action, where
  // requireRole's throw is correct -- this is the only page that needs a role-aware redirect).
  const user = await requirePageSession();
  if (user.role !== 'admin') {
    redirect({ href: '/', locale });
  }

  // Deliberately NOT calling recordPageView here: someone reading analytics must not pollute
  // the data they are reading. This page.tsx is listed in registry.ts's EXEMPT_PAGE_PATHS
  // rather than PAGE_ROUTES, so the drift test accepts a page that does not measure itself.

  // ?days= is untrusted -- parseRangeDays falls back to 30 on a bad value (see range.ts).
  const { days: rawDays } = await searchParams;
  const days = parseRangeDays(rawDays);
  const since = sinceDaysAgo(days);

  const t = await getTranslations('AdminUsagePage');

  const [users, tools, prompts, actions, pages, pluginApi, projects] = await Promise.all([
    getUserBreakdown(since),
    getSurfaceBreakdown('mcp_tool', MCP_TOOL_NAMES, since),
    getSurfaceBreakdown('mcp_prompt', MCP_PROMPT_NAMES, since),
    getSurfaceBreakdown('action', [...ACTION_NAMES, ...WEB_UPLOAD_NAMES], since),
    getSurfaceBreakdown('page', PAGE_NAMES, since),
    getSurfaceBreakdown('plugin_api', PLUGIN_API_NAMES, since),
    getProjectBreakdown(since),
  ]);

  const labels = {
    name: t('colName'),
    calls: t('colCalls'),
    actors: t('colActors'),
    ok: t('colOk'),
    business: t('colBusiness'),
    internal: t('colInternal'),
    unusedHeading: t('unusedHeading'),
    unusedNone: t('unusedNone'),
  };
  const featureHref = (surface: UsageSurface) => (name: string) => usageFeatureHref(surface, name, days);

  // Headline figures first: the tables below answer "which feature", but nobody could see
  // "how much is the tool used at all" without adding up a column by hand.
  const totalCalls = users.active.reduce((sum, row) => sum + row.calls, 0);
  const mcpCalls = users.active.reduce((sum, row) => sum + row.mcpCalls, 0);
  const internalErrors = [tools, prompts, actions, pages, pluginApi].reduce((sum, surface) => sum + surface.used.reduce((s, row) => s + row.internal, 0), 0);
  const percent = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10);
  const kpis = [
    { label: t('kpiActiveUsers'), value: users.active.filter((row) => row.actorId !== null).length },
    { label: t('kpiTotalCalls'), value: totalCalls },
    { label: t('kpiMcpShare'), value: mcpCalls, note: `${percent(mcpCalls, totalCalls)}%` },
    { label: t('kpiErrors'), value: internalErrors, note: t('kpiErrorsNote', { rate: percent(internalErrors, totalCalls) }), warn: internalErrors > 0 },
  ];
  const sections = [
    { id: 'users', label: t('users') },
    { id: 'mcp-tools', label: t('mcpTools') },
    { id: 'mcp-prompts', label: t('mcpPrompts') },
    { id: 'actions', label: t('actions') },
    { id: 'pages', label: t('pages') },
    { id: 'plugin-api', label: t('pluginApi') },
    { id: 'projects', label: t('projects') },
  ];

  return (
    <div className="shell">
      <h1 className="mb-6 text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>

      <UsageRangeNav basePath="/admin/usage" days={days} label={t('rangeLabel')} rangeLabels={{ 7: t('range7'), 30: t('range30'), 90: t('range90') }} />

      <dl className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <div key={kpi.label} className="card px-4 py-3.5">
            <dt className="text-xs text-ink-muted">{kpi.label}</dt>
            <dd className="mt-1 flex items-baseline gap-2">
              <span className={`text-2xl font-semibold tabular-nums ${kpi.warn ? 'text-danger-text' : ''}`}>{kpi.value.toLocaleString(locale)}</span>
              {kpi.note && <span className="text-xs text-ink-faint tabular-nums">{kpi.note}</span>}
            </dd>
          </div>
        ))}
      </dl>

      {/* The page runs to seven long tables; jump links save a long scroll to the one you came for. */}
      <nav aria-label={t('jumpLabel')} className="mb-10 flex flex-wrap gap-1.5">
        {sections.map((section) => (
          <a key={section.id} href={`#${section.id}`} className="tag tag-neutral hover:text-ink">
            {section.label}
          </a>
        ))}
      </nav>

      <div id="users" className="scroll-mt-6">
        <UsageUsersTable
          heading={t('users')}
          note={t('usersNote')}
          rows={users.active}
          inactive={users.inactive}
          days={days}
          now={now()}
          labels={{
            user: t('colUser'),
            calls: t('colCalls'),
            mcpCalls: t('colMcpCalls'),
            webCalls: t('colWebCalls'),
            lastSeen: t('colLastSeen'),
            inactiveHeading: t('inactiveHeading'),
            inactiveNone: t('inactiveNone'),
            anonymous: t('anonymous'),
            deletedUser: t('deletedUser'),
          }}
        />
      </div>

      <div id="mcp-tools" className="scroll-mt-6">
        <UsageTable heading={t('mcpTools')} rows={tools.used} unused={tools.unused} showOutcomes detailHref={featureHref('mcp_tool')} labels={labels} />
      </div>
      <div id="mcp-prompts" className="scroll-mt-6">
        <UsageTable heading={t('mcpPrompts')} rows={prompts.used} unused={prompts.unused} showOutcomes detailHref={featureHref('mcp_prompt')} labels={labels} />
      </div>
      <div id="actions" className="scroll-mt-6">
        <UsageTable
          heading={t('actions')}
          rows={actions.used}
          unused={actions.unused}
          showOutcomes={false}
          note={t('actionOutcomeNote')}
          detailHref={featureHref('action')}
          labels={labels}
        />
      </div>
      <div id="pages" className="scroll-mt-6">
        <UsageTable
          heading={t('pages')}
          rows={pages.used}
          unused={pages.unused}
          showOutcomes={false}
          note={t('pagesRenderNote')}
          detailHref={featureHref('page')}
          labels={labels}
        />
      </div>
      <div id="plugin-api" className="scroll-mt-6">
        <UsageTable
          heading={t('pluginApi')}
          rows={pluginApi.used}
          unused={pluginApi.unused}
          showOutcomes
          detailHref={featureHref('plugin_api')}
          labels={labels}
        />
      </div>

      {/* No unused block here, unlike the four surfaces above: there is no fixed registry of
          "every project that should exist" to diff a project's calls against, so there's no
          "unused" half of the question to answer for this table. */}
      <section id="projects" className="scroll-mt-6">
        <h2 className="mb-2 text-lg font-semibold">{t('projects')}</h2>
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
                <th className="px-3 py-2">{t('colName')}</th>
                <th className="px-3 py-2 text-right">{t('colScreens')}</th>
                <th className="px-3 py-2 text-right">{t('colCalls')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {projects.map((row) => (
                <tr key={row.projectId}>
                  <td className="px-3 py-2">{row.projectName ?? t('deletedProject')}</td>
                  <td className="px-3 py-2 text-right">{row.screenCount}</td>
                  <td className="px-3 py-2 text-right">{row.calls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
