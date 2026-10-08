import type { PluginScreen } from '@screen-spec/shared';
import { pluginPreflight, pluginRoute } from '@/lib/plugin-api/http';
import { authorizeFor } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export const OPTIONS = pluginPreflight;

export const GET = pluginRoute<{ projectId: string }>('plugin_screens', async ({ user, params }): Promise<{ screens: PluginScreen[] }> => {
  await authorizeFor(user, { projectId: params.projectId }, ['editor']);
  const screens = await prisma.screen.findMany({
    where: { projectId: params.projectId },
    orderBy: { screenId: 'asc' },
    select: { id: true, screenId: true, name: true, status: true },
  });
  return { screens: screens.map((s) => ({ id: s.id, code: s.screenId, name: s.name, status: s.status })) };
});
