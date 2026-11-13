// What a caller may say about a typed ingest refusal. Renderer failures get a fixed sentence per
// code: the original text can carry the renderer's address or Playwright internals, so it goes to
// the server log only. Shared by the web routes (web-route.ts) and the MCP tool.
import 'server-only';
import type { IngestError, IngestErrorCode } from '../errors';

const RENDERER_MESSAGES: Partial<Record<IngestErrorCode, string>> = {
  renderer_unavailable: 'The design renderer is unavailable. Try again later.',
  renderer_busy: 'The design renderer is busy. Try again in a moment.',
  render_timeout: 'Rendering the file took too long. Simplify it and try again.',
};

/** The message to show for `error`; logs the original server-side when it is replaced. */
export function ingestErrorMessage(error: IngestError): string {
  const fixed = RENDERER_MESSAGES[error.code];
  if (!fixed) return error.message;
  console.error(`[html-design] ${error.code}: ${error.message}`, error.details ?? []);
  return fixed;
}

/** ingestErrorMessage without the server log (for a second use of the same error). */
export function shownMessage(error: IngestError): string {
  return RENDERER_MESSAGES[error.code] ?? error.message;
}

/** True when the message is a fixed one (the details are then withheld too). */
export function hasFixedMessage(code: IngestErrorCode): boolean {
  return code in RENDERER_MESSAGES;
}
