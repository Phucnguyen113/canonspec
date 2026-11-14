import { getOptionalSession } from '@/lib/auth-guard';
import { IngestError } from '@/lib/design-ingest/errors';
import { readDesignHtml } from '@/lib/design-ingest/html/read-source';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

// Download of the file an HTML design was rendered from, named after the screen code. Viewer role
// (any project access); a design of another screen answers 404 like an unknown id.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ screenId: string; designId: string }> },
) {
  const user = await getOptionalSession();
  if (!user) return new Response('Unauthorized', { status: 401 });

  const { screenId, designId } = await params;
  try {
    await authorizeFor(user, { designId });
  } catch (error) {
    if (error instanceof ProjectNotFoundError) return new Response('Not found', { status: 404 });
    throw error;
  }

  const design = await prisma.design.findUnique({ where: { id: designId }, select: { screenId: true, screen: { select: { screenId: true } } } });
  if (!design || design.screenId !== screenId) return new Response('Not found', { status: 404 });

  try {
    const { html } = await readDesignHtml(designId);
    const name = design.screen.screenId.replace(/[^A-Za-z0-9._-]/g, '_') || 'design';
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}.html"`,
        'X-Content-Type-Options': 'nosniff',
        // The HTML is the author's: if a browser shows it instead of saving it, it runs sandboxed
        // (opaque origin, no scripts), never as a page of this app.
        'Content-Security-Policy': 'sandbox',
        'Cache-Control': 'private, no-cache',
      },
    });
  } catch (error) {
    if (error instanceof IngestError) return new Response('Not found', { status: 404 });
    throw error;
  }
}
