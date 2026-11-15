import { revalidatePath } from 'next/cache';
import { ForbiddenError, getOptionalSession, type SessionUser } from '@/lib/auth-guard';
import { logHtmlRejection } from '@/lib/design-ingest/html';
import { errorResponse, jsonError, refusalReasons } from '@/lib/design-ingest/web-route';
import { pendingReviewCount } from '@/lib/design-ingest/html/pending-review';
import { pickUiLocale, reconcileItemNames } from '@/lib/design-ingest/html/replace-names';
import { restoreDesignRevision } from '@/lib/design-history/restore';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { checkLimits, RateLimitedError } from '@/lib/rate-limit';
import { SCREEN_LOCKED_MESSAGE } from '@/lib/screen-editable';
import { withUsage } from '@/lib/usage/with-usage';

// Restores one HTML design to an older version of its history (JSON body: dryRun, expectedSourceHash,
// locale). Same contract as the replace route: `dryRun` renders and plans only and answers with the
// sourceHash it saw, which "apply" sends back as expectedSourceHash; charged to html_render (after
// the checks that need no render); every refusal is logged (via 'web'). Editor role on the screen
// (anything less is a 404), approved screen is a 409 before the body is read.
const run = withUsage('restoreDesignRevision', async (args: { request: Request; user: SessionUser; screenId: string; projectId: string; designId: string; number: number }) => {
  const { request, user, screenId, projectId, designId, number } = args;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return jsonError(400, { code: 'invalid_body', message: 'The request body is not valid JSON.' });
  const dryRun = body.dryRun === true;
  const expectedSourceHash = typeof body.expectedSourceHash === 'string' && body.expectedSourceHash !== '' ? body.expectedSourceHash : undefined;
  const locale = pickUiLocale(body.locale);

  const log = (reasons: string[]) => logHtmlRejection({ userId: user.id, projectId, screenId, via: 'web', reasons });
  try {
    const { rendered: _rendered, ...result } = await restoreDesignRevision({
      actor: { userId: user.id, via: 'ui' },
      designId,
      number,
      expectedSourceHash,
      dryRun,
      beforeRender: () => {
        const decision = checkLimits(user.id, ['html_render'], { alwaysEnforce: true });
        if (!decision.allowed) throw new RateLimitedError(decision.retryAfterSec);
      },
    });
    if (!dryRun) revalidatePath('/', 'layout');
    const names = await reconcileItemNames(result.reconcile, locale);
    const pendingReview = await pendingReviewCount(result, dryRun);
    return Response.json({ ...result, names, pendingReview });
  } catch (error) {
    if (error instanceof RateLimitedError) {
      log([`render rate limit: retry in ${error.retryAfterSec}s`]);
      return jsonError(429, { code: 'rate_limited', message: `Too many HTML designs. Try again in ${error.retryAfterSec} seconds.`, retryAfterSec: error.retryAfterSec }, {
        'Retry-After': String(error.retryAfterSec),
      });
    }
    const reasons = refusalReasons(error);
    if (reasons) log(reasons);
    const mapped = errorResponse(error);
    if (mapped) return mapped;
    throw error;
  }
});

export async function POST(request: Request, context: { params: Promise<{ screenId: string; designId: string; number: string }> }): Promise<Response> {
  const user = await getOptionalSession();
  if (!user) return new Response('Unauthorized', { status: 401 });

  const { screenId, designId, number } = await context.params;
  let projectId: string;
  try {
    projectId = (await authorizeFor(user, { screenId }, ['editor'])).projectId;
  } catch (error) {
    if (error instanceof ProjectNotFoundError || error instanceof ForbiddenError) return new Response('Not found', { status: 404 });
    throw error;
  }

  const design = await prisma.design.findUnique({ where: { id: designId }, select: { screenId: true } });
  if (!design || design.screenId !== screenId || !/^[1-9]\d{0,8}$/.test(number)) return new Response('Not found', { status: 404 });

  const screen = await prisma.screen.findUnique({ where: { id: screenId }, select: { status: true } });
  if (screen?.status === 'approved') {
    logHtmlRejection({ userId: user.id, projectId, screenId, via: 'web', reasons: [SCREEN_LOCKED_MESSAGE] });
    return jsonError(409, { code: 'screen_locked', message: SCREEN_LOCKED_MESSAGE });
  }
  return run({ request, user, screenId, projectId, designId, number: Number(number) });
}
