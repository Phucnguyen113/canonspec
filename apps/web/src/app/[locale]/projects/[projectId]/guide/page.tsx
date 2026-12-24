import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { refKeysIn, resolveForAuthoring, stripMarkdown, type LocMap, type UiLocale } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { recordPageView } from '@/lib/usage/record';
import { loadGuide } from '@/lib/flows/load-guide';
import { loadRefTargets } from '@/lib/spec-graph/load-graph';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { SpecRefProvider } from '@/components/spec-ref-context';
import { SpecMarkdownField } from '@/components/spec-markdown-field';
import { LocPreview } from '@/components/loc-preview';
import { StatusBadge } from '@/components/ui/status-badge';
import { GuideFlowFilter } from '@/components/flows/guide-flow-filter';
import { loadElementPlaces } from '@/lib/reading/element-places';
import { SourcePlaces } from '@/components/source-places';
import { FxBackdrop } from '@/components/fx-backdrop';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
  searchParams: Promise<{ actor?: string }>;
};

/** "Bắt đầu từ đây": the page a new team member opens first. The overview (what the project is
 * for, who uses it), the flows -- narrowed by actor, "which part do you work on?" -- and the
 * screens no flow covers yet, so the reader knows what the flows do not explain. Read-only for
 * everyone; authoring is on /flows. `?actor=` preselects an actor: an `@actor` ref links here. */
export default async function GuidePage({ params, searchParams }: Props) {
  const { locale, projectId } = await params;
  const { actor: actorParam } = await searchParams;
  setRequestLocale(locale);
  const { access } = await requireProjectPage(projectId);
  await recordPageView('project-guide', { projectId });

  const data = await loadGuide(projectId);
  if (!data) notFound();
  const t = await getTranslations('Guide');
  const eyebrow = await getTranslations('Eyebrow');
  const ts = await getTranslations('SharedSpec');
  const { project, overview, flows } = data;
  const sources = overview ? await loadElementPlaces(projectId, { overviewId: overview.id }) : {};
  const canEdit = access.roles.has('editor');
  const contentLanguage = project.languages.includes(locale) ? locale : project.primaryLanguage;
  const refKeys = refKeysIn(overview ? [overview.body] : []);
  const refTargets = await loadRefTargets(projectId, refKeys, contentLanguage);
  const locPreviewLabels = { fallbackNote: ts.raw('fallbackNote') as string, empty: ts('emptyText') };

  const plain = (loc: LocMap) => {
    const r = resolveForAuthoring(loc, contentLanguage, project.primaryLanguage);
    return r.kind === 'empty' ? '' : stripMarkdown(r.text);
  };
  const actors = (overview?.actors ?? []).map((a) => ({ id: a.id, label: plain(a.name) }));
  const actorLabel = new Map(actors.map((a) => [a.id, a.label]));
  // Same badge as the flow reader and the screen list; approved needs no mark on a reading page.
  const statusBadge = (status: string) => (status === 'approved' ? null : <StatusBadge status={status} />);
  const overviewWritten = overview ? resolveForAuthoring(overview.body, contentLanguage, project.primaryLanguage) : null;

  return (
    <div className="shell relative isolate">
      <FxBackdrop />
      <SpecRefProvider surface="view"
        projectId={projectId}
        locale={locale as UiLocale}
        languages={project.languages}
        primaryLanguage={project.primaryLanguage}
        initialTargets={refTargets}
        resolvedKeys={refKeys}
      >
        <ProjectBreadcrumbs projectId={projectId} current={t('title')} />
        <div className="page-header">
          <div className="animate-blur-in">
            <p className="eyebrow mb-1.5">{eyebrow('guide')}</p>
            <h1 className="text-xl font-extrabold sm:text-2xl">
              {t('title')} <span className="font-normal text-ink-faint">&mdash; {project.name}</span>
            </h1>
          </div>
        </div>

        {!overview && flows.length === 0 ? (
          <div className="empty-state mb-8 flex flex-col items-center gap-3">
            <p className="max-w-prose">{t('emptyIntro')}</p>
            {canEdit && (
              <Link className="btn btn-sm btn-primary" href={`/projects/${projectId}/flows`}>
                {t('startWriting')}
              </Link>
            )}
          </div>
        ) : (
          <>
            <section className="mb-10 flex flex-col gap-3">
              <h2 className="flex items-center gap-2 text-lg font-semibold">
                {t('overview')}
                {overview && statusBadge(overview.status)}
                {overviewWritten?.kind === 'fallback' && <span className="tag tag-warning">{t('untranslated')}</span>}
              </h2>
              {overview && <SourcePlaces files={sources[overview.id]} />}
              {overview && overviewWritten?.kind !== 'empty' ? (
                <SpecMarkdownField
                  readOnly
                  languages={project.languages}
                  primaryLanguage={project.primaryLanguage}
                  initialLanguage={overviewWritten?.kind === 'fallback' ? project.primaryLanguage : contentLanguage}
                  value={overview.body}
                />
              ) : (
                <p className="text-sm text-ink-muted">{t('noOverview')}</p>
              )}
            </section>

            <section className="mb-10 flex flex-col gap-3">
              <h2 className="text-lg font-semibold">{t('flows')}</h2>
              {flows.length === 0 ? (
                <p className="text-sm text-ink-muted">{t('noFlows')}</p>
              ) : (
                <GuideFlowFilter
                  key={actorParam ?? ''}
                  actors={actors}
                  initialActorId={actorParam ?? null}
                  labels={{ whichPart: t('whichPart'), allActors: t('allActors'), noMatch: t('noMatch') }}
                  flows={flows.map((flow) => ({
                    id: flow.id,
                    actorIds: flow.actorIds,
                    card: (
                      <Link href={`/projects/${projectId}/flows/${flow.id}`} className="card card-interactive flex h-full flex-col gap-2 p-4">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-ink-muted">{flow.code}</span>
                          <span className="font-semibold text-ink">{plain(flow.name)}</span>
                          {statusBadge(flow.status)}
                        </span>
                        <LocPreview
                          loc={flow.purpose}
                          language={contentLanguage}
                          primaryLanguage={project.primaryLanguage}
                          labels={locPreviewLabels}
                          className="line-clamp-2 text-sm text-ink-muted"
                        />
                        <span className="mt-auto flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                          {flow.actorIds
                            .filter((id) => actorLabel.has(id))
                            .map((id) => (
                              <span key={id} className="tag tag-accent">
                                {actorLabel.get(id)}
                              </span>
                            ))}
                          <span>{t('steps', { count: flow.stepCount })}</span>
                        </span>
                      </Link>
                    ),
                  }))}
                />
              )}
            </section>
          </>
        )}

        {data.screensWithoutFlow.length > 0 && (
          <details className="card p-4">
            <summary className="cursor-pointer text-sm font-semibold">{t('screensWithoutFlow', { count: data.screensWithoutFlow.length })}</summary>
            <ul className="mt-3 flex flex-col gap-1.5 text-sm">
              {data.screensWithoutFlow.map((s) => (
                <li key={s.id} className="flex items-baseline gap-2">
                  <span className="font-mono text-xs text-ink-muted">{s.screenId}</span>
                  <Link className="link" href={`/projects/${projectId}/screens/${s.id}/view`}>
                    {s.name}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        )}
      </SpecRefProvider>
    </div>
  );
}
