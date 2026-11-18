import { getFormatter, getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requirePageSession } from '@/lib/auth-guard';
import { accessibleProjectIds, projectWhere } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { teamsForProjectCreation } from '@/lib/team-access';
import { createProject } from '@/lib/actions/projects';
import { NewProjectLanguagesField } from '@/components/new-project-languages-field';
import { ProjectRow, type ProjectRowStats } from '@/components/project-row';
import { withBasePath } from '@/lib/base-path';
import { recordPageView } from '@/lib/usage/record';
import { FxBackdrop } from '@/components/fx-backdrop';
import { entranceStyle } from '@/lib/motion';

// Reads live Project rows -- force dynamic rendering rather than relying on the
// Server Actions' revalidatePath calls to keep an otherwise-static page fresh.
export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string }>;
};

type Actor = { name: string | null; githubLogin: string | null } | null;
type ActivityScreen = { id: string; name: string; screenId: string; projectId: string };
type Activity = {
  key: string;
  at: Date;
  kind: 'edited' | 'submit' | 'approve' | 'reject' | 'reopen';
  actor: Actor;
  screen: ActivityScreen;
  /** Distinct spec items touched, for `edited` entries. */
  count: number;
  /** A review event an MCP agent made (ReviewEvent.via), labelled as the review panel does. */
  viaAgent: boolean;
};

const REVIEW_KINDS = new Set(['submit', 'approve', 'reject', 'reopen']);
const ACTIVITY_LIMIT = 8;
const RECENT_SCREEN_LIMIT = 6;

