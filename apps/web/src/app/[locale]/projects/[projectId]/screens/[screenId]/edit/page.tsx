import { notFound } from 'next/navigation';
import { ScreenTabs } from '@/components/screen-tabs';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { ScreenEditForm } from '@/components/screen-edit-form';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string }>;
};

/** The other half of screens/new: until this page existed, a screen's code or name was fixed
 * at creation and a typo in either was permanent. */
export default async function EditScreenPage({ params }: Props) {
  const { locale, projectId, screenId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { access } = await requireProjectPage(projectId);
  if (!access.roles.has('editor')) redirect({ href: `/projects/${projectId}`, locale });

  const t = await getTranslations('ScreenForm');

  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    select: { id: true, projectId: true, screenId: true, name: true },
  });
  if (!screen || screen.projectId !== projectId) {
    notFound();
  }
  // Record the page view after the not-found gate: a visitor who gets a 404 never saw this
  // page, so counting them here would be a false "used".
  await recordPageView('screen-edit', { projectId, screenId });

  return (
    <div className="shell">
      <div className="shell-narrow">
        <ProjectBreadcrumbs projectId={projectId} screen={{ name: screen.name, href: `/projects/${projectId}/screens/${screenId}/curate` }} current={t('editTitle')} />
        <ScreenTabs projectId={projectId} screenId={screenId} canEdit={access.roles.has('editor')} active={null} />
        <h1 className="mb-6 text-2xl font-extrabold">{t('editTitle')}</h1>

        <ScreenEditForm
          screenDbId={screen.id}
          projectId={projectId}
          locale={locale}
          current={{ screenCode: screen.screenId, name: screen.name }}
          labels={{
            screenId: t('screenId'),
            screenIdHint: t('screenIdHint'),
            name: t('name'),
            save: t('save'),
            saving: t('saving'),
            cancel: t('cancel'),
            errorRequired: t('errorRequired'),
            errorDuplicate: t('errorDuplicate'),
            errorLocked: t('errorLocked'),
            errorNotFound: t('errorNotFound'),
            errorUnexpected: t('errorUnexpected'),
          }}
        />
      </div>
    </div>
  );
}
