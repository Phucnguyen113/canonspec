// Where design PNGs live: outside `public/` so they are only ever served through the
// session-checked background route (app/api/screens/[screenId]/designs/[designId]/background).
// UPLOADS_DIR exists for the unit harness (a temp dir per run); production never sets it, so
// the path stays `<cwd>/uploads` exactly as before this helper existed.
// Kept free of `server-only` so the instance backup CLI (plain tsx) can share it.
import path from 'node:path';

export function uploadsRoot(): string {
  return process.env.UPLOADS_DIR || path.join(process.cwd(), 'uploads');
}

export function designImagePath(screenId: string, designId: string): string {
  return path.join(uploadsRoot(), screenId, `${designId}.png`);
}

/** A design revision's PNG (design history): a copy of the design image as it was then. */
export function designRevisionImagePath(screenId: string, revisionId: string): string {
  return path.join(uploadsRoot(), screenId, 'rev', `${revisionId}.png`);
}

/** The original file behind HTML designs, stored once per content (`sha256` hex of its bytes)
 * and per screen. Read back through get_design_html (and the web download of it); the raw path is
 * never served. */
export function designHtmlPath(screenId: string, sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`not a sha256 hex digest: ${sha256.slice(0, 80)}`);
  return path.join(uploadsRoot(), screenId, 'html', `${sha256}.html`);
}
