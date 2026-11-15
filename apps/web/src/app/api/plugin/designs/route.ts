import type { PluginCreateResponse } from '@screen-spec/shared';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createDesignFromFrame, prepareFrame, type CreateDesignTarget } from '@/lib/design-ingest';
import { PluginApiError, pluginPreflight, pluginRoute } from '@/lib/plugin-api/http';
import { parsePluginTree } from '@/lib/plugin-api/tree';
import { assertImageMatchesFrame, hashTree, readPluginUpload } from '@/lib/plugin-api/upload';
import { authorizeFor } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export const OPTIONS = pluginPreflight;

const meta = z.object({
  projectId: z.string().min(1),
  fileKey: z.string().min(1),
  frameNodeId: z.string().min(1),
  label: z.string().max(200).default(''),
  target: z.union([
    z.object({ screenId: z.string().min(1) }),
    z.object({ newScreen: z.object({ code: z.string().trim().min(1).max(100), name: z.string().trim().min(1).max(200) }) }),
  ]),
});

export const POST = pluginRoute('plugin_create_design', async ({ request, user }): Promise<PluginCreateResponse> => {
  // readPluginUpload buffers the body (up to 25 MB) before projectId is known; the caller is already an authenticated key holder.
  const upload = await readPluginUpload(request);
  const input = meta.parse(upload.meta);
  await authorizeFor(user, { projectId: input.projectId }, ['editor']);
  const tree = parsePluginTree(upload.tree, input.frameNodeId);

  let target: CreateDesignTarget;
  if ('screenId' in input.target) {
    const screen = await prisma.screen.findUnique({ where: { id: input.target.screenId }, select: { id: true, projectId: true } });
    if (!screen || screen.projectId !== input.projectId) throw new PluginApiError('not_found', 'That screen is not in this project.');
    target = { kind: 'existing', screenId: screen.id };
  } else {
    target = { kind: 'new', projectId: input.projectId, code: input.target.newScreen.code, name: input.target.newScreen.name };
  }

  const prepared = prepareFrame(tree);
  assertImageMatchesFrame(upload.image, prepared);

  const result = await createDesignFromFrame({
    actor: { userId: user.id, via: 'ui' },
    via: 'plugin',
    target,
    fileKey: input.fileKey,
    prepared,
    image: upload.image,
    label: input.label,
    hashes: await hashTree(tree),
  });
  revalidatePath('/', 'layout');
  return { designId: result.designId, screenId: result.screenId, candidateCount: result.candidateCount };
});
