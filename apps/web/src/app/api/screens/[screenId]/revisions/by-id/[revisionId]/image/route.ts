import { getOptionalSession } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { notFoundResponse, revisionImageResponse } from '@/lib/design-history/revision-image-route';

// A revision by id, for the review banner's link to the approved image of a design deleted since
// (its revisions have no design any more). Access is checked on `screenId` and only a revision of
// that screen is served, so a visible screen never opens another screen's revision. Caching: see
// revision-image-route.ts.
export async function GET(_request: Request, { params }: { params: Promise<{ screenId: string; revisionId: string }> }) {
  const user = await getOptionalSession();
  if (!user) return new Response('Unauthorized', { status: 401 });

  const { screenId, revisionId } = await params;
  try {
    await authorizeFor(user, { screenId });
  } catch (error) {
    if (error instanceof ProjectNotFoundError) return notFoundResponse();
    throw error;
  }

  const revision = await prisma.designRevision.findUnique({ where: { id: revisionId }, select: { id: true, screenId: true } });
  return revisionImageResponse(revision, screenId);
}
