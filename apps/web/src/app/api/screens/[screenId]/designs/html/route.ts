import { revalidatePath } from 'next/cache';
import { createDesignsFromHtml, logHtmlRejection } from '@/lib/design-ingest/html';
import { HTML_MAX_BYTES, HTML_WIDTH_MAX, HTML_WIDTH_MIN } from '@/lib/design-ingest/html/limits';
import { designUploadRoute, jsonError, refusalReasons, uploadedFile } from '@/lib/design-ingest/web-route';
import { checkLimits, RateLimitedError } from '@/lib/rate-limit';

// Creates the chosen sections of an uploaded HTML file as designs of this (existing) screen.
// This is the route that renders, so it is the one charged to html_render (always enforced) --
// after the static scan, like the MCP tool: a refused file costs no render. Every refusal is
// logged (logHtmlRejection, via 'web').
export const POST = designUploadRoute('createHtmlDesigns', HTML_MAX_BYTES, async (ctx) => {
  const { user, screenId, projectId, form } = ctx;
  const file = uploadedFile(ctx, ['.html', '.htm'], HTML_MAX_BYTES);
  if (file instanceof Response) return file;

  const width = Number(form.get('width'));
  if (!Number.isInteger(width) || width < HTML_WIDTH_MIN || width > HTML_WIDTH_MAX) {
    return jsonError(422, { code: 'invalid_width', message: `The width must be a whole number of CSS px between ${HTML_WIDTH_MIN} and ${HTML_WIDTH_MAX}.` });
  }
  const sectionIndexes = parseSections(form.get('sections'));
  if (sectionIndexes === undefined) {
    return jsonError(422, { code: 'invalid_sections', message: 'The sections must be a JSON array of section numbers.' });
  }

  const log = (reasons: string[]) => logHtmlRejection({ userId: user.id, projectId, screenId, via: 'web', reasons });
  try {
    const result = await createDesignsFromHtml({
      actor: { userId: user.id, via: 'ui' },
      target: { kind: 'existing', screenId },
      html: Buffer.from(await file.arrayBuffer()),
      fileName: file.name,
      width,
      sectionIndexes,
      beforeRender: () => {
        const decision = checkLimits(user.id, ['html_render'], { alwaysEnforce: true });
        if (!decision.allowed) throw new RateLimitedError(decision.retryAfterSec);
      },
    });
    revalidatePath('/', 'layout');
    return Response.json(result);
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

/** null = all sections (field absent), undefined = malformed. */
function parseSections(raw: FormDataEntryValue | null): number[] | null | undefined {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.every((n) => Number.isInteger(n) && n >= 0) ? (value as number[]) : undefined;
  } catch {
    return undefined;
  }
}
