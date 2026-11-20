import { notFound } from 'next/navigation';
import { localModeEnabled } from '@/lib/local-mode-core';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { UiLocale } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { SpecRefProvider } from '@/components/spec-ref-context';
import { ChangeRequestBanner, changeRequestPath } from '@/components/change-request-banner';
import { changeRequestAnnotation } from '@/lib/change-request/read';
import { prisma } from '@/lib/prisma';
import { FlowEditor } from '@/components/flows/flow-editor';
import { FlowReview } from '@/components/flows/flow-review';
import { loadFlowPage } from '@/lib/flows/load-flow';
import { buildReviewGateLabels } from '@/lib/review-gate-labels';
import { formatMessage } from '@/lib/format-message';

type Props = { params: Promise<{ locale: string; projectId: string; flowId: string }> };

const LABEL_KEYS = [
  'name', 'purpose', 'saveHeader', 'steps', 'addStep', 'addStepScreen', 'addStepScreenHint', 'addStepExternal', 'addStepExternalHint', 'externalTitle', 'pickScreen', 'pickDesign', 'anyDesign', 'searchScreen',
  'actor', 'actorCaption', 'noActor', 'note', 'saveStep', 'deleteStep', 'deleteStepConfirm', 'retarget', 'broken', 'external', 'stepN', 'moveUp', 'moveDown', 'add', 'cancel',
  'noScreens', 'loading', 'emptySteps', 'lockedHint',
] as const;

export default async function FlowEditPage({ params }: Props) {
  const { locale, projectId, flowId } = await params;
  setRequestLocale(locale);
  const { access } = await requireProjectPage(projectId);
  await recordPageView('flow-edit', { projectId });

  const data = await loadFlowPage(projectId, flowId);
  if (!data) notFound();
  const crAnnotation = await changeRequestAnnotation(prisma, { kind: 'flow', targetId: data.flow.id });
  const crHref = crAnnotation ? changeRequestPath(projectId, crAnnotation.code) : undefined;
  const t = await getTranslations('FlowEditor');
  const nav = await getTranslations('Nav');
  const reviewT = await getTranslations('ReviewGate');
  const labels = Object.fromEntries(LABEL_KEYS.map((k) => [k, t.raw(k) as string]));
  const r = data.readiness;
  // Spec §6: the needs-ack confirm names what is being acknowledged, not just how many. Same
  // rule as assessFlowSubmitReadiness: broken steps, and each distinct non-approved screen once.
  const brokenSteps = data.flow.steps.flatMap((s, i) => (s.kind === 'broken' ? [{ id: s.id, n: i + 1, label: s.targetLabel }] : []));
  const unapprovedScreens = [
    ...new Map(data.flow.steps.flatMap((s) => (s.kind === 'screen' && s.screen && s.screen.status !== 'approved' ? [[s.screen.id, s.screen] as const] : []))).values(),
  ];
  const needsAckDetails =
    brokenSteps.length > 0 || unapprovedScreens.length > 0 ? (
      <div className="flex flex-col gap-2">
        {brokenSteps.length > 0 && (
          <div>
            <p className="font-medium">{reviewT('flowNeedsAckBrokenList')}</p>
            <ul className="list-disc pl-5">
              {brokenSteps.map((b) => (
                <li key={b.id}>
                  {formatMessage(labels.stepN, { n: b.n })}: {b.label ?? labels.broken}
                </li>
              ))}
            </ul>
          </div>
        )}
        {unapprovedScreens.length > 0 && (
          <div>
            <p className="font-medium">{reviewT('flowNeedsAckUnapprovedList')}</p>
            <ul className="list-disc pl-5">
              {unapprovedScreens.map((screen) => (
                <li key={screen.id}>
                  <Link className="link" href={`/projects/${projectId}/screens/${screen.id}/view`}>
                    <span className="font-mono">{screen.screenId}</span> {screen.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    ) : undefined;

  return (
    <div className="shell">
      <SpecRefProvider surface="view" projectId={projectId} locale={locale as UiLocale} languages={data.project.languages} primaryLanguage={data.project.primaryLanguage} initialTargets={{}} resolvedKeys={[]}>
        <ProjectBreadcrumbs projectId={projectId} current={`${nav('flows')} / ${data.flow.code}`} />
        <div className="page-header">
          <h1 className="font-mono text-2xl font-extrabold sm:text-3xl">{data.flow.code}</h1>
          <div className="page-actions">
            <Link className="btn btn-sm btn-ghost" href={`/projects/${projectId}/flows`}>
              {t('backToFlows')}
            </Link>
            <Link className="btn btn-sm btn-outline" href={`/projects/${projectId}/flows/${flowId}`}>
              {t('viewFlow')}
            </Link>
          </div>
        </div>
        {crAnnotation && crHref && <ChangeRequestBanner annotation={crAnnotation} href={crHref} />}
        <div className="mb-6">
          <FlowReview
            flowId={flowId}
            projectRoles={[...access.roles]}
            initialStatus={data.flow.status}
            initialEvents={data.events}
            labels={buildReviewGateLabels(reviewT)}
            verdict={r?.verdict ?? 'blocked'}
            needsAckText={formatMessage(reviewT.raw('flowNeedsAck') as string, { broken: r?.brokenSteps ?? 0, unapproved: r?.unapprovedScreens ?? 0 })}
            needsAckDetails={needsAckDetails}
            blockedText={reviewT('flowBlocked')}
            ackLabel={reviewT('narrativeAckLabel')}
            blockedError={reviewT('narrativeErrorBlocked')}
            changeRequestHref={crHref}
            reopenNote={localModeEnabled() ? 'optional' : 'required'}
          />
        </div>
        <FlowEditor projectId={projectId} data={data} canEdit={access.roles.has('editor')} labels={labels} />
      </SpecRefProvider>
    </div>
  );
}