export default async function ProjectsPage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx: a layout does not re-render on
  // client-side navigation, so a revoked session could keep streaming data through it.
  const user = await requirePageSession();
  await recordPageView('home');

  const t = await getTranslations('ProjectsPage');
  const reviewGate = await getTranslations('ReviewGate');

  const eyebrow = await getTranslations('Eyebrow');
  const format = await getFormatter();
  // Screen *statuses* only -- deliberately not the nodes+specs that screenCompleteness()
  // needs. That rollup is affordable on one project's detail page; running it for every
  // project here would pull every node in the database into the app's first paint. The
  // approved/total bar looks the same to a reader and costs one flat query.
  const visible = await accessibleProjectIds(user);
  // Admins and team leads may create; a lead of several teams (or an admin) picks the team.
  const creatableTeams = await teamsForProjectCreation(user);
  const canCreate = user.role === 'admin' || creatableTeams.length > 0;
  const screenScope = visible === 'all' ? {} : { projectId: { in: visible } };
  const actorSelect = { select: { name: true, githubLogin: true } } as const;
  const screenSelect = { select: { id: true, name: true, screenId: true, projectId: true } } as const;

  const [projects, revisions, reviews] = await Promise.all([
    prisma.project.findMany({
      where: projectWhere(visible),
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { screens: true } },
        screens: { select: { id: true, name: true, screenId: true, status: true } },
      },
    }),
    // Enough raw revisions to fill the feed after grouping: one save of a screen writes a
    // revision per touched item, and those collapse into a single "edited N items" line.
    prisma.specRevision.findMany({
      where: { node: { screen: screenScope } },
      orderBy: { createdAt: 'desc' },
      take: 80,
      select: { id: true, createdAt: true, actorId: true, nodeId: true, actor: actorSelect, node: { select: { screen: screenSelect } } },
    }),
    prisma.reviewEvent.findMany({
      where: { screen: screenScope },
      orderBy: { createdAt: 'desc' },
      take: ACTIVITY_LIMIT,
      select: { id: true, createdAt: true, action: true, via: true, actor: actorSelect, screen: screenSelect },
    }),
  ]);

  // Derived from the rows already in memory -- no extra query, no extra round-trip.
  const totals = projects.reduce(
    (acc, project) => {
      acc.screens += project._count.screens;
      acc.approved += project.screens.filter((screen) => screen.status === 'approved').length;
      return acc;
    },
    { screens: 0, approved: 0 },
  );

  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const awaitingReview = projects.flatMap((project) =>
    project.screens.filter((screen) => screen.status === 'review').map((screen) => ({ ...screen, projectId: project.id })),
  );

  // Consecutive revisions by the same person on the same screen are one sitting of work.
  const edits: Activity[] = [];
  const seen = new Map<string, Set<string>>();
  for (const revision of revisions) {
    const screen = revision.node.screen;
    const last = edits.at(-1);
    if (last && last.screen.id === screen.id && last.key.startsWith(`edit:${revision.actorId}:`)) {
      if (!seen.get(last.key)!.has(revision.nodeId)) {
        seen.get(last.key)!.add(revision.nodeId);
        last.count += 1;
      }
      continue;
    }
    const key = `edit:${revision.actorId}:${revision.id}`;
    seen.set(key, new Set([revision.nodeId]));
    edits.push({ key, at: revision.createdAt, kind: 'edited', actor: revision.actor, screen, count: 1, viaAgent: false });
  }
  const activity = [
    ...edits,
    ...reviews
      .filter((event) => REVIEW_KINDS.has(event.action))
      .map((event): Activity => ({
        key: `review:${event.id}`,
        at: event.createdAt,
        kind: event.action as Activity['kind'],
        actor: event.actor,
        screen: event.screen,
        count: 0,
        viaAgent: event.via === 'agent',
      })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, ACTIVITY_LIMIT);

  // Screens someone worked on lately, most recent first, topped up with any other screens so a
  // fresh install still shows what is in it. Each gets its first design as a thumbnail -- the
  // page is about Figma screens, and a wall of text rows never showed a single one of them.
  const recentIds = [...new Set([...edits, ...reviews.map((event) => ({ screen: event.screen, at: event.createdAt }))]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .map((item) => item.screen.id))];
  const screensById = new Map(projects.flatMap((project) => project.screens.map((screen) => [screen.id, { ...screen, projectId: project.id }])));
  const recentScreens = [...recentIds.filter((id) => screensById.has(id)), ...[...screensById.keys()].filter((id) => !recentIds.includes(id))]
    .slice(0, RECENT_SCREEN_LIMIT)
    .map((id) => screensById.get(id)!);
  const thumbnails = new Map<string, string>();
  if (recentScreens.length > 0) {
    const designs = await prisma.design.findMany({
      where: { screenId: { in: recentScreens.map((screen) => screen.id) } },
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
      select: { screenId: true, backgroundImage: true },
    });
    for (const design of designs) {
      if (!thumbnails.has(design.screenId)) thumbnails.set(design.screenId, withBasePath(design.backgroundImage));
    }
  }
  const statusTag = {
    draft: { label: t('screenStatusDraft'), className: 'tag-neutral' },
    review: { label: t('screenStatusReview'), className: 'tag-warning' },
    approved: { label: t('screenStatusApproved'), className: 'tag-positive' },
  } as Record<string, { label: string; className: string }>;

  const now = new Date();
  const noneShared = projects.length === 0 && user.role !== 'admin';

  const rowLabels = {
    screenCount: t.raw('screenCount'),
    approvedFraction: t.raw('approvedFraction'),
    statusApproved: t.raw('statusApproved'),
    statusReview: t.raw('statusReview'),
    statusDraft: t.raw('statusDraft'),
    noScreensYet: t('noScreensYet'),
    viewScreens: t('viewScreens'),
  };

  const activityKey = {
    edited: 'activityEdited',
    submit: 'activitySubmit',
    approve: 'activityApprove',
    reject: 'activityReject',
    reopen: 'activityReopen',
  } as const;
  const activityDot: Record<Activity['kind'], string> = {
    edited: 'bg-ink-faint',
    submit: 'bg-warning-text',
    approve: 'bg-positive-text',
    reject: 'bg-danger-text',
    reopen: 'bg-accent',
  };

  return (
    <div className="shell relative isolate">
      <FxBackdrop />
      <div className="page-header">
        <div className="animate-blur-in">
          <p className="eyebrow mb-1.5">{eyebrow('projects')}</p>
          <h1 className="text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>
          {/* Inline under the title rather than three big numbers floating at the far edge of
              the header, where they read as a dashboard that never arrived. */}
          <p className="mt-1.5 text-sm text-ink-muted tabular-nums">
            {projects.length} {t('statProjects').toLowerCase()}
            <span aria-hidden className="mx-2 text-ink-faint">·</span>
            {totals.screens} {t('statScreens').toLowerCase()}
            <span aria-hidden className="mx-2 text-ink-faint">·</span>
            {totals.approved} {t('statApproved').toLowerCase()}
          </p>
        </div>

        {/* Admins and team leads only -- createProjectCore is the real gate; this just keeps the
            affordance from being offered. A <details> popover keeps this a Server Component and
            keeps the form out of the content area, where it used to sit as a fake "card". */}
        {canCreate && (
          <details className="group relative">
            <summary className="btn btn-primary list-none [&::-webkit-details-marker]:hidden">
              <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
                <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              {t('newProject')}
            </summary>
            <form
              action={createProject}
              className="absolute right-0 z-30 mt-2 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-pop"
            >
              <input name="name" required autoFocus placeholder={t('newProjectName')} className="input" />
              {(creatableTeams.length > 1 || (user.role === 'admin' && creatableTeams.length > 0)) && (
                <select name="teamId" className="input" aria-label={t('createForTeam')} defaultValue="" required={user.role !== 'admin'}>
                  {user.role === 'admin' ? <option value="">{t('noTeam')}</option> : <option value="" disabled>{t('createForTeam')}</option>}
                  {creatableTeams.map((team) => (
                    <option key={team.id} value={team.id}>{team.name}</option>
                  ))}
                </select>
              )}
              {creatableTeams.length === 1 && user.role !== 'admin' && <input type="hidden" name="teamId" value={creatableTeams[0].id} />}
              <NewProjectLanguagesField />
              <button type="submit" className="btn btn-primary">
                {t('createProject')}
              </button>
            </form>
          </details>
        )}
      </div>

      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]">
        <section>
          {/* A non-admin sees only projects they were granted, so an empty list means "nothing
              shared with you yet", not "no projects exist". */}
          {projects.length === 0 ? (
            <p className="empty-state">{noneShared ? t('noSharedProjects') : canCreate ? t('createProjectHint') : t('noProjects')}</p>
          ) : (
            <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
              {projects.map((project, index) => {
                const counts = project.screens.reduce<Record<string, number>>((acc, screen) => {
                  acc[screen.status] = (acc[screen.status] ?? 0) + 1;
                  return acc;
                }, {});
                const stats: ProjectRowStats = {
                  total: project._count.screens,
                  approved: counts.approved ?? 0,
                  review: counts.review ?? 0,
                  draft: counts.draft ?? 0,
                };

                return (
                  <div key={project.id} {...entranceStyle(index)}>
                    <ProjectRow name={project.name} href={`/projects/${project.id}`} stats={stats} labels={rowLabels} />
                  </div>
                );
              })}
            </div>
          )}

          {recentScreens.length > 0 && (
            <div className="mt-10">
              <h2 className="mb-4 text-sm font-semibold">{t('recentScreens')}</h2>
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {recentScreens.map((screen, index) => {
                  const thumbnail = thumbnails.get(screen.id);
                  const status = statusTag[screen.status] ?? statusTag.draft;
                  return (
                    <li key={screen.id} {...entranceStyle(index + projects.length)}>
                      <Link
                        href={`/projects/${screen.projectId}/screens/${screen.id}/view`}
                        className="card card-interactive group block overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <div className="aspect-[16/10] overflow-hidden border-b border-line bg-surface-2">
                          {thumbnail ? (
                            // A plain <img>: the route is session-authorized and already sends an
                            // ETag, which next/image's optimizer would neither forward nor need.
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={thumbnail}
                              alt=""
                              loading="lazy"
                              className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]"
                            />
                          ) : (
                            <div className="grid h-full place-items-center text-xs text-ink-faint">{t('noDesignYet')}</div>
                          )}
                        </div>
                        <div className="flex items-start justify-between gap-3 p-3.5">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">{screen.name}</p>
                            <p className="mt-0.5 truncate text-xs text-ink-faint">
                              {projectNames.get(screen.projectId)} · <span className="font-mono">{screen.screenId}</span>
                            </p>
                          </div>
                          <span className={`tag ${status.className}`}>{status.label}</span>
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>

        <aside className="flex flex-col gap-8">
          {/* Only when there is something to act on -- an empty "awaiting review" box is a nag. */}
          {awaitingReview.length > 0 && (
            <section>
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                {t('awaitingReview')}
                <span className="tag tag-warning tabular-nums">{awaitingReview.length}</span>
              </h2>
              <ul className="flex flex-col gap-0.5">
                {awaitingReview.slice(0, 6).map((screen) => (
                  <li key={screen.id}>
                    <Link
                      href={`/projects/${screen.projectId}/screens/${screen.id}/view`}
                      className="-mx-2 flex flex-col rounded-md px-2 py-1.5 transition-colors duration-150 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <span className="truncate text-sm font-medium">{screen.name}</span>
                      <span className="truncate text-xs text-ink-faint">
                        {projectNames.get(screen.projectId)} · <span className="font-mono">{screen.screenId}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h2 className="mb-3 text-sm font-semibold">{t('recentActivity')}</h2>
            {activity.length === 0 ? (
              <p className="text-sm leading-relaxed text-ink-muted">{t('noActivity')}</p>
            ) : (
              <ol className="relative flex flex-col">
                {activity.map((item, index) => (
                  <li key={item.key} className="relative flex gap-3 pb-4 last:pb-0">
                    {/* The thread line joins the dots, so the list reads as a timeline. */}
                    {index < activity.length - 1 && <span aria-hidden className="absolute top-3 bottom-0 left-[3px] w-px bg-line" />}
                    <span aria-hidden className={`relative mt-1.5 h-[7px] w-[7px] shrink-0 rounded-full ${activityDot[item.kind]}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">
                        {t(activityKey[item.kind], {
                          actor: item.actor?.githubLogin ?? item.actor?.name ?? t('someone'),
                          count: item.count,
                        })}
                        {item.viaAgent && <span className="text-ink-faint"> {reviewGate('eventViaAgent')}</span>}
                      </p>
                      <Link
                        href={`/projects/${item.screen.projectId}/screens/${item.screen.id}/view`}
                        className="block truncate text-sm text-accent-text hover:underline"
                      >
                        {item.screen.name}
                      </Link>
                      <p className="mt-0.5 truncate text-xs text-ink-faint">
                        {projectNames.get(item.screen.projectId)} ·{' '}
                        <time dateTime={item.at.toISOString()} title={item.at.toISOString()}>
                          {format.relativeTime(item.at, now)}
                        </time>
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
