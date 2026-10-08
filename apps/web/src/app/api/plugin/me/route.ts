import type { PluginMe } from '@screen-spec/shared';
import { readPluginBuildInfo } from '@/lib/figma-plugin-dist';
import { pluginPreflight, pluginRoute } from '@/lib/plugin-api/http';
import { prisma } from '@/lib/prisma';

export const OPTIONS = pluginPreflight;

export const GET = pluginRoute('plugin_me', async ({ user }): Promise<PluginMe> => {
  const [row, latestPlugin] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true, githubLogin: true } }),
    readPluginBuildInfo(),
  ]);
  return { id: user.id, name: row.name ?? row.githubLogin ?? user.id, role: user.role, latestPlugin };
});
