import 'server-only';
import { prisma } from '@/lib/prisma';
import { Breadcrumbs, type Crumb } from '@/components/ui/breadcrumbs';

/**
 * Breadcrumbs for pages under a project: project › (screen) › this page. Reads the project name
 * itself so the eight screen pages need not widen their queries for it. Only ever rendered by a
 * page that has already passed requireProjectPage, so this read is behind the same gate.
 */
export async function ProjectBreadcrumbs({ projectId, screen, current }: { projectId: string; screen?: { name: string; href?: string }; current: string }) {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } });
  const items: Crumb[] = [{ label: project?.name ?? '…', href: `/projects/${projectId}` }];
  if (screen) items.push({ label: screen.name, href: screen.href });
  items.push({ label: current });
  return <Breadcrumbs items={items} />;
}
