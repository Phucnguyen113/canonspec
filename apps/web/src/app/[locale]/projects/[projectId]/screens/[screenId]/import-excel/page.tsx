import { notFound } from 'next/navigation';
import { ScreenTabs } from '@/components/screen-tabs';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { ExcelImportForm } from '@/components/excel-import-form';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string }>;
};

export default async function ImportExcelScreenPage({ params }: Props) {
  const { locale, projectId, screenId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { access } = await requireProjectPage(projectId);
  await recordPageView('screen-import-excel', { projectId, screenId });

  const t = await getTranslations('ExcelImportPage');

  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    include: { project: { select: { languages: true } } },
  });
  if (!screen || screen.projectId !== projectId) {
    notFound();
  }

  const designs = await prisma.design.findMany({
    where: { screenId: screen.id },
    orderBy: { order: 'asc' },
    select: { id: true, label: true, order: true },
  });

  return (
    <div className="shell">
      <div className="shell-narrow">
        <ProjectBreadcrumbs projectId={projectId} screen={{ name: screen.name, href: `/projects/${projectId}/screens/${screenId}/curate` }} current={t('title')} />
        <ScreenTabs projectId={projectId} screenId={screenId} canEdit={access.roles.has('editor')} active={null} />

        <h1 className="mb-6 text-2xl font-extrabold">
          {t('title')} <span className="font-normal text-ink-faint">&mdash; {screen.name}</span>
        </h1>

        {!access.roles.has('editor') ? (
          <p className="empty-state">{t('readOnlyNotice')}</p>
        ) : (
          <ExcelImportForm
            screenId={screen.id}
            projectLanguages={screen.project.languages}
            screenCode={screen.screenId}
            designs={designs}
            curateHref={`/projects/${projectId}/screens/${screenId}/curate`}
            labels={{
              fileLabel: t('fileLabel'),
              sheetLabel: t('sheetLabel'),
              noSheetsHint: t('noSheetsHint'),
              languageMapLegend: t('languageMapLegend'),
              nameLine1Label: t('nameLine1Label'),
              nameLine2Label: t('nameLine2Label'),
              logicVnLabel: t('logicVnLabel'),
              logicJpLabel: t('logicJpLabel'),
              designLabel: t('designLabel'),
              noDesignOption: t('noDesignOption'),
              // .raw(): interpolated client-side once the sheet is parsed / import report comes
              // back -- counts aren't known at server-render time (see curate/page.tsx's
              // pickerPosition for the same pattern).
              previewSummary: t.raw('previewSummary'),
              previewWarnings: t.raw('previewWarnings'),
              previewSectionColumn: t('previewSectionColumn'),
              previewTypeColumn: t('previewTypeColumn'),
              previewNameEnColumn: t('previewNameEnColumn'),
              previewNameJaColumn: t('previewNameJaColumn'),
              previewEmptyHint: t('previewEmptyHint'),
              importButton: t('importButton'),
              importing: t('importing'),
              resultCreated: t.raw('resultCreated'),
              resultUpdated: t.raw('resultUpdated'),
              resultAutoMatched: t.raw('resultAutoMatched'),
              resultWarningsTitle: t('resultWarningsTitle'),
              resultSkippedSharedTitle: t('resultSkippedSharedTitle'),
              resultSkippedSharedItem: t.raw('resultSkippedSharedItem'),
              goToCurate: t('goToCurate'),
            }}
          />
        )}
      </div>
    </div>
  );
}
