// One wrapper for every /api/plugin/* route handler (2026-10-02-figma-plugin-sync): API-key auth,
// CORS for the plugin's null-origin iframe, error -> HTTP mapping, and the usage event. Project
// access is each route's first statement (authorizeFor), not this wrapper's: only the route knows
// which project it touches. Kept separate from MCP's guard on purpose: these routes answer plain JSON, not
// JSON-RPC, and record on their own `plugin_api` surface.
import 'server-only';
import type { PluginErrorCode } from '@screen-spec/shared';
import { ZodError } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { ForbiddenError, requireApiKey, UnauthorizedError, type SessionUser } from '@/lib/auth-guard';
import { IngestError, type IngestErrorCode } from '@/lib/design-ingest';
import { ProjectNotFoundError } from '@/lib/project-access';
import { acquireSlot, checkLimits, RateLimitedError } from '@/lib/rate-limit';
import { ScreenLockedError } from '@/lib/screen-editable';
import { recordUsage, type UsageOutcome } from '@/lib/usage/record';
import type { PluginApiName } from '@/lib/usage/registry';

export class PluginApiError extends Error {
  constructor(readonly code: PluginErrorCode, message: string) {
    super(message);
    this.name = 'PluginApiError';
  }
}

const STATUS: Record<PluginErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid_request: 400,
  screen_locked: 423,
  duplicate: 409,
  screen_code_taken: 409,
  pool_changed: 409,
  busy: 409,
  no_candidates: 422,
  image_size_mismatch: 422,
  image_too_large: 413,
  rate_limited: 429,
  internal: 500,
};

const FROM_INGEST: Record<IngestErrorCode, PluginErrorCode> = {
  no_bbox: 'invalid_request',
  no_candidates: 'no_candidates',
  duplicate: 'duplicate',
  screen_code_taken: 'screen_code_taken',
  busy: 'busy',
  pool_changed: 'pool_changed',
  image_swap_failed: 'internal',
  not_found: 'not_found',
  // Indistinguishable from a missing design: the plugin only ever lists Figma designs.
  not_figma: 'not_found',
  not_html: 'not_found',
  source_missing: 'not_found',
  // The plugin API never creates image/HTML designs; these exist for the web UI's own routes.
  image_invalid: 'invalid_request',
  image_too_large: 'image_too_large',
  html_rejected: 'invalid_request',
  renderer_unavailable: 'internal',
  renderer_busy: 'busy',
  render_timeout: 'internal',
  section_empty: 'invalid_request',
  section_too_tall: 'invalid_request',
  rate_limited: 'rate_limited',
  replace_no_match: 'invalid_request',
  replace_duplicate_label: 'invalid_request',
  source_changed: 'pool_changed',
  revision_not_found: 'not_found',
  revision_not_restorable: 'invalid_request',
  revision_is_current: 'invalid_request',
  invalid: 'invalid_request',
};

// The plugin UI runs in an iframe whose origin is "null", so no origin list could match it. `*`
// is safe here because auth is the Authorization header, never a cookie the browser would attach
// on its own.
export const PLUGIN_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '600',
} as const;

function errorJson(code: PluginErrorCode, message: string, headers?: Record<string, string>): Response {
  return Response.json({ error: { code, message } }, { status: STATUS[code], headers: { ...PLUGIN_CORS_HEADERS, ...headers } });
}

function toErrorResponse(error: unknown, name: string): Response {
  if (error instanceof PluginApiError) return errorJson(error.code, error.message);
  if (error instanceof ProjectNotFoundError) return errorJson('not_found', 'Not found.');
  if (error instanceof ForbiddenError) return errorJson('forbidden', 'You need the editor role on this project to sync designs.');
  if (error instanceof UnauthorizedError) return errorJson('unauthorized', 'The API key is missing, unknown or revoked.');
  if (error instanceof RateLimitedError) return errorJson('rate_limited', error.message, { 'Retry-After': String(error.retryAfterSec) });
  if (error instanceof ScreenLockedError) return errorJson('screen_locked', error.message);
  if (error instanceof IngestError) return errorJson(FROM_INGEST[error.code], error.message);
  if (error instanceof ZodError) {
    return errorJson('invalid_request', error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  }
  if (error instanceof SyntaxError) return errorJson('invalid_request', 'The request body is not valid JSON.');
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return errorJson('not_found', 'Not found.');
  console.error(`[plugin-api] ${name} failed`, error);
  return errorJson('internal', 'Something went wrong on the server.');
}

function outcomeFor(status: number): UsageOutcome {
  if (status < 400) return 'ok';
  return status < 500 ? 'business' : 'internal';
}

// Each upload is buffered whole (up to 30 MB), so how many run at once matters more than how often.
const UPLOAD_ROUTES = new Set<PluginApiName>(['plugin_create_design', 'plugin_sync_design']);
const MAX_CONCURRENT_UPLOADS = 2;

/** Charges the call to the user's budgets; returns the slot to release once the handler is done. */
function takePluginBudget(userId: string, name: PluginApiName): () => void {
  const upload = UPLOAD_ROUTES.has(name);
  const decision = checkLimits(userId, upload ? ['plugin', 'plugin_upload'] : ['plugin']);
  if (!decision.allowed) throw new RateLimitedError(decision.retryAfterSec);
  if (!upload) return () => {};
  const release = acquireSlot(userId, 'plugin_upload', MAX_CONCURRENT_UPLOADS);
  if (!release) throw new RateLimitedError(5);
  return release;
}

export function pluginPreflight(): Response {
  return new Response(null, { status: 204, headers: PLUGIN_CORS_HEADERS });
}

export function pluginRoute<P extends Record<string, string> = Record<string, never>>(
  name: PluginApiName,
  handler: (args: { request: Request; user: SessionUser; params: P }) => Promise<unknown>,
): (request: Request, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    let user: SessionUser | null = null;
    let response: Response;
    try {
      user = await requireApiKey(request);
      const release = takePluginBudget(user.id, name);
      try {
        const params = await context.params;
        response = Response.json(await handler({ request, user, params }), { status: 200, headers: PLUGIN_CORS_HEADERS });
      } finally {
        release();
      }
    } catch (error) {
      response = toErrorResponse(error, name);
    }
    await recordUsage({ surface: 'plugin_api', name, outcome: outcomeFor(response.status), actorId: user?.id ?? null });
    return response;
  };
}
