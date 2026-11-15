// Shared shell of the three web upload routes (HTML analyze, HTML create, image): session ->
// editor on the screen's project -> size cap -> multipart parse -> handler, inside withUsage,
// with every typed refusal turned into its HTTP answer. The routes' own files only say what to
// do with the parsed form.
//
// Order matters: nothing about params, ids or the body is touched before the session is known
// (401), and a caller without editor rights learns nothing about the screen (404, like an
// unknown id). The size cap is checked on Content-Length first and again while reading, because
// the header is optional.
import 'server-only';
import { ForbiddenError, getOptionalSession, type SessionUser } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { RateLimitedError } from '@/lib/rate-limit';
import { SCREEN_LOCKED_MESSAGE, ScreenLockedError } from '@/lib/screen-editable';
import { prisma } from '@/lib/prisma';
import { logHtmlRejection } from './html/audit';
import { hasFixedMessage, ingestErrorMessage, rendererDownloadReason, shownMessage } from './html/ingest-messages';
import { withUsage } from '@/lib/usage/with-usage';
import { IngestError, type IngestErrorCode } from './errors';

/** Multipart framing and the other form fields, on top of the file's own cap. */
const BODY_OVERHEAD_BYTES = 64 * 1024;

export interface UploadContext {
  user: SessionUser;
  screenId: string;
  projectId: string;
  form: FormData;
}

export type UploadHandler = (ctx: UploadContext) => Promise<Response>;

const STATUS: Record<IngestErrorCode, number> = {
  no_bbox: 422,
  no_candidates: 422,
  duplicate: 409,
  screen_code_taken: 409,
  busy: 409,
  pool_changed: 409,
  image_swap_failed: 500,
  not_found: 404,
  not_figma: 404,
  not_html: 404,
  source_missing: 404,
  image_invalid: 422,
  image_too_large: 413,
  html_rejected: 422,
  renderer_unavailable: 503,
  renderer_busy: 503,
  render_timeout: 422,
  section_empty: 422,
  section_too_tall: 422,
  rate_limited: 429,
  replace_no_match: 422,
  replace_duplicate_label: 422,
  source_changed: 409,
  revision_not_found: 404,
  revision_not_restorable: 409,
  revision_is_current: 409,
  invalid: 422,
};

export function jsonError(status: number, body: Record<string, unknown>, headers?: Record<string, string>): Response {
  return Response.json({ ok: false, ...body }, { status, headers });
}

/** Typed refusals -> their HTTP answer; anything else is left for the caller to rethrow. */
export function errorResponse(error: unknown): Response | null {
  if (error instanceof IngestError) {
    const status = STATUS[error.code];
    const message = ingestErrorMessage(error);
    if (hasFixedMessage(error.code)) {
      const rendererReason = rendererDownloadReason(error);
      return jsonError(status, rendererReason ? { code: error.code, message, rendererReason } : { code: error.code, message });
    }
    return jsonError(status, { code: error.code, message, details: error.details ?? [] });
  }
  if (error instanceof ScreenLockedError) return jsonError(409, { code: 'screen_locked', message: SCREEN_LOCKED_MESSAGE });
  if (error instanceof RateLimitedError) {
    return jsonError(429, { code: 'rate_limited', message: error.message, retryAfterSec: error.retryAfterSec }, { 'Retry-After': String(error.retryAfterSec) });
  }
  return null;
}

class BodyTooLarge extends Error {}

async function readCapped(request: Request, cap: number): Promise<Uint8Array> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const tooLarge = (maxBytes: number) =>
  jsonError(413, { code: 'too_large', message: `The upload is too large (at most ${Math.floor(maxBytes / 1024 / 1024)}MB).` });

function rejectTooLarge(userId: string, projectId: string, screenId: string, maxBytes: number): Response {
  const res = tooLarge(maxBytes);
  logHtmlRejection({ userId, projectId, screenId, via: 'web', reasons: [`upload over the ${maxBytes + BODY_OVERHEAD_BYTES} byte cap`] });
  return res;
}

export function designUploadRoute(name: string, maxBytes: number, handler: UploadHandler) {
  const run = withUsage(name, async (ctx: UploadContext): Promise<Response> => {
    try {
      return await handler(ctx);
    } catch (error) {
      const mapped = errorResponse(error);
      if (mapped) return mapped;
      throw error;
    }
  });
  const cap = maxBytes + BODY_OVERHEAD_BYTES;

  return async function POST(request: Request, context: { params: Promise<{ screenId: string }> }): Promise<Response> {
    const user = await getOptionalSession();
    if (!user) return new Response('Unauthorized', { status: 401 });

    const { screenId } = await context.params;
    let projectId: string;
    try {
      projectId = (await authorizeFor(user, { screenId }, ['editor'])).projectId;
    } catch (error) {
      if (error instanceof ProjectNotFoundError || error instanceof ForbiddenError) return new Response('Not found', { status: 404 });
      throw error;
    }

    // Layer 0: an approved screen is refused before the body is read (the cores check again in
    // their transaction, which stays the guarantee).
    const screen = await prisma.screen.findUnique({ where: { id: screenId }, select: { status: true } });
    if (screen?.status === 'approved') {
      logHtmlRejection({ userId: user.id, projectId, screenId, via: 'web', reasons: [SCREEN_LOCKED_MESSAGE] });
      return jsonError(409, { code: 'screen_locked', message: SCREEN_LOCKED_MESSAGE });
    }

    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > cap) return rejectTooLarge(user.id, projectId, screenId, maxBytes);

    let form: FormData;
    try {
      const body = await readCapped(request, cap);
      form = await new Response(Buffer.from(body), { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
    } catch (error) {
      if (error instanceof BodyTooLarge) return rejectTooLarge(user.id, projectId, screenId, maxBytes);
      return jsonError(400, { code: 'invalid_form', message: 'The upload is not a valid multipart form.' });
    }
    return run({ user, screenId, projectId, form });
  };
}

/** The uploaded `file` field, or the 422/413 to answer with (a 413 is logged like the body-cap
 * one). Extension check is by name only; the cores validate the bytes. */
export function uploadedFile(ctx: UploadContext, extensions: readonly string[], maxBytes: number): File | Response {
  const file = ctx.form.get('file');
  if (!(file instanceof File) || file.size === 0) return jsonError(422, { code: 'file_missing', message: 'Choose a file to upload.' });
  const lower = file.name.toLowerCase();
  if (!extensions.some((ext) => lower.endsWith(ext))) {
    return jsonError(422, { code: 'file_type', message: `The file must be ${extensions.join(' or ')}.` });
  }
  if (file.size > maxBytes) {
    logHtmlRejection({ userId: ctx.user.id, projectId: ctx.projectId, screenId: ctx.screenId, via: 'web', reasons: [`file of ${file.size} bytes, over the ${maxBytes} byte cap`] });
    return tooLarge(maxBytes);
  }
  return file;
}

/** The audit reasons for a typed refusal, or null for an error that is not one. Renderer codes
 * log their fixed sentence; errorResponse (ingestErrorMessage) sends the original to console.error. */
export function refusalReasons(error: unknown): string[] | null {
  if (error instanceof IngestError) {
    const message = shownMessage(error);
    return hasFixedMessage(error.code) ? [message] : [message, ...(error.details ?? [])];
  }
  if (error instanceof ScreenLockedError) return [SCREEN_LOCKED_MESSAGE];
  return null;
}
