import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link, redirect } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { createScreen } from '@/lib/actions/screens';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
};

export default async function NewScreenPage({ params }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { access } = await requireProjectPage(projectId);
  if (!access.roles.has('editor')) redirect({ href: `/projects/${projectId}`, locale });
  await recordPageView('screen-new', { projectId });

  const t = await getTranslations('ScreenForm');

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) {
    notFound();
  }

  const createScreenForProject = createScreen.bind(null, projectId, locale);

  return (
    <div className="shell">
      <div className="shell-narrow">
        <ProjectBreadcrumbs projectId={projectId} current={t('title')} />
        <h1 className="mb-6 text-2xl font-extrabold">{t('title')}</h1>

        <form action={createScreenForProject} className="card flex flex-col gap-4 p-5">
          <label className="field">
            {t('screenId')}
            <input name="screenId" required placeholder={t('screenIdHint')} className="input font-mono" />
          </label>

          <label className="field">
            {t('name')}
            <input name="name" required className="input" />
          </label>

          <label className="field">
            {t('figmaUrl')}
            <input name="designUrl" type="url" placeholder="https://www.figma.com/design/..." className="input" />
          </label>

          <div className="mt-1 flex gap-2">
            <button type="submit" className="btn btn-primary">
              {t('submit')}
            </button>
            <Link href={`/projects/${projectId}`} className="btn btn-ghost">
              {t('cancel')}
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
}
