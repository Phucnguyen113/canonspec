import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link, redirect } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { effectiveAllowAgentReopen } from '@/lib/agent-reopen';
import { localModeEnabled } from '@/lib/local-mode-core';
import { normalizeGrantRoles, normalizeTeamGrantRoles } from '@canonspec/shared';
import { Breadcrumbs } from '@/components/ui/breadcrumbs';
import { ProjectMembers } from '@/components/project-members';
import { ProjectLanguageSettings } from '@/components/project-language-settings';
import { ProjectAgentSettings } from '@/components/project-agent-settings';
import { recordPageView } from '@/lib/usage/record';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
  searchParams: Promise<{ tab?: string }>;
};

export const dynamic = 'force-dynamic';

const TABS = ['members', 'languages', 'agents'] as const;
type Tab = (typeof TABS)[number];

/** Project configuration, maintainers only (and admins).
 *
 * Maintainers (and admins) rather than editors: changing the primary language re-scores every
 * screen in the project, including approved ones, so it is not a per-screen authoring decision.
 *
 * Tabs, not one long page: members, languages and agent behaviour are unrelated jobs, and stacked they made a
 * 1,500px wall of tables. The tab lives in the query string so it survives a reload and the
 * page stays a Server Component. */
export default async function ProjectSettingsPage({ params, searchParams }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { user, access } = await requireProjectPage(projectId);
  // A page-local role check rather than a new auth-guard export, matching the admin users page:
  // a thrown ForbiddenError is right inside a Server Action, a redirect is right here.
  if (!access.roles.has('maintainer')) {
    redirect({ href: `/projects/${projectId}`, locale });
  }
  // Record the page view after the role gate: a non-maintainer visitor is redirected away before
  // this line runs, so we don't count them as users of a page they never see.
  await recordPageView('project-settings', { projectId });

  const t = await getTranslations('ProjectSettingsPage');

  const eyebrow = await getTranslations('Eyebrow');
  const nav = await getTranslations('Nav');
  const { tab: rawTab } = await searchParams;
  const tab: Tab = TABS.includes(rawTab as Tab) ? (rawTab as Tab) : 'members';

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, languages: true, primaryLanguage: true, allowAgentAnchorConfirm: true, allowAgentReopen: true },
  });
  if (!project) {
    notFound();
  }

  const teamMembersSelect = {
    orderBy: [{ isLead: 'desc' as const }, { createdAt: 'asc' as const }],
    select: { isLead: true, user: { select: { id: true, name: true, githubLogin: true } } },
  };
  const [grants, users, teamGrants, teams] = await Promise.all([
    prisma.projectMemberGrant.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
      select: { roles: true, user: { select: { id: true, name: true, githubLogin: true, role: true } } },
    }),
    prisma.user.findMany({ where: { deactivatedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, githubLogin: true } }),
    prisma.projectTeamGrant.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
      select: { roles: true, team: { select: { id: true, name: true, members: teamMembersSelect } } },
    }),
    prisma.team.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, members: teamMembersSelect } }),
  ]);

  const flatten = (members: { isLead: boolean; user: { id: string; name: string | null; githubLogin: string | null } }[]) =>
    members.map((m) => ({ userId: m.user.id, name: m.user.name, githubLogin: m.user.githubLogin, isLead: m.isLead }));

  const members = grants.map((g) => ({
    userId: g.user.id,
    name: g.user.name,
    githubLogin: g.user.githubLogin,
    roles: normalizeGrantRoles(g.roles) ?? [],
    isAdmin: g.user.role === 'admin',
  }));
  const grantedTeams = teamGrants.map((g) => ({
    teamId: g.team.id,
    name: g.team.name,
    roles: normalizeTeamGrantRoles(g.roles) ?? [],
    members: flatten(g.team.members),
  }));

  const tabLabel: Record<Tab, string> = { members: t('tabMembers'), languages: t('tabLanguages'), agents: t('tabAgents') };

  return (
    <div className="shell">
      <div className="max-w-4xl">
        <Breadcrumbs items={[{ label: project.name, href: `/projects/${projectId}` }, { label: nav('projectSettings') }]} />
        <p className="eyebrow mb-1.5">{eyebrow('settings')}</p>
        <h1 className="text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>

        <nav aria-label={t('tabsLabel')} className="mt-6 mb-8 flex gap-6 border-b border-line">
          {TABS.map((key) => (
            <Link
              key={key}
              href={`/projects/${projectId}/settings${key === 'members' ? '' : `?tab=${key}`}`}
              aria-current={tab === key ? 'page' : undefined}
              className={`-mb-px border-b-2 pb-2.5 text-sm font-medium transition-colors duration-150 ${
                tab === key ? 'border-accent text-ink' : 'border-transparent text-ink-muted hover:text-ink'
              }`}
            >
              {tabLabel[key]}
              {key === 'members' && <span className="ml-1.5 text-ink-faint tabular-nums">{members.length + grantedTeams.length}</span>}
            </Link>
          ))}
        </nav>

        <div>
          {tab === 'members' ? (
            <>
              <p className="mb-8 max-w-2xl text-sm text-ink-muted">{t('membersIntro')}</p>
              <ProjectMembers
                projectId={project.id}
                initialMembers={members}
                initialTeams={grantedTeams}
                users={users}
                teams={teams.map((team) => ({ id: team.id, name: team.name, members: flatten(team.members) }))}
                currentUserId={user.id}
              />
            </>
          ) : tab === 'languages' ? (
            <>
              <p className="mb-8 max-w-2xl text-sm text-ink-muted">{t('languagesIntro')}</p>
              <ProjectLanguageSettings projectId={project.id} initial={{ languages: project.languages, primaryLanguage: project.primaryLanguage }} />
            </>
          ) : (
            <ProjectAgentSettings
              projectId={project.id}
              initial={project.allowAgentAnchorConfirm}
              reopen={{ initial: effectiveAllowAgentReopen(project), local: localModeEnabled() }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
