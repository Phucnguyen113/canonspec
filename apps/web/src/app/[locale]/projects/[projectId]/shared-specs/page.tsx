import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { listSharedSpecsWithUsageCore } from '@/lib/spec-write/shared-spec-core';
import { SharedSpecList } from '@/components/shared-spec-list';
import { SharedSpecCreate } from '@/components/shared-spec-create';
import { SharedSpecPanel } from '@/components/shared-spec-panel';
import { loadElementPlaces } from '@/lib/reading/element-places';
import { refKeysIn, type UiLocale } from '@canonspec/shared';
import { loadRefTargets } from '@/lib/spec-graph/load-graph';
import { SpecRefProvider } from '@/components/spec-ref-context';
import { recordPageView } from '@/lib/usage/record';
import { changeRequestAnnotations } from '@/lib/change-request/read';
import { changeRequestPath } from '@/components/change-request-banner';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
};

/** Project-level management screen for spec dùng chung (2026-09-03). Its own route rather than
 * another band on the project page: authoring a shared rule library is its own sitting, done
 * before or between screens, and the project page's job is the screen list.
 *
 * Anyone with access to the project reaches this read-only. Hiding the list from non-editors
 * would protect nothing -- they already read every shared rule through the linked item's own
 * spec -- while making "what is CS-03?" unanswerable mid-review. The write actions are shown
 * only to project editors and, as everywhere else, actually gated per project inside the
 * server actions. */
