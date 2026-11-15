import type { PluginSyncResponse } from '@screen-spec/shared';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prepareFrame, resyncDesignFromFrame } from '@/lib/design-ingest';
import { PluginApiError, pluginPreflight, pluginRoute } from '@/lib/plugin-api/http';
import { parsePluginTree } from '@/lib/plugin-api/tree';
import { assertImageMatchesFrame, hashTree, readPluginUpload } from '@/lib/plugin-api/upload';
import { authorizeFor } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export const OPTIONS = pluginPreflight;

const meta = z.object({ expectedPoolVersion: z.iso.datetime() });

export const POST = pluginRoute<{ designId: string }>('plugin_sync_design', async ({ request, user, params }): Promise<PluginSyncResponse> => {
  await authorizeFor(user, { designId: params.designId }, ['editor']);
  const upload = await readPluginUpload(request);
  const input = meta.parse(upload.meta);
  const design = await prisma.design.findUniqueOrThrow({ where: { id: params.designId }, include: { figmaSnapshot: true } });
  if (design.source !== 'figma' || !design.figmaSnapshot?.frameNodeId) throw new PluginApiError('not_found', 'This design was not imported from Figma.');
  const tree = parsePluginTree(upload.tree, design.figmaSnapshot.frameNodeId);

  const prepared = prepareFrame(tree);
  assertImageMatchesFrame(upload.image, prepared);

  const result = await resyncDesignFromFrame({
    actor: { userId: user.id, via: 'ui' },
    via: 'plugin',
    designId: design.id,
    prepared,
    image: upload.image,
    hashes: await hashTree(tree),
    expectedPoolVersion: new Date(input.expectedPoolVersion),
  });
  revalidatePath('/', 'layout');
  return {
    bboxUpdated: result.bboxUpdated,
    rematchedToSuggested: result.rematchedToSuggested,
    stale: result.stale,
    candidateCount: result.candidateCount,
    poolVersion: result.checkedAt.toISOString(),
  };
});
