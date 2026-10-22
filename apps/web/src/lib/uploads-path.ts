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
