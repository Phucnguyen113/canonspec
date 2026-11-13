import type { PluginPreviewResponse } from '@screen-spec/shared';
import { z } from 'zod';
import { previewResync } from '@/lib/design-ingest';
import { PluginApiError, pluginPreflight, pluginRoute } from '@/lib/plugin-api/http';
import { parsePluginTree } from '@/lib/plugin-api/tree';
import { authorizeFor } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export const OPTIONS = pluginPreflight;

const body = z.object({ designId: z.string().min(1), tree: z.unknown() });

// Dry run of "Update": what would happen to the anchors. Persists the summary like the web app's
// "Check for updates" does, so the drift badge in DesignManager lights up for everyone.
export const POST = pluginRoute('plugin_preview', async ({ request, user }): Promise<PluginPreviewResponse> => {
  const input = body.parse(await request.json());
  await authorizeFor(user, { designId: input.designId }, ['editor']);
  const design = await prisma.design.findUniqueOrThrow({ where: { id: input.designId }, include: { figmaSnapshot: true } });
  if (design.source !== 'figma' || !design.figmaSnapshot?.frameNodeId) throw new PluginApiError('not_found', 'This design was not imported from Figma.');
  const tree = parsePluginTree(input.tree, design.figmaSnapshot.frameNodeId);

  const { summary, poolVersion } = await previewResync(design.id, tree);
  return { summary, poolVersion: poolVersion.toISOString() };
});