export default async function SharedSpecsPage({ params }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { access } = await requireProjectPage(projectId);
  await recordPageView('project-shared-specs', { projectId });
  const t = await getTranslations('SharedSpecsPage');
  const eyebrow = await getTranslations('Eyebrow');
  const nav = await getTranslations('Nav');
  // The edit dialog is shared with the authoring board, so its strings stay in the SharedSpec
  // namespace rather than being duplicated into this page's own.
  const ts = await getTranslations('SharedSpec');

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, languages: true, primaryLanguage: true },
  });
  if (!project) {
    notFound();
  }

  const result = await listSharedSpecsWithUsageCore(projectId);
  const heldAnnotations = result.success ? await changeRequestAnnotations(prisma, 'shared_spec', result.data.sharedSpecs.map((s) => s.id)) : new Map();
  const heldBy: Record<string, { code: string; href: string }> = {};
  for (const [id, a] of heldAnnotations) {
    const href = changeRequestPath(projectId, a.code);
    if (href) heldBy[id] = { code: a.code, href };
  }
  const sources = await loadElementPlaces(projectId, { sharedSpecId: { not: null } });
  const refKeys = refKeysIn(result.success ? result.data.sharedSpecs.map((s) => s.logic) : []);
  const contentLanguage = project.languages.includes(locale) ? locale : project.primaryLanguage;
  const refTargets = await loadRefTargets(projectId, refKeys, contentLanguage);
  const locPreviewLabels = { fallbackNote: ts.raw('fallbackNote'), empty: ts('emptyText') };

  return (
    <div className="shell">
      <SpecRefProvider
        projectId={projectId}
        locale={locale as UiLocale}
        languages={project.languages}
        primaryLanguage={project.primaryLanguage}
        initialTargets={refTargets}
        resolvedKeys={refKeys}
      >
        <ProjectBreadcrumbs projectId={projectId} current={nav('sharedSpecs')} />

        <div className="page-header">
          <div>
            <p className="eyebrow mb-1.5">{eyebrow('sharedSpecs')}</p>
            <h1 className="text-xl font-extrabold sm:text-2xl">
              {t('title')} <span className="font-normal text-ink-faint">&mdash; {project.name}</span>
            </h1>
          </div>
          {/* Only shown with the project editor role -- createSharedSpec authorizes per project itself. */}
          {access.roles.has('editor') && (
            <SharedSpecCreate
              projectId={projectId}
              languages={project.languages}
              primaryLanguage={project.primaryLanguage}
              labels={{
                openButton: t('createButton'),
                dialogTitle: t('createDialogTitle'),
                nameLabel: t('createNameLabel'),
                logicLabel: ts('logicLabel'),
                submitButton: t('createSubmitButton'),
                submitting: t('createSubmitting'),
                cancelButton: t('createCancelButton'),
                incompleteHint: t('createIncompleteHint'),
              }}
            />
          )}
        </div>

        {!result.success ? (
          <p className="text-sm text-danger-text">{t('loadError')}</p>
        ) : (
          <SharedSpecList
            rows={result.data.sharedSpecs}
            changeRequestByRow={heldBy}
            sourcesByRow={sources}
            locale={locale as UiLocale}
            primaryLanguage={project.primaryLanguage}
            locPreviewLabels={locPreviewLabels}
            labels={{
              colUsage: t('colUsage'),
              colUpdated: t('colUpdated'),
              usageSummary: t.raw('usageSummary'),
              lockedBadge: t.raw('lockedBadge'),
              lockedTitle: t('lockedTitle'),
              emptyState: t('emptyState'),
              showContent: t('showContent'),
              hideContent: t('hideContent'),
              contents: t('contents'),
              manageButton: t('manageButton'),
              deleteButton: t('deleteButton'),
              deleteConfirmPrompt: t('deleteConfirmPrompt'),
              deleteConfirmButton: t('deleteConfirmButton'),
              deleteCancelButton: t('deleteCancelButton'),
              deleting: t('deleting'),
              searchPlaceholder: t('searchPlaceholder'),
              unusedOnlyLabel: t('unusedOnlyLabel'),
              clearFilterButton: t('clearFilterButton'),
              noMatch: t.raw('noMatch'),
            }}
            canWrite={access.roles.has('editor')}
            languages={project.languages}
            logicLabel={ts('logicLabel')}
            editLabels={{
              editDialogTitle: ts('editDialogTitle'),
              editNameLabel: ts('editNameLabel'),
              editImpactSummary: ts.raw('editImpactSummary'),
              editApprovedBlockedNotice: ts.raw('editApprovedBlockedNotice'),
              editSaveButton: ts('editSaveButton'),
              editSaving: ts('editSaving'),
              editUnlinkAllButton: ts('editUnlinkAllButton'),
              editUnlinkAllSummary: ts.raw('editUnlinkAllSummary'),
              editDeleteButton: ts('editDeleteButton'),
              editDeleteBlockedHint: ts.raw('editDeleteBlockedHint'),
              editDeleteConfirmPrompt: ts('editDeleteConfirmPrompt'),
              editDeleteConfirmButton: ts('editDeleteConfirmButton'),
              editDeleteCancelButton: ts('editDeleteCancelButton'),
              editCloseButton: ts('editCloseButton'),
              editLoadError: ts('editLoadError'),
            }}
          />
        )}

        {/* Candidates, not results -- deliberately a separate section below the list rather than
            merged into it. Hidden from reviewers: both its actions are authoring, and there is
            nothing here for them to read. */}
        {access.roles.has('editor') && (
          <div className="mt-8">
            <SharedSpecPanel
              projectId={projectId}
              locale={locale}
              primaryLanguage={project.primaryLanguage}
              locPreviewLabels={locPreviewLabels}
              labels={{
                title: t('sharedSpecPanelTitle'),
                loadError: t('sharedSpecPanelLoadError'),
                empty: t('sharedSpecPanelEmpty'),
                contentGroupsHeading: t('sharedSpecPanelContentGroupsHeading'),
                componentSuggestionsHeading: t('sharedSpecPanelComponentSuggestionsHeading'),
                groupMembersLabel: t.raw('sharedSpecPanelGroupMembersLabel'),
                groupNamePlaceholder: t('sharedSpecPanelGroupNamePlaceholder'),
                createButton: t('sharedSpecPanelCreateButton'),
                creating: t('sharedSpecPanelCreating'),
                linkButton: t.raw('sharedSpecPanelLinkButton'),
                linking: t('sharedSpecPanelLinking'),
                actionSuccess: t.raw('sharedSpecPanelActionSuccess'),
                prevPage: t('sharedSpecPanelPrevPage'),
                nextPage: t('sharedSpecPanelNextPage'),
                pageIndicator: t.raw('sharedSpecPanelPageIndicator'),
              }}
            />
          </div>
        )}
      </SpecRefProvider>
    </div>
  );
}
