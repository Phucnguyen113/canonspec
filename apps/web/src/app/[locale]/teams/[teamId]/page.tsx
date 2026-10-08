import { getTranslations, setRequestLocale } from 'next-intl/server';
import { prisma } from '@/lib/prisma';
import { Breadcrumbs } from '@/components/ui/breadcrumbs';
import { TeamHeader } from '@/components/team-header';
import { TeamMembers } from '@/components/team-members';
import { TeamProjects } from '@/components/team-projects';
import { requireTeamPage } from '@/lib/team-access';
import { loadTeamProjects } from '@/lib/team-projects';
import { recordPageView } from '@/lib/usage/record';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ locale: string; teamId: string }> };

export default async function TeamPage({ params }: Props) {
  const { locale, teamId } = await params;
  setRequestLocale(locale);
  const { user, team: access } = await requireTeamPage(teamId);
  await recordPageView('team-detail');
  const t = await getTranslations('TeamPage');
  const nav = await getTranslations('Nav');

  const [team, users, projects] = await Promise.all([
    prisma.team.findUniqueOrThrow({
      where: { id: teamId },
      select: {
        name: true,
        members: {
          orderBy: [{ isLead: 'desc' }, { createdAt: 'asc' }],
          select: { isLead: true, user: { select: { id: true, name: true, githubLogin: true } } },
        },
      },
    }),
    access.canManage
      ? prisma.user.findMany({ where: { deactivatedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, githubLogin: true } })
      : Promise.resolve([]),
    loadTeamProjects(user, teamId),
  ]);
  const members = team.members.map((m) => ({ userId: m.user.id, name: m.user.name, githubLogin: m.user.githubLogin, isLead: m.isLead }));

  return (
    <div className="shell">
      <div className="max-w-4xl">
        <Breadcrumbs items={[{ label: nav('teams'), href: '/teams' }, { label: team.name }]} />
        <TeamHeader
          teamId={teamId}
          name={team.name}
          isAdmin={access.isAdmin}
          summary={t('summary', { members: members.length, projects: projects.grants.length })}
        />
        <div className="flex flex-col gap-10">
          <TeamMembers teamId={teamId} initialMembers={members} users={users} currentUserId={user.id} canManage={access.canManage} isAdmin={access.isAdmin} />
          <TeamProjects teamId={teamId} initialGrants={projects.grants} attachable={projects.attachable} />
        </div>
      </div>
    </div>
  );
}
