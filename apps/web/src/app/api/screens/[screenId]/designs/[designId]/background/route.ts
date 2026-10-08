import { readFile, stat } from 'node:fs/promises';
import { getOptionalSession } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { designImagePath } from '@/lib/uploads';

// Outside `public/` on purpose (see lib/uploads.ts) -- routed through here so
// design images aren't unauthenticated static assets. Since Phase 3 that routing actually
// buys something: the session check below is the access control, rather than the path's
// unguessable cuid being the only thing standing between an NDA design and the internet.
// The URL is the same before and after a design update -- REST "Update from Figma" and the Figma
// plugin's sync both rewrite this file in place -- so the browser must ask every time. `no-cache`
// plus an ETag from the file's write time and size keeps that cheap: an unchanged image costs a
// 304. (It used to be `max-age=3600`, which kept showing the pre-update image for an hour.)
export async function GET(
  request: Request,
  { params }: { params: Promise<{ screenId: string; designId: string }> },
) {
  // Before touching params or the database: an unauthenticated request gets 401 and learns
  // nothing about which ids exist.
  const user = await getOptionalSession();
  if (!user) {
    return new Response('Unauthorized', { status: 401 });
  }

  const { screenId, designId } = await params;
  try {
    await authorizeFor(user, { designId });
  } catch (error) {
    // An id the caller may not see answers exactly like an id that does not exist.
    if (error instanceof ProjectNotFoundError) return new Response('Not found', { status: 404 });
    throw error;
  }

  const design = await prisma.design.findUnique({ where: { id: designId } });
  if (!design || design.screenId !== screenId) {
    return new Response('Not found', { status: 404 });
  }

  try {
    const file = designImagePath(screenId, designId);
    const info = await stat(file);
    const etag = `"${Math.floor(info.mtimeMs)}-${info.size}"`;
    const headers = { 'Cache-Control': 'private, no-cache', ETag: etag };
    if (request.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers });
    }
    const buffer = await readFile(file);
    return new Response(new Uint8Array(buffer), { headers: { ...headers, 'Content-Type': 'image/png' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
