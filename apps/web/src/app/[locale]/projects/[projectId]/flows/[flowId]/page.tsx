import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { refKeysIn, resolveForAuthoring, stripMarkdown, type UiLocale } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { recordPageView } from '@/lib/usage/record';
import { loadFlowPage } from '@/lib/flows/load-flow';
import { loadRefTargets } from '@/lib/spec-graph/load-graph';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { SpecRefProvider } from '@/components/spec-ref-context';
import { SpecMarkdownField } from '@/components/spec-markdown-field';
import { SpecBacklinks } from '@/components/spec-backlinks';
import { ChangeRequestBanner, changeRequestPath } from '@/components/change-request-banner';
import { ChangeRequestHistory } from '@/components/change-request-history';
import { changeRequestAnnotation, changeRequestsForTarget } from '@/lib/change-request/read';
import { loadElementPlaces } from '@/lib/reading/element-places';
import { SourcePlaces } from '@/components/source-places';
import { prisma } from '@/lib/prisma';
import { StatusBadge } from '@/components/ui/status-badge';
import { FlowTimeline } from '@/components/flows/flow-timeline';

type Props = { params: Promise<{ locale: string; projectId: string; flowId: string }> };

/** The reader's view of one flow: purpose, then the steps as a timeline, then who points at it.
 * Open to everyone with access to the project; editing lives at `./edit`. */
export default async function FlowViewPage({ params }: Props) {
  const { locale, projectId, flowId } = await params;
  setRequestLocale(locale);
  const { access } = await requireProjectPage(projectId);
  await recordPageView('flow-view', { projectId });

  const data = await loadFlowPage(projectId, flowId);
  if (!data) notFound();
  const t = await getTranslations('Guide');
  const nav = await getTranslations('Nav');
  const { project, flow } = data;
  const crAnnotation = await changeRequestAnnotation(prisma, { kind: 'flow', targetId: flow.id });
  const sources = await loadElementPlaces(projectId, { flowId: flow.id });
  const crHistory = await changeRequestsForTarget('flow', flow.id);
  const crHref = crAnnotation ? changeRequestPath(projectId, crAnnotation.code) : undefined;
  const contentLanguage = project.languages.includes(locale) ? locale : project.primaryLanguage;
  const refKeys = refKeysIn([flow.purpose, ...flow.steps.map((s) => s.note)]);
  const refTargets = await loadRefTargets(projectId, refKeys, contentLanguage);

  const name = resolveForAuthoring(flow.name, contentLanguage, project.primaryLanguage);
  const purpose = resolveForAuthoring(flow.purpose, contentLanguage, project.primaryLanguage);

  return (
    <div className="shell">
      <SpecRefProvider surface="view"
        projectId={projectId}
        locale={locale as UiLocale}
        languages={project.languages}
        primaryLanguage={project.primaryLanguage}
        initialTargets={refTargets}
        resolvedKeys={refKeys}
      >
        <ProjectBreadcrumbs projectId={projectId} current={`${nav('flows')} / ${flow.code}`} />
        <div className="page-header">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-extrabold sm:text-2xl">
            <span className="font-mono text-ink-muted">{flow.code}</span>
            <span>{name.kind === 'empty' ? '' : stripMarkdown(name.text)}</span>
            {name.kind === 'fallback' && <span className="tag tag-warning">{t('untranslated')}</span>}
            <StatusBadge status={flow.status} />
          </h1>
          <div className="page-actions">
            <Link className="btn btn-sm btn-ghost" href={`/projects/${projectId}/guide`}>
              {t('title')}
            </Link>
            {access.roles.has('editor') && (
              <Link className="btn btn-sm btn-outline" href={`/projects/${projectId}/flows/${flowId}/edit`}>
                {t('editFlow')}
              </Link>
            )}
          </div>
        </div>

        <SourcePlaces files={sources[flow.id]} className="mb-6" />

        {crAnnotation && crHref && <ChangeRequestBanner annotation={crAnnotation} href={crHref} />}

        {purpose.kind !== 'empty' && (
          <section className="mb-8 flex flex-col gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              {t('purpose')}
              {purpose.kind === 'fallback' && <span className="tag tag-warning">{t('untranslated')}</span>}
            </h2>
            <SpecMarkdownField
              readOnly
              languages={project.languages}
              primaryLanguage={project.primaryLanguage}
              initialLanguage={purpose.kind === 'fallback' ? project.primaryLanguage : contentLanguage}
              value={flow.purpose}
            />
          </section>
        )}

        <section className="mb-8">
          {flow.steps.length === 0 && <p className="empty-state">{t('noSteps')}</p>}
          <FlowTimeline
            projectId={projectId}
            flowId={flowId}
            steps={flow.steps}
            actorsById={new Map(data.actors.map((a) => [a.id, a]))}
            language={contentLanguage}
            primaryLanguage={project.primaryLanguage}
            languages={project.languages}
            labels={{ stepN: t.raw('stepN') as string, external: t('external'), broken: t('broken'), untranslated: t('untranslated') }}
          />
        </section>

        <SpecBacklinks refKey={`flow:${flowId}`} />

        <ChangeRequestHistory rows={crHistory} projectId={projectId} locale={locale} />
      </SpecRefProvider>
    </div>
  );
}
