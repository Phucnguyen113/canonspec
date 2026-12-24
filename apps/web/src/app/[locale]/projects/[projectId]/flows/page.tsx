import { notFound } from 'next/navigation';
import { localModeEnabled } from '@/lib/local-mode-core';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { UiLocale } from '@canonspec/shared';
import { requireProjectPage } from '@/lib/project-access';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { SpecRefProvider } from '@/components/spec-ref-context';
import { ChangeRequestBanner, changeRequestPath } from '@/components/change-request-banner';
import { changeRequestAnnotation } from '@/lib/change-request/read';
import { prisma } from '@/lib/prisma';
import { OverviewReview } from '@/components/flows/overview-review';
import { OverviewEditor } from '@/components/flows/overview-editor';
import { FlowList } from '@/components/flows/flow-list';
import { loadFlowsPage } from '@/lib/flows/load-flows-page';
import { loadElementPlaces } from '@/lib/reading/element-places';
import { SourcePlaces } from '@/components/source-places';
import { buildReviewGateLabels } from '@/lib/review-gate-labels';

type Props = { params: Promise<{ locale: string; projectId: string }> };

const LABEL_KEYS = [
  'tabOverview', 'overviewBody', 'overviewTemplate', 'overviewCreate', 'overviewEmpty', 'actors', 'actorsCaption', 'actorName', 'actorDescription', 'actorAdd', 'actorDelete', 'actorInUse',
  'save', 'moveUp', 'moveDown', 'newFlow', 'newFlowName', 'create', 'emptyFlows', 'colCode', 'colName', 'colSteps', 'colStatus', 'colComplete', 'colCoverage',
  'edit', 'view', 'delete', 'deleteConfirm', 'lockedHint',
] as const;

export default async function FlowsPage({ params }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);
  const { access } = await requireProjectPage(projectId);
  await recordPageView('project-flows', { projectId });

  const data = await loadFlowsPage(projectId);
  if (!data) notFound();
  const crAnnotation = data.overview ? await changeRequestAnnotation(prisma, { kind: 'overview', targetId: data.overview.id }) : undefined;
  const crHref = crAnnotation ? changeRequestPath(projectId, crAnnotation.code) : undefined;
  const sources = await loadElementPlaces(projectId, { OR: [{ overviewId: { not: null } }, { actorId: { not: null } }, { flowId: { not: null } }] });
  const t = await getTranslations('FlowsPage');
  const eyebrow = await getTranslations('Eyebrow');
  const nav = await getTranslations('Nav');
  const reviewT = await getTranslations('ReviewGate');
  const ts = await getTranslations('SharedSpec');
  const canEdit = access.roles.has('editor');
  const labels = Object.fromEntries(LABEL_KEYS.map((k) => [k, t.raw(k) as string]));
  const locPreviewLabels = { fallbackNote: ts.raw('fallbackNote') as string, empty: ts('emptyText') };
  const contentLanguage = data.project.languages.includes(locale) ? locale : data.project.primaryLanguage;

  return (
    <div className="shell">
      <SpecRefProvider surface="view" projectId={projectId} locale={locale as UiLocale} languages={data.project.languages} primaryLanguage={data.project.primaryLanguage} initialTargets={{}} resolvedKeys={[]}>
        <ProjectBreadcrumbs projectId={projectId} current={nav('flows')} />
        <div className="page-header">
          <div>
            <p className="eyebrow mb-1.5">{eyebrow('flows')}</p>
            <h1 className="text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>
          </div>
        </div>
        <section className="mb-10 flex flex-col gap-4">
          <h2 className="section-head">{t('tabOverview')}</h2>
          {data.overview && <SourcePlaces files={sources[data.overview.id]} />}
          {crAnnotation && crHref && <ChangeRequestBanner annotation={crAnnotation} href={crHref} />}
          {data.overview && (
            <OverviewReview
              projectId={projectId}
              projectRoles={[...access.roles]}
              initialStatus={data.overview.status}
              initialEvents={data.overviewEvents}
              labels={buildReviewGateLabels(reviewT)}
              verdict={data.overviewReadiness?.verdict ?? 'blocked'}
              blockedText={reviewT('overviewBlocked')}
              ackLabel={reviewT('narrativeAckLabel')}
              blockedError={reviewT('narrativeErrorBlocked')}
              changeRequestHref={crHref}
              reopenNote={localModeEnabled() ? 'optional' : 'required'}
            />
          )}
          <OverviewEditor projectId={projectId} languages={data.project.languages} primaryLanguage={data.project.primaryLanguage} initial={data.overview} canEdit={canEdit} labels={labels} sources={sources} />
        </section>
        <section className="flex flex-col gap-4">
          <h2 className="section-head">{t('tabFlows')}</h2>
          <FlowList projectId={projectId} rows={data.flows} primaryLanguage={data.project.primaryLanguage} uiLanguage={contentLanguage} canEdit={canEdit} labels={labels} locPreviewLabels={locPreviewLabels} sources={sources} />
        </section>
      </SpecRefProvider>
    </div>
  );
}
