import { designUploadRoute, jsonError, uploadedFile } from '@/lib/design-ingest/web-route';
import { analyzeHtml, htmlDesignConfig, logHtmlRejection } from '@/lib/design-ingest/html';
import { HTML_MAX_BYTES } from '@/lib/design-ingest/html/limits';
import { checkLimits } from '@/lib/rate-limit';

// Step 0 of the HTML import: what is in the file, before anything renders. No render, so no
// render rate limit; the scan itself is charged to html_analyze (always enforced: it blocks the
// event loop for up to ~1 s on a hostile file). Refusals are logged like any other rejection.
export const POST = designUploadRoute('analyzeHtmlDesign', HTML_MAX_BYTES, async (ctx) => {
  const { user, screenId, projectId } = ctx;
  const file = uploadedFile(ctx, ['.html', '.htm'], HTML_MAX_BYTES);
  if (file instanceof Response) return file;

  const decision = checkLimits(user.id, ['html_analyze'], { alwaysEnforce: true });
  if (!decision.allowed) {
    logHtmlRejection({ userId: user.id, projectId, screenId, via: 'web', reasons: [`analyze rate limit: retry in ${decision.retryAfterSec}s`] });
    return jsonError(429, { code: 'rate_limited', message: `Too many HTML files checked. Try again in ${decision.retryAfterSec} seconds.`, retryAfterSec: decision.retryAfterSec }, {
      'Retry-After': String(decision.retryAfterSec),
    });
  }

  const analysis = analyzeHtml(Buffer.from(await file.arrayBuffer()), { allowedHosts: htmlDesignConfig().allowedHosts });
  if (!analysis.ok) {
    logHtmlRejection({
      userId: user.id,
      projectId,
      screenId,
      via: 'web',
      reasons: analysis.violations.map((v) => (v.line === null ? v.detail : `line ${v.line}: ${v.detail}`)),
    });
    return jsonError(422, { violations: analysis.violations });
  }
  return Response.json({ ok: true, sections: analysis.sections, wholePage: analysis.wholePage, title: analysis.title, warnings: analysis.warnings });
});
