import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requirePageSession } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { CreateTeamButton } from '@/components/create-team-button';
import { Avatar } from '@/components/ui/person';
import { recordPageView } from '@/lib/usage/record';
import { FxBackdrop } from '@/components/fx-backdrop';
import { entranceStyle } from '@/lib/motion';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ locale: string }> };

const STACK = 4;

/** Every team for an admin (who can create one), otherwise the teams you are in.
 *
 * Each team is one row that opens it, showing who leads it, who is in it and what it can reach.
 * The old table showed two bare counts and put a Delete button on every line; deleting now lives
 * on the team's own page, behind a confirmation. */
export default async function TeamsPage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const user = await requirePageSession();
  await recordPageView('teams');
  const t = await getTranslations('TeamsPage');
  const eyebrow = await getTranslations('Eyebrow');

  const isAdmin = user.role === 'admin';
  const teams = await prisma.team.findMany({
    where: isAdmin ? {} : { members: { some: { userId: user.id } } },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      members: { orderBy: [{ isLead: 'desc' }, { createdAt: 'asc' }], select: { isLead: true, user: { select: { id: true, name: true, githubLogin: true } } } },
      projectGrants: { orderBy: { project: { name: 'asc' } }, select: { project: { select: { name: true } } } },
    },
  });

  const who = (u: { name: string | null; githubLogin: string | null }) => u.name ?? u.githubLogin ?? '—';

  return (
    // One column for header and list: an action pinned to the far edge of a 1280px shell, above a
    // list that ends at 900px, reads as belonging to nothing.
    <div className="shell">
      <div className="max-w-4xl">
        <div className="page-header relative isolate">
          <FxBackdrop />
          <div className="animate-blur-in">
            <p className="eyebrow mb-1.5">{eyebrow('teams')}</p>
            <h1 className="text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>
            <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">{t('intro')}</p>
          </div>
          {isAdmin && <CreateTeamButton />}
        </div>

        {teams.length === 0 ? (
          <p className="empty-state">{isAdmin ? t('emptyAdminNew') : t('emptyMember')}</p>
        ) : (
          <ul className="list">
            {teams.map((team, index) => {
              const leads = team.members.filter((m) => m.isLead).map((m) => who(m.user));
              const projects = team.projectGrants.map((g) => g.project.name);
              return (
                <li key={team.id} {...entranceStyle(index)}>
                  <Link
                    href={`/teams/${team.id}`}
                    className="group flex items-center gap-4 px-4 py-4 transition-colors duration-150 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-5"
                  >
                    <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-accent-soft font-semibold text-accent-text">
                      {team.name.trim().slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-semibold">{team.name}</p>
                      <p className="mt-0.5 truncate text-sm text-ink-muted">
                        {leads.length > 0 ? t('leadLabel', { names: leads.join(', ') }) : <span className="text-ink-faint">{t('noLead')}</span>}
                        <span aria-hidden className="mx-1.5 text-ink-faint">
                          ·
                        </span>
                        {projects.length > 0 ? projects.join(', ') : <span className="text-ink-faint">{t('noProjectsShort')}</span>}
                      </p>
                    </div>
                    <div className="hidden items-center gap-3 sm:flex">
                      <div className="flex -space-x-2" aria-hidden>
                        {team.members.slice(0, STACK).map((m) => (
                          <span key={m.user.id} className="rounded-full ring-2 ring-surface group-hover:ring-surface-2" title={who(m.user)}>
                            <Avatar text={who(m.user)} size="sm" tone="accent" />
                          </span>
                        ))}
                        {team.members.length > STACK && (
                          <span className="grid h-6 w-6 place-items-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent-text ring-2 ring-surface group-hover:ring-surface-2">
                            +{team.members.length - STACK}
                          </span>
                        )}
                      </div>
                      <span className="w-24 text-right text-sm text-ink-muted tabular-nums">{t('membersCount', { count: team.members.length })}</span>
                    </div>
                    <span
                      aria-hidden
                      className="text-ink-faint transition-[color,transform] duration-200 group-hover:translate-x-0.5 group-hover:text-accent-text"
                    >
                      &rarr;
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
