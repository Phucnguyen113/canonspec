// What a caller may say about a typed ingest refusal. Renderer failures get a fixed sentence per
// code: the original text can carry the renderer's address or Playwright internals, so it goes to
// the server log only. Shared by the web routes (web-route.ts) and the MCP tool.
import 'server-only';
import type { IngestError, IngestErrorCode } from '../errors';
import { RENDERER_DISABLED_MESSAGE, RENDERER_DOWNLOADING_MESSAGE, RENDERER_FAILED_MESSAGE } from './config';

const RENDERER_MESSAGES: Partial<Record<IngestErrorCode, string>> = {
  renderer_unavailable: 'The design renderer is unavailable. Try again later.',
  renderer_busy: 'The design renderer is busy. Try again in a moment.',
  render_timeout: 'Rendering the file took too long. Simplify it and try again.',
};

/** The packaged CLI's renderer download state, when that is why the renderer cannot be reached:
 * these sentences carry no internals, so they are shown as they are. */
export function rendererDownloadReason(error: IngestError): 'downloading' | 'failed' | 'disabled' | null {
  if (error.code !== 'renderer_unavailable') return null;
  if (error.message === RENDERER_DOWNLOADING_MESSAGE) return 'downloading';
  if (error.message === RENDERER_FAILED_MESSAGE) return 'failed';
  if (error.message === RENDERER_DISABLED_MESSAGE) return 'disabled';
  return null;
}

/** The message to show for `error`; logs the original server-side when it is replaced. */
export function ingestErrorMessage(error: IngestError): string {
  if (rendererDownloadReason(error)) return error.message;
  const fixed = RENDERER_MESSAGES[error.code];
  if (!fixed) return error.message;
  console.error(`[html-design] ${error.code}: ${error.message}`, error.details ?? []);
  return fixed;
}

/** ingestErrorMessage without the server log (for a second use of the same error). */
export function shownMessage(error: IngestError): string {
  if (rendererDownloadReason(error)) return error.message;
  return RENDERER_MESSAGES[error.code] ?? error.message;
}

/** True when the message is a fixed one (the details are then withheld too). */
export function hasFixedMessage(code: IngestErrorCode): boolean {
  return code in RENDERER_MESSAGES;
}
