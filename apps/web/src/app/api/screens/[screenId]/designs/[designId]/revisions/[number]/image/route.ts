import { getOptionalSession } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { notFoundResponse, revisionImageResponse } from '@/lib/design-history/revision-image-route';

// One version of a design (design history), addressed by its number; the design must be on
// `screenId`. No session is 401 before anything is read; an id the caller may not see answers
// like one that does not exist. Caching: see revision-image-route.ts.
export async function GET(_request: Request, { params }: { params: Promise<{ screenId: string; designId: string; number: string }> }) {
  const user = await getOptionalSession();
  if (!user) return new Response('Unauthorized', { status: 401 });

  const { screenId, designId, number } = await params;
  try {
    await authorizeFor(user, { designId });
  } catch (error) {
    if (error instanceof ProjectNotFoundError) return notFoundResponse();
    throw error;
  }

  if (!/^[1-9]\d{0,8}$/.test(number)) return notFoundResponse();
  const revision = await prisma.designRevision.findUnique({
    where: { designId_number: { designId, number: Number(number) } },
    select: { id: true, screenId: true },
  });
  return revisionImageResponse(revision, screenId);
}
