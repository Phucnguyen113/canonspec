import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { preflightProjectExport } from '@/lib/export/build-project-zip';
import { withBasePath } from '@/lib/base-path';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
};

function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}

export default async function ProjectExportPage({ params }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  await requireProjectPage(projectId);
  await recordPageView('project-export', { projectId });
  const t = await getTranslations('ProjectExportPage');
  const nav = await getTranslations('Nav');
  const tExport = await getTranslations('ExportPage');

  // Deliberately not building the bundle here the way the single-screen export page does to
  // show a size: on a thirty-screen project that would build everything twice, once for the
  // preview and once for the download.
  const preflight = await preflightProjectExport(projectId);
  if (!preflight) {
    notFound();
  }

  // Same warning the single-screen export page shows, one screen at a time, but here it has to
  // name which screen each line is about -- a reader on this page has no other way to tell
  // which of thirty screens needs a trip to Curate before the file goes out.
  const screensWithCoverageWarnings = preflight.screens.filter(
    (screen) =>
      screen.coverage.excludedWritten > 0 ||
      screen.coverage.exportedDraft > 0 ||
      screen.coverage.exportedUnwritten > 0 ||
      screen.coverage.excludedDraftLogic > 0,
  );

  return (
    <div className="shell">
      <div className="shell-narrow">
        <ProjectBreadcrumbs projectId={projectId} current={nav('exportAll')} />

        <h1 className="mb-6 text-2xl font-semibold">
          {t('title')} <span className="font-normal text-ink-faint">&mdash; {preflight.projectName}</span>
        </h1>

        {preflight.screens.length === 0 ? (
          <p className="empty-state">{t('emptyState')}</p>
        ) : (
          <div className="card mb-8 flex flex-col gap-3 p-5">
            <p className="text-base font-medium">{formatMessage(t.raw('exportableCount'), { count: preflight.screens.length })}</p>
            <p className="text-sm text-ink-muted">{t('bundleNote')}</p>
            {/* Plain <a>, not the i18n Link -- this targets a route handler that returns a file
                download, not a page, so it must do a real navigation instead of a client-side
                router transition. Being a raw <a> is also why the basePath has to be added by
                hand: Next only prefixes Link/router.push/next-image. */}
            <a href={withBasePath(`/${locale}/projects/${projectId}/export/download`)} className="btn btn-primary mt-1 self-start">
              {t('downloadButton')}
            </a>
            <p className="text-xs text-ink-faint">{t('offlineNote')}</p>
          </div>
        )}

        {/* One row per screen that needs a look, each with a way to fix it. These used to be a
            single wall of amber sentences with only a screen code above each group -- loud, and
            with no path from "what is wrong" to "where do I fix it". The file still downloads. */}
        {screensWithCoverageWarnings.length > 0 && (
          <section className="mb-8">
            <h2 className="text-sm font-semibold">{t('attentionTitle')}</h2>
            <p className="mb-3 text-sm text-ink-muted">{t('attentionIntro')}</p>
            <ul className="list">
              {screensWithCoverageWarnings.map((screen) => (
                <li key={screen.id} className="flex flex-col gap-2 px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="min-w-0 truncate text-sm font-medium">
                      {screen.name} <span className="font-mono text-xs font-normal text-ink-faint">{screen.screenId}</span>
                    </p>
                    <Link href={`/projects/${projectId}/screens/${screen.id}/curate`} className="link shrink-0 text-sm">
                      {t('fixInCurate')}
                    </Link>
                  </div>
                  <ul className="flex flex-col gap-1 text-sm text-ink-muted">
                    {[
                      screen.coverage.excludedWritten > 0 && tExport('coverageExcludedWritten', { count: screen.coverage.excludedWritten }),
                      screen.coverage.exportedDraft > 0 && tExport('coverageExportedDraft', { count: screen.coverage.exportedDraft }),
                      screen.coverage.exportedUnwritten > 0 && tExport('coverageExportedUnwritten', { count: screen.coverage.exportedUnwritten }),
                      screen.coverage.excludedDraftLogic > 0 && tExport('coverageExcludedDraftLogic', { count: screen.coverage.excludedDraftLogic }),
                    ]
                      .filter(Boolean)
                      .map((line) => (
                        <li key={line as string} className="flex gap-2">
                          <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-warning-text" />
                          {line}
                        </li>
                      ))}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Named here as well as inside the bundle's index.html: an author standing on this page
            can act on them, and every one of these is one design import away from being fixed. */}
        {preflight.skipped.length > 0 && (
          <>
            <h2 className="mb-3 text-sm font-semibold">{t('skippedTitle')}</h2>
            <ul className="list">
              {preflight.skipped.map((screen) => (
                <li key={screen.screenId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
                  <div className="min-w-0">
                    <div className="font-mono text-xs text-ink-faint">{screen.screenId}</div>
                    <div className="truncate text-sm">{screen.name}</div>
                  </div>
                  <span className="text-xs text-warning-text">{t('skippedNoDesign')}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
