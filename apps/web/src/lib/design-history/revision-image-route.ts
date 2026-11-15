// The file half of the two revision image routes (by number under a design; by id under the
// screen, for a pinned revision whose design was deleted). The routes run the access check
// themselves, before any read, so the access-coverage scan sees it. Same answers as the design
// background route: an id of another screen and a missing file are 404 like an unknown id. A
// revision's image never changes (a new version is a new revision), so the browser keeps it.
import 'server-only';
import { readFile } from 'node:fs/promises';
import { designRevisionImagePath } from '@/lib/uploads';

export const notFoundResponse = () => new Response('Not found', { status: 404 });

/** The PNG of `revision` when it belongs to `screenId`, else 404. */
export async function revisionImageResponse(revision: { id: string; screenId: string } | null, screenId: string): Promise<Response> {
  if (!revision || revision.screenId !== screenId) return notFoundResponse();
  let buffer: Buffer;
  try {
    buffer = await readFile(designRevisionImagePath(revision.screenId, revision.id));
  } catch {
    return notFoundResponse();
  }
  return new Response(new Uint8Array(buffer), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
}
