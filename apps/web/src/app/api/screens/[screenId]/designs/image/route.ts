import { revalidatePath } from 'next/cache';
import { createDesignFromImage } from '@/lib/design-ingest';
import { IMAGE_MAX_BYTES } from '@/lib/design-ingest/html/limits';
import { designUploadRoute, uploadedFile } from '@/lib/design-ingest/web-route';

// A plain PNG/JPEG as a design of this (existing) screen; the core validates the bytes.
export const POST = designUploadRoute('createImageDesign', IMAGE_MAX_BYTES, async (ctx) => {
  const { user, screenId, form } = ctx;
  const file = uploadedFile(ctx, ['.png', '.jpg', '.jpeg'], IMAGE_MAX_BYTES);
  if (file instanceof Response) return file;

  const label = typeof form.get('label') === 'string' ? (form.get('label') as string) : '';
  const { designId, width, height } = await createDesignFromImage({
    actor: { userId: user.id, via: 'ui' },
    target: { kind: 'existing', screenId },
    image: Buffer.from(await file.arrayBuffer()),
    label: label || file.name.replace(/\.[^.]*$/, ''),
  });
  revalidatePath('/', 'layout');
  return Response.json({ designId, width, height });
});
