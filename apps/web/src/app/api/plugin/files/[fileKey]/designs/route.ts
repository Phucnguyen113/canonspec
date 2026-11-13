import type { DriftSummary, PluginDesignSummary } from '@screen-spec/shared';
import { PluginApiError, pluginPreflight, pluginRoute } from '@/lib/plugin-api/http';
import { authorizeFor } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export const OPTIONS = pluginPreflight;

// Everything the plugin's file overview needs in one call: which frames of this file are designs
// in the chosen project, and the hashes/poolVersion to compare and lock against.
export const GET = pluginRoute<{ fileKey: string }>('plugin_file_designs', async ({ request, user, params }): Promise<{ designs: PluginDesignSummary[] }> => {
  const projectId = new URL(request.url).searchParams.get('projectId');
  if (!projectId) throw new PluginApiError('invalid_request', 'projectId is required.');
  await authorizeFor(user, { projectId }, ['editor']);

  const designs = await prisma.design.findMany({
    where: { source: 'figma', figmaFileKey: params.fileKey, screen: { projectId } },
    orderBy: [{ screen: { screenId: 'asc' } }, { order: 'asc' }],
    include: {
      screen: { select: { id: true, screenId: true, name: true, status: true } },
      figmaSnapshot: true,
    },
  });

  return {
    designs: designs.flatMap((d) =>
      d.figmaSnapshot?.frameNodeId
        ? [{
            designId: d.id,
            label: d.label,
            screen: { id: d.screen.id, code: d.screen.screenId, name: d.screen.name, status: d.screen.status },
            frameNodeId: d.figmaSnapshot.frameNodeId,
            structureHash: d.figmaSnapshot.structureHash,
            visualHash: d.figmaSnapshot.visualHash,
            poolVersion: d.figmaSnapshot.poolVersion.toISOString(),
            driftSummary: (d.figmaSnapshot.driftSummary as unknown as DriftSummary | null) ?? null,
          }]
        : [],
    ),
  };
});
