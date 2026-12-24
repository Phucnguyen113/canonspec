import { notFound } from 'next/navigation';
import { localModeEnabled } from '@/lib/local-mode-core';
import { ScreenTabs } from '@/components/screen-tabs';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { buildBundle } from '@/lib/build-bundle';
import { toReviewEventDTO } from '@/lib/review-dto';
import { buildReviewGateLabels } from '@/lib/review-gate-labels';
import { loadSubmitReadiness } from '@/lib/spec-write/submit-readiness';
import { countBrokenRefsOnScreen, loadProjectSpecGraph } from '@/lib/spec-graph/load-graph';
import { ChangeRequestBanner, changeRequestPath } from '@/components/change-request-banner';
import { changeRequestAnnotation, changeRequestsForTarget } from '@/lib/change-request/read';
import { ChangeRequestHistory } from '@/components/change-request-history';
import { ViewerMount } from '@/components/viewer-mount';
import { parseReadParams } from '@/lib/reading/read-params';
import { ReviewGatePanel } from '@/components/review-gate-panel';
import { DesignChangesBanner } from '@/components/design-changes-banner';
import { refTargetPath, type UiLocale } from '@canonspec/shared';
import { withBasePath } from '@/lib/base-path';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { loadScreenFlows } from '@/lib/flows/screen-flows';
import { ScreenFlowNav, ScreenFlowsPanel, type ScreenFlowsLabels } from '@/components/flows/screen-flows-panel';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string }>;
  searchParams: Promise<{ item?: string; flow?: string; step?: string; mode?: string; filter?: string }>;
};

export default async function ViewScreenPage({ params, searchParams }: Props) {
  const { locale, projectId, screenId } = await params;
  const { item: initialNodeId, flow: focusFlowId, step: focusStepId, mode, filter } = await searchParams;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { access } = await requireProjectPage(projectId);
  await recordPageView('screen-view', { projectId, screenId });
  const t = await getTranslations('ViewPage');
  const reviewGateT = await getTranslations('ReviewGate');

  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    select: {
      id: true,
      projectId: true,
      name: true,
      status: true,
      project: { select: { languages: true, primaryLanguage: true } },
      reviewEvents: { orderBy: { createdAt: 'desc' }, include: { actor: { select: { name: true, githubLogin: true } } } },
    },
  });
  if (!screen || screen.projectId !== projectId) {
    notFound();
  }

  const loaded = await loadProjectSpecGraph(projectId);
  const refs = loaded
    ? {
        graph: loaded.graph,
        languages: loaded.input.languages,
        audience: 'team' as const,
        hrefFor: (target: Parameters<typeof refTargetPath>[0]) =>
          withBasePath(refTargetPath(target, { projectId, locale: locale as UiLocale, surface: 'view' })),
      }
    : undefined;
  // A screen with no design still has a bundle: its business logic, with `designs: []`.
  const bundle = await buildBundle(screenId, { lang: locale as UiLocale, mode: 'explore', refs, reading: 'view' });
  const crAnnotation = await changeRequestAnnotation(prisma, { kind: 'screen', targetId: screen.id });
  const crHistory = await changeRequestsForTarget('screen', screen.id);
  const crHref = crAnnotation ? changeRequestPath(projectId, crAnnotation.code) : undefined;
  const submitReadiness = await loadSubmitReadiness(screen.id);
  const brokenRefCount = await countBrokenRefsOnScreen(screen.id);
  // `?flow=&step=` comes from the flow reader: which flow the reader is walking, and which
  // occurrence of this screen. Unknown or foreign values just mean no prev/next bar.
  const screenFlows = await loadScreenFlows(screen.id, { flowId: focusFlowId, stepId: focusStepId });
  const flowsT = await getTranslations('ScreenFlows');
  const screenFlowsLabels: ScreenFlowsLabels = {
    title: flowsT('title'),
    none: flowsT('none'),
    position: flowsT.raw('position') as string,
    prev: flowsT('prev'),
    next: flowsT('next'),
    stepOf: flowsT.raw('stepOf') as string,
  };
  const { languages: projectLanguages, primaryLanguage } = screen.project;
  const contentLanguage = projectLanguages.includes(locale) ? locale : primaryLanguage;

  return (
    <div className="shell-wide">
      <ProjectBreadcrumbs projectId={projectId} screen={{ name: screen.name }} current={t('title')} />
      <ScreenTabs projectId={projectId} screenId={screenId} canEdit={access.roles.has('editor')} active={'view'} />

      {/* `.page-header` / `.page-actions` rather than a hand-rolled `flex justify-between`:
          the old row had no `flex-wrap` and pinned `shrink-0` on the action cluster, so at
          390px the four links ran straight off the side and took the whole document with
          them — a 536px scroll width inside a 390px viewport. */}
      <div className="page-header">
        <h1 className="text-xl font-extrabold sm:text-2xl">
          {t('title')} <span className="font-normal text-ink-faint">&mdash; {screen.name}</span>
        </h1>
        <div className="page-actions">
          <Link href={`/projects/${projectId}/screens/${screenId}/edit`} className="link text-sm">
            {t('editAction')}
          </Link>
          <Link href={`/projects/${projectId}/screens/${screenId}/import`} className="link text-sm">
            {t('designsAction')}
          </Link>
          <Link href={`/projects/${projectId}/screens/${screenId}/curate`} className="link text-sm">
            {t('goToCurate')}
          </Link>
          <Link href={`/projects/${projectId}/screens/${screenId}/export`} className="link text-sm">
            {t('exportAction')}
          </Link>
          {bundle.reading?.source && (
            <Link href={`/projects/${projectId}/source`} className="link text-sm">
              {t('sourceAction')}
            </Link>
          )}
        </div>
      </div>

      {crAnnotation && crHref && <ChangeRequestBanner annotation={crAnnotation} href={crHref} />}

      {screenFlows.focused && (
        <ScreenFlowNav
          focused={screenFlows.focused}
          projectId={projectId}
          language={contentLanguage}
          primaryLanguage={primaryLanguage}
          labels={screenFlowsLabels}
        />
      )}

      <div className="mb-6">
        <ReviewGatePanel
          screenId={screen.id}
          projectRoles={[...access.roles]}
          initialStatus={screen.status}
          initialEvents={screen.reviewEvents.map(toReviewEventDTO)}
          labels={buildReviewGateLabels(reviewGateT)}
          submitReadiness={submitReadiness}
          brokenRefCount={brokenRefCount}
          changeRequestHref={crHref}
          reopenNote={localModeEnabled() ? 'optional' : 'required'}
        />
        {screen.status === 'review' && (
          <div className="mt-3">
            <DesignChangesBanner projectId={projectId} screenId={screen.id} locale={locale} />
          </div>
        )}
      </div>

      <ScreenFlowsPanel
        entries={screenFlows.entries}
        projectId={projectId}
        language={contentLanguage}
        primaryLanguage={primaryLanguage}
        labels={screenFlowsLabels}
      />

      <ViewerMount bundle={bundle} initialNodeId={initialNodeId} {...parseReadParams({ mode, filter })} />

      <ChangeRequestHistory rows={crHistory} projectId={projectId} locale={locale} />
    </div>
  );
}
