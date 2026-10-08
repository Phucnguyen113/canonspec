// Streamable HTTP MCP endpoint (2026-08-27-spec-mcp-agent-access, phase 3) -- the app's first
// token-authenticated public HTTP surface. Plain route file (mcp-handler v2's mounting
// convention; the `[transport]` dynamic segment was v1's). Lives outside `[locale]` like the
// existing background-image route, for the same reason: this isn't a page.
//
// Request order is load-bearing and must never be reordered:
//   1. Host header validation  (DNS-rebinding protection)
//   2. Origin header validation (CSRF/rebinding from a browser context)
//   3. Scheme check: a non-loopback Host must be HTTPS -- bearer keys travel in headers
//   4. requireApiKey            (opaque bearer key -> SessionUser, or throw; 429 for a locked-out IP)
//   5. mcp-handler dispatch (tools/list, tools/call, ...)
//
// Steps 1-3 run before step 4 on purpose: an unauthenticated DNS-rebinding attempt should
// never reach the auth check at all, let alone the tool bodies.
import { createMcpHandler } from 'mcp-handler';
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
  validateHostHeader,
} from '@modelcontextprotocol/server';
import { requireApiKey, UnauthorizedError } from '@/lib/auth-guard';
import { registerMcpTools } from '@/lib/mcp/tools';
import { registerMcpPrompts } from '@/lib/mcp/prompts';
import { MCP_SERVER_INSTRUCTIONS } from '@/lib/mcp/server-instructions';
import { RateLimitedError } from '@/lib/rate-limit';

// Extra hostnames for real (non-loopback) deployments, port-agnostic per
// validateHostHeader's own convention (e.g. "spec.example.com"). Empty by default -- a
// deployment that never sets this only ever accepts loopback traffic, which is the safe
// (fail-closed) default rather than silently trusting whatever Host a client sends.
function configuredExtraHostnames(): string[] {
  return (process.env.MCP_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function jsonRpcErrorResponse(status: number, message: string, extraHeaders?: HeadersInit): Response {
  return Response.json(
    { jsonrpc: '2.0', id: null, error: { code: -32000, message } },
    { status, headers: { 'Content-Type': 'application/json', ...extraHeaders } },
  );
}

// `x-forwarded-proto` is only trustworthy when something in front of this process actually
// terminates TLS and OVERWRITES (never merges) that header before forwarding -- otherwise any
// direct client can set it on a genuine plaintext connection and walk straight through the
// check it exists to enforce. No such proxy exists in this codebase today (see
// docs/system-architecture.md), so trusting the header unconditionally would give a real
// non-loopback deployment false confidence the moment MCP_ALLOWED_HOSTS is set, for exactly the
// downgraded/MITM'd connection this check is meant to stop. Require an explicit, one-time
// operator opt-in -- same shape as auth-guard.ts's ALLOW_DEV_AUTH_FALLBACK gate -- so a header
// is only ever trusted once someone has confirmed that proxy is actually in front of this app.
function trustsForwardedProtoHeader(): boolean {
  return process.env.MCP_TRUST_PROXY_HTTPS_HEADER === '1';
}

// The SDK's Host/Origin helpers are hostname-only (port-agnostic) and scheme-agnostic by
// design -- they answer "is this the right host", not "is this connection secure". Plaintext
// HTTP is fine for loopback (a same-machine MCP client talking to `next dev`), but a bearer
// key traveling to any other host must ride HTTPS. Mirrors the same check
// `@modelcontextprotocol/server`'s own OAuth issuer-URL validator (`checkIssuerUrl`) applies.
function schemeRejectionResponse(request: Request, hostname: string, allowedHostnames: string[]): Response | undefined {
  if (localhostAllowedHostnames().includes(hostname)) return undefined;
  if (!allowedHostnames.includes(hostname)) return undefined; // already rejected by the Host check
  const forwardedProto = request.headers.get('x-forwarded-proto');
  const trustedForwardedHttps = trustsForwardedProtoHeader() && forwardedProto === 'https';
  const isHttps = request.url.startsWith('https://') || trustedForwardedHttps;
  if (isHttps) return undefined;
  return jsonRpcErrorResponse(403, 'Non-loopback host requires HTTPS');
}

async function handle(request: Request): Promise<Response> {
  const allowedHostnames = [...localhostAllowedHostnames(), ...configuredExtraHostnames()];
  const allowedOriginHostnames = [...localhostAllowedOrigins(), ...configuredExtraHostnames()];

  const hostRejection = hostHeaderValidationResponse(request, allowedHostnames);
  if (hostRejection) return hostRejection;

  const originRejection = originValidationResponse(request, allowedOriginHostnames);
  if (originRejection) return originRejection;

  // Safe to assume `ok: true` here -- hostHeaderValidationResponse above already rejected
  // every case where validateHostHeader would return `ok: false`.
  const hostResult = validateHostHeader(request.headers.get('host'), allowedHostnames);
  if (hostResult.ok) {
    const schemeRejection = schemeRejectionResponse(request, hostResult.hostname, allowedHostnames);
    if (schemeRejection) return schemeRejection;
  }

  let actor;
  try {
    actor = await requireApiKey(request);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return jsonRpcErrorResponse(401, 'Unauthorized', { 'WWW-Authenticate': 'Bearer' });
    }
    if (error instanceof RateLimitedError) {
      return jsonRpcErrorResponse(429, error.message, { 'Retry-After': String(error.retryAfterSec) });
    }
    throw error;
  }

  // Built per request (not module-scope) so every tool call closes over the actor THIS
  // request authenticated as -- mcp-handler 2.1.1 already constructs a fresh McpServer per
  // request in stateless mode, so this only adds closure setup, not a new server instance
  // per call. Prompts now take the actor too (2026-09-08-usage-analytics), but only to record
  // who asked for one -- prompt content is still a static script that never reads it (see
  // prompts.ts). Version bumped for the prompt surface this now serves alongside the tools.
  const mcpHandler = createMcpHandler(
    (server) => {
      registerMcpTools(server, actor);
      registerMcpPrompts(server, actor);
    },
    { serverInfo: { name: 'x-frame-spec-agent-access', version: '1.3.0' }, instructions: MCP_SERVER_INSTRUCTIONS },
  );

  return mcpHandler(request);
}

export { handle as GET, handle as POST };
