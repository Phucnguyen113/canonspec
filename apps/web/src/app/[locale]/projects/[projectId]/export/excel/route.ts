// Excel deliverables: GET ?kind=spec (画面設計書), ?kind=test (テスト仕様書) or ?kind=qa (質問管理表;
// &scope=open for only the questions still waiting for the client, &lang=ja for only those question
// columns). Same access rule
// as the ZIP export next to it: a signed-in member of the project, NDA content as a file.
import { getOptionalSession } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { buildWorkbook, WORKBOOK_KINDS, WorkbookOptionError, type WorkbookKind } from '@/lib/export/excel/build-workbook';

export async function GET(request: Request, { params }: { params: Promise<{ locale: string; projectId: string }> }) {
  const user = await getOptionalSession();
  if (!user) return new Response('Unauthorized', { status: 401 });

  const { projectId } = await params;
  try {
    await authorizeFor(user, { projectId });
  } catch (error) {
    if (error instanceof ProjectNotFoundError) return new Response('Not found', { status: 404 });
    throw error;
  }

  const query = new URL(request.url).searchParams;
  const kind = query.get('kind') ?? 'spec';
  if (!WORKBOOK_KINDS.includes(kind as WorkbookKind)) return new Response('Unknown kind', { status: 400 });

  let built;
  try {
    built = await buildWorkbook(projectId, kind as WorkbookKind, new Date(), {
      openOnly: query.get('scope') === 'open',
      languages: query.get('lang')?.split(',') ?? undefined,
    });
  } catch (err) {
    if (err instanceof WorkbookOptionError) return new Response(err.message, { status: 400 });
    console.error(`[export/excel] failed for project ${projectId}:`, err);
    return new Response('Failed to build the workbook', { status: 500 });
  }
  if (!built) return new Response('Not found', { status: 404 });

  // RFC 5987: the name is usually Japanese; the ASCII fallback keeps old clients working.
  const ascii = built.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_');
  return new Response(new Uint8Array(built.buffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(built.fileName)}`,
      'Cache-Control': 'no-store',
    },
  });
}
