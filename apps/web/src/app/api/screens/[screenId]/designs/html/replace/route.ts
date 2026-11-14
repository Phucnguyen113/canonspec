import { revalidatePath } from 'next/cache';
import type { UiLocale } from '@screen-spec/shared';
import { logHtmlRejection, replaceDesignsFromHtml } from '@/lib/design-ingest/html';
import { HTML_MAX_BYTES, HTML_WIDTH_MAX, HTML_WIDTH_MIN } from '@/lib/design-ingest/html/limits';
import { designUploadRoute, jsonError, refusalReasons, uploadedFile } from '@/lib/design-ingest/web-route';
import { prisma } from '@/lib/prisma';
import { checkLimits, RateLimitedError } from '@/lib/rate-limit';

const UI_LOCALES: readonly UiLocale[] = ['vi', 'en', 'ja'];

// Replaces the html designs of this screen that the sections of an uploaded file match (by label)
// with the new render, keeping their anchors where rule B allows. `dryRun=1` renders and plans
// only: the summary comes back with the sourceHash it saw, which "apply" sends as
// expectedSourceHash. Charged to html_render like the create route (after the match, so a file
// that matches nothing costs no render); every refusal is logged (via 'web').
export const POST = designUploadRoute('replaceHtmlDesigns', HTML_MAX_BYTES, async (ctx) => {
  const { user, screenId, projectId, form } = ctx;
  const file = uploadedFile(ctx, ['.html', '.htm'], HTML_MAX_BYTES);
  if (file instanceof Response) return file;

  const width = Number(form.get('width'));
  if (!Number.isInteger(width) || width < HTML_WIDTH_MIN || width > HTML_WIDTH_MAX) {
    return jsonError(422, { code: 'invalid_width', message: `The width must be a whole number of CSS px between ${HTML_WIDTH_MIN} and ${HTML_WIDTH_MAX}.` });
  }
  const dryRun = form.get('dryRun') === '1';
  const expected = form.get('expectedSourceHash');
  const expectedSourceHash = typeof expected === 'string' && expected !== '' ? expected : undefined;
  const requestedLocale = form.get('locale');
  const locale: UiLocale = UI_LOCALES.find((l) => l === requestedLocale) ?? 'en';

  const log = (reasons: string[]) => logHtmlRejection({ userId: user.id, projectId, screenId, via: 'web', reasons });
  try {
    const { rendered: _rendered, ...result } = await replaceDesignsFromHtml({
      actor: { userId: user.id, via: 'ui' },
      screenId,
      html: Buffer.from(await file.arrayBuffer()),
      fileName: file.name,
      width,
      sectionIndexes: null,
      expectedSourceHash,
      dryRun,
      beforeRender: () => {
        const decision = checkLimits(user.id, ['html_render'], { alwaysEnforce: true });
        if (!decision.allowed) throw new RateLimitedError(decision.retryAfterSec);
      },
    });
    if (!dryRun) revalidatePath('/', 'layout');
    // The items the summary lists by name (demoted, upgraded), so it needs no second request.
    const listedIds = result.reconcile.flatMap((r) => [...r.demoted.map((d) => d.nodeId), ...r.upgraded.map((u) => u.nodeId)]);
    const nodes = listedIds.length === 0 ? [] : await prisma.node.findMany({ where: { id: { in: listedIds } }, select: { id: true, itemName: true } });
    const names = Object.fromEntries(nodes.map((n) => [n.id, displayName(n.itemName, locale) ?? n.id]));
    return Response.json({ ...result, names });
  } catch (error) {
    if (error instanceof RateLimitedError) {
      log([`render rate limit: retry in ${error.retryAfterSec}s`]);
      return jsonError(429, { code: 'rate_limited', message: `Too many HTML designs. Try again in ${error.retryAfterSec} seconds.`, retryAfterSec: error.retryAfterSec }, {
        'Retry-After': String(error.retryAfterSec),
      });
    }
    const reasons = refusalReasons(error);
    if (reasons) log(reasons);
    throw error;
  }
});

function displayName(itemName: unknown, locale: UiLocale): string | null {
  if (!itemName || typeof itemName !== 'object') return null;
  const map = itemName as Record<string, unknown>;
  const pick = [map[locale], ...Object.values(map)].find((v) => typeof v === 'string' && v.trim() !== '');
  return typeof pick === 'string' ? pick : null;
}
