import type { PluginProject } from '@screen-spec/shared';
import { pluginPreflight, pluginRoute } from '@/lib/plugin-api/http';
import { accessibleProjectIds, projectWhere } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export const OPTIONS = pluginPreflight;

export const GET = pluginRoute('plugin_projects', async ({ user }): Promise<{ projects: PluginProject[] }> => {
  const visible = await accessibleProjectIds(user, ['editor']);
  const projects = await prisma.project.findMany({ where: projectWhere(visible), orderBy: { createdAt: 'desc' }, select: { id: true, name: true } });
  return { projects };
});
