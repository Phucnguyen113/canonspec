import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { screenCompleteness, sumCompleteness, translationCoverage, type LocMap } from '@canonspec/shared';
import { findDuplicateSpecs } from '@/lib/shared-spec/find-duplicates';
import { ProgressBar, ScreenList } from '@/components/screen-list';
import type { ScreenListRow } from '@/lib/screen-list-filter';
import { withBasePath } from '@/lib/base-path';
import { ProjectRealtime } from '@/components/realtime/project-realtime';
import { recordPageView } from '@/lib/usage/record';
import { FxBackdrop } from '@/components/fx-backdrop';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
};

export default async function ScreensPage({ params }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { user, access } = await requireProjectPage(projectId);
  await recordPageView('project-detail', { projectId });

  const t = await getTranslations('ScreensPage');

  const eyebrow = await getTranslations('Eyebrow');

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      screens: {
        orderBy: { screenId: 'asc' },
        include: {
          _count: { select: { nodes: true, designs: true } },
          designs: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }], take: 1, select: { backgroundImage: true } },
          // Completeness only looks at included items (validation session 1's "excluded
          // items never count") -- filtering here, not client-side, keeps the query itself
          // the source of truth for the denominator.
          nodes: {
            where: { include: true },
            select: { id: true, itemName: true, sectionId: true, anchorStatus: true, specScope: true, spec: { select: { logic: true } } },
          },
        },
      },
    },
  });

  if (!project) {
    notFound();
  }

  // Plain names, not links: /teams/[id] is a 404 for anyone outside the team.
  const teamNames = (
    await prisma.projectTeamGrant.findMany({ where: { projectId: project.id }, orderBy: { team: { name: 'asc' } }, select: { team: { select: { name: true } } } })
  ).map((g) => g.team.name);

  // The one thing on this page that still says "there is shared-spec work waiting", now that the
  // duplicate panel itself lives on its own route. Counting the groups rather than the shared
  // specs is deliberate: a total is a static fact nobody acts on, while a pending group is a
  // task. Skipped entirely for reviewers, who cannot act on it and never see the section it
  // points at -- which also means they never pay for the scan.
  const duplicateGroupCount =
    !access.roles.has('editor') ? 0 : (await findDuplicateSpecs(project.id)).contentGroups.length;

  // "New to the project? Start here": only once there is something to start from. Two counts,
  // run together -- an overview row or any flow is enough.
  const [overviewCount, flowCount] = await Promise.all([
    prisma.projectOverview.count({ where: { projectId: project.id } }),
    prisma.flow.count({ where: { projectId: project.id } }),
  ]);
  const hasGuide = overviewCount + flowCount > 0;

  // The source page has something to show once the spec folder was imported.
  const hasSync = (await prisma.sourceSync.findFirst({ where: { projectId: project.id }, select: { id: true } })) !== null;

  // Two pure functions, called side by side rather than one returning both (packages/shared:
  // completeness.ts and translation-coverage.ts). They answer different questions -- has this
  // been written, and has it been translated -- and the authoring board's per-item badge calls
  // the same pair, so no two surfaces can disagree about either.
  const toCompletenessInput = (n: (typeof project.screens)[number]['nodes'][number]) => ({
    node: { id: n.id, itemName: n.itemName as unknown as LocMap, sectionId: n.sectionId, anchorStatus: n.anchorStatus, specScope: n.specScope },
    spec: n.spec ? { logic: n.spec.logic as unknown as LocMap } : null,
  });

  const screenStats = project.screens.map((screen) => {
    const inputs = screen.nodes.map(toCompletenessInput);
    return {
      screen,
      // A screen with no design (code-first) has nothing to anchor to: no anchor is owed there.
      stats: screenCompleteness(inputs, project.primaryLanguage, { anchorsRequired: screen._count.designs > 0 }),
      coverage: translationCoverage(inputs, project.languages, project.primaryLanguage),
    };
  });
  const rollup = sumCompleteness(screenStats.map((s) => s.stats));

  // Flat projection for the client boundary: the `nodes` loaded above have already done their
  // job here (completeness), and shipping them to the browser would serialize thousands of rows
  // nothing on the client reads.
  // Q&A per screen: open = waiting for the client, answered = waiting for the team to act on it.
  const questionCounts = await prisma.question.groupBy({ by: ['screenId', 'status'], where: { projectId: project.id, status: { in: ['open', 'answered'] } }, _count: { _all: true } });
  const failing = await prisma.acceptanceCriterion.groupBy({ by: ['screenId'], where: { screen: { projectId: project.id }, lastResult: 'ng' }, _count: { _all: true } });
  const failingByScreen = new Map(failing.map((g) => [g.screenId, g._count._all]));
  const questionCount = (screenId: string, status: string) => questionCounts.find((g) => g.screenId === screenId && g.status === status)?._count._all ?? 0;
  const rows: ScreenListRow[] = screenStats.map(({ screen, stats, coverage }) => ({
    id: screen.id,
    screenId: screen.screenId,
    name: screen.name,
    status: screen.status,
    designCount: screen._count.designs,
    nodeCount: screen._count.nodes,
    thumbnail: screen.designs[0] ? withBasePath(screen.designs[0].backgroundImage) : null,
    stats,
    coverage,
    openQuestions: questionCount(screen.id, 'open'),
    answeredQuestions: questionCount(screen.id, 'answered'),
    failingTests: failingByScreen.get(screen.id) ?? 0,
  }));

  const canEdit = access.roles.has('editor');

  return (
    <div className="shell relative isolate">
      <FxBackdrop />
      {/* Type scale steps down on a phone. `text-3xl` is 30px: a project name of any real
          length takes three lines of it at 390px and pushes the screen list below the fold
          before the reader has seen a single screen. Shared specs, export and settings are in
          the sidebar under this project; the header keeps only the one action that starts work. */}
      <div className="page-header">
        <div className="animate-blur-in min-w-0">
          <p className="eyebrow mb-1.5">{eyebrow('screens')}</p>
          <h1 className="text-2xl font-extrabold sm:text-3xl">{project.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink-muted">
            <span>{t('screensCount', { count: project.screens.length })}</span>
            {/* Labelled as the project total, so it keeps counting the whole project even while
                the list below is filtered -- the filtered subset gets its own "showing X of Y". */}
            {rollup.totalItems > 0 && (
              <span className="flex items-center gap-2">
                <span aria-hidden className="hidden text-ink-faint sm:inline">·</span>
                <ProgressBar percent={rollup.percentComplete} />
                <span className="tabular-nums">{t('itemsComplete', { complete: rollup.completeItems, total: rollup.totalItems })}</span>
                <span className="text-ink-faint tabular-nums">({rollup.percentComplete}%)</span>
              </span>
            )}
            {teamNames.length > 0 && (
              <span className="flex flex-wrap items-center gap-1.5">
                <span aria-hidden className="hidden text-ink-faint sm:inline">·</span>
                {t('teamsLabel')}
                {teamNames.map((name) => (
                  <span key={name} className="tag tag-neutral">
                    {name}
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>
        <div className="page-actions">
          {hasSync && (
            <Link href={`/projects/${project.id}/source`} className="btn btn-outline">
              {t('sourceLink')}
            </Link>
          )}
          {/* Only shown with the project editor role -- createScreen authorizes per project itself. */}
          {canEdit && (
            <Link href={`/projects/${project.id}/screens/new`} className="btn btn-primary">
              <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
                <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              {t('newScreen')}
            </Link>
          )}
        </div>
      </div>

      {/* The one thing on this page that says "there is shared-spec work waiting". A task, so it
          gets a notice with an action -- it used to be a badge glued onto a header link. Absent
          when there is nothing to do: a "0" is a permanent nag that never means anything. */}
      {hasGuide && (
        <div className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-line bg-accent-soft px-4 py-3 text-sm">
          <Link className="link" href={`/projects/${project.id}/guide`}>
            {t('guideBanner')}
          </Link>
        </div>
      )}

      {duplicateGroupCount > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-warning-soft px-4 py-3 text-sm">
          <span className="text-ink">{t('duplicatesNotice', { count: duplicateGroupCount })}</span>
          <Link href={`/projects/${project.id}/shared-specs`} className="link text-sm">
            {t('duplicatesAction')}{' '}&rarr;
          </Link>
        </div>
      )}

      {project.screens.length === 0 ? (
        <p className="empty-state">{t('noScreens')}</p>
      ) : (
        <ProjectRealtime projectId={project.id} selfUserId={user.id}>
          <ScreenList projectId={project.id} rows={rows} canEdit={canEdit} />
        </ProjectRealtime>
      )}
    </div>
  );
}
