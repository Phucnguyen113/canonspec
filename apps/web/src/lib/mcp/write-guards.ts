// Shared role-gate + fingerprint-error plumbing for MCP write tools (2026-08-27-
// mcp-write-tools, phase 1). Split from tools.ts/write-tools.ts because both the read
// registrar's future write counterpart and every phase-2 core need the same two primitives:
// "is this actor allowed to write" and "what does a stale-fingerprint rejection look like".
import 'server-only';
import type { CallToolResult } from '@modelcontextprotocol/server';

// Business failures (forbidden role, stale fingerprint) are returned as an `isError: true`
// tool result -- same posture as tools.ts's own businessError, never a thrown protocol-level
// JSON-RPC error (reserved for transport/auth failures route.ts handles before a tool body
// ever runs).
export function businessError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

// Thrown by a phase-2 core's in-transaction fingerprint check when the caller's
// `expectedFingerprint` no longer matches the screen's current content. Never let this
// escape a tool body uncaught -- always map it to `staleFingerprintBusinessError()` before
// returning. Message is a stable snake_case TOKEN (not prose) on purpose: cores collapse
// every thrown error into a plain `{success:false, error: string}` ActionResult (they can't
// return an Error instance across that boundary), so write-tools.ts's error-mapping switch
// pattern-matches this exact string to recover "this was specifically a stale fingerprint"
// rather than fuzzy-matching prose.
export class StaleFingerprintError extends Error {
  constructor() {
    super('stale_fingerprint');
    this.name = 'StaleFingerprintError';
  }
}

export function staleFingerprintBusinessError(): CallToolResult {
  return businessError(
    'stale fingerprint: the screen changed since you read it -- call get_screen_spec again and retry with the new contentFingerprint',
  );
}

/** Thrown by update_shared_spec's in-transaction version check (shared-spec-core.ts,
 * 2026-08-29-shared-spec-reuse phase 7) when `expectedSharedSpecVersion` no longer matches
 * `SharedSpec.updatedAt`. A SEPARATE token from StaleFingerprintError above, deliberately: a
 * SharedSpec update fans out across N screens, none of which has its OWN `expectedFingerprint`
 * cover the OTHER N-1 -- this is the first write in the system where "re-read the screen" is
 * not the right recovery instruction. The business error text says so explicitly (re-read the
 * *shared spec*, not a screen). */
export class StaleSharedSpecVersionError extends Error {
  constructor() {
    super('stale_shared_spec_version');
    this.name = 'StaleSharedSpecVersionError';
  }
}

export function staleSharedSpecVersionBusinessError(): CallToolResult {
  return businessError(
    'stale shared spec version: this shared spec changed since you last read it -- re-read it (via the response of the ' +
      'create_shared_spec/link_shared_spec/update_shared_spec call that gave you its id) and retry with the current updatedAt',
  );
}
