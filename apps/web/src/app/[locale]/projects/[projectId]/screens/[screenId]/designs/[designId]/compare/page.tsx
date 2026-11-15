import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { prisma } from '@/lib/prisma';
import { requireProjectPage } from '@/lib/project-access';
import { recordPageView } from '@/lib/usage/record';
import { withBasePath } from '@/lib/base-path';
import { formatDate, formatDateTime } from '@/lib/format-date';
import { compareDesignRevisions, revisionParam } from '@/lib/design-history/compare';
import { listRevisionsForDesigns } from '@/lib/design-history/mcp-read';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { DesignCompare, type CompareMode } from '@/components/design-compare';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string; designId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

// Two versions of one design (spec §4), any role that can see the project. `?from=&to=` pick the
// versions (default: the approved one, else the previous one, against the newest); `?mode=slider`
// opens the overlay instead of side by side.
export default async function DesignComparePage({ params, searchParams }: Props) {
  const { locale, projectId, screenId, designId } = await params;
  const query = await searchParams;
  setRequestLocale(locale);

  await requireProjectPage(projectId);
  await recordPageView('screen-design-compare', { projectId, screenId });
  const t = await getTranslations('DesignHistory');

  const design = await prisma.design.findUnique({
    where: { id: designId },
    select: {
      id: true,
      label: true,
      createdAt: true,
      width: true,
      height: true,
      sourceHash: true,
      screen: { select: { id: true, name: true, projectId: true, project: { select: { languages: true, primaryLanguage: true } } } },
    },
  });
  if (!design || design.screen.id !== screenId || design.screen.projectId !== projectId) {
    notFound();
  }
  const { languages, primaryLanguage } = design.screen.project;
  const contentLanguage = (languages.includes(locale) ? locale : primaryLanguage) as 'vi' | 'en' | 'ja';

  const requested = { from: revisionParam(query.from), to: revisionParam(query.to) };
  const comparison = await compareDesignRevisions(screenId, designId, contentLanguage, requested);
  const entries = (await listRevisionsForDesigns([design])).get(design.id)!;
  const mode: CompareMode = query.mode === 'slider' ? 'slider' : 'side';

  const numbered = entries.flatMap((e) => (e.number === null ? [] : [e]));
  const options = numbered.map((e, index) => ({
    value: e.number!,
    label: [
      t('version', { number: e.number! }),
      formatDateTime(e.createdAt, locale),
      ...(e.pinnedAt ? [t('approvedTag', { date: formatDate(e.pinnedAt, locale) })] : []),
      ...(index === 0 ? [t('currentTag')] : []),
    ].join(' · '),
  }));

  const notices: string[] = [];
  let selected: { from?: number; to?: number } = requested;
  switch (comparison.status) {
    case 'ok':
      selected = { from: comparison.from.number, to: comparison.to.number };
      if (comparison.swapped) notices.push(t('swappedNote'));
      break;
    case 'same-version':
      notices.push(t('sameVersion', { number: comparison.number }));
      break;
    case 'only-one-version':
      notices.push(t('onlyOneVersion'));
      break;
    case 'unknown-revision': {
      notices.push(t('unknownRevision', { number: comparison.unknown, available: comparison.available.join(', ') || t('noRevisions') }));
      // The pickers show the default pair, never the number that does not exist.
      const fallback = await compareDesignRevisions(screenId, designId, contentLanguage, {});
      selected = fallback.status === 'ok' ? { from: fallback.from.number, to: fallback.to.number } : {};
      break;
    }
  }

  const designsHref = `/projects/${projectId}/screens/${screenId}/import`;

  return (
    <div className="shell-wide">
      <ProjectBreadcrumbs projectId={projectId} screen={{ name: design.screen.name, href: `/projects/${projectId}/screens/${screenId}/curate` }} current={t('pageTitle')} />

      <div className="page-header">
        <h1 className="text-xl font-extrabold sm:text-2xl">
          {t('pageTitle')} <span className="font-normal text-ink-faint">&mdash; {design.label}</span>
        </h1>
        <div className="page-actions">
          <Link href={designsHref} className="link text-sm">
            {t('backToDesigns')}
          </Link>
        </div>
      </div>

      <DesignCompare
        imageBase={withBasePath(`/api/screens/${screenId}/designs/${designId}/revisions`)}
        options={numbered.length > 1 ? options : []}
        selected={selected}
        initialMode={mode}
        notices={notices}
        result={
          comparison.status === 'ok'
            ? { from: comparison.from, to: comparison.to, changes: comparison.changes, uncomparable: Math.max(comparison.uncomparable.from, comparison.uncomparable.to) }
            : null
        }
      />
    </div>
  );
}
