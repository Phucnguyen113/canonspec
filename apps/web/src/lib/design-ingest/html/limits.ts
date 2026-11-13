// Size limits for uploaded designs (image and HTML). The one place these numbers live: the scan,
// the renderer and the forms all import them from here.

// Uploaded image (PNG/JPEG).
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_MAX_EDGE = 16384;

// Uploaded HTML file: static scan (html/scan.ts).
export const HTML_MAX_BYTES = 5 * 1024 * 1024;
export const HTML_MAX_SECTIONS = 20;
export const HTML_MAX_ELEMENTS = 20_000;
export const HTML_MAX_DEPTH = 256;
/** How many violations one scan reports; the rest are dropped so a hostile file can't produce a huge error. */
export const HTML_MAX_VIOLATIONS = 50;
/** Same idea for warnings (e.g. one per relative URL). */
export const HTML_MAX_WARNINGS = 50;

/** Design labels (data-design, <title>, file name, image label) as stored and shown. */
export const HTML_LABEL_MAX = 200;

/** `label` cut to HTML_LABEL_MAX UTF-16 units, never leaving half a surrogate pair. */
export function capLabel(label: string): string {
  if (label.length <= HTML_LABEL_MAX) return label;
  const cut = label.slice(0, HTML_LABEL_MAX);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

// Rendering.
export const HTML_MAX_SECTION_CSS_HEIGHT = 8000;
export const HTML_WIDTH_MIN = 320;
export const HTML_WIDTH_MAX = 2560;
export const HTML_WIDTH_DEFAULT = 1440;
export const HTML_DEVICE_SCALE = 2;
/** Default for HTML_DESIGN_RENDER_TIMEOUT_MS: one whole render pass. */
export const HTML_RENDER_TIMEOUT_MS = 20_000;
/** What one render may hand back from the page, across all its sections together: elements, and
 * characters in their strings (text, attributes, paths). Bounds the app's memory per render. */
export const HTML_MAX_RENDER_ELEMENTS = HTML_MAX_ELEMENTS;
export const HTML_MAX_RENDER_CHARS = 2_000_000;
/** Screenshots of one render, all sections together: device pixels (checked before each capture,
 * from the clipped rect × HTML_DEVICE_SCALE²) and PNG bytes (checked after each). Bounds what a
 * page painting noise can make the app hold. */
export const HTML_MAX_RENDER_DEVICE_PIXELS = 160_000_000;
export const HTML_MAX_RENDER_PNG_BYTES = 64 * 1024 * 1024;
/** Renders waiting behind the one that is running; a full queue refuses with "busy". */
export const RENDER_QUEUE_MAX_WAITING = 3;

// The app fetching allowlisted CDN resources on the page's behalf.
export const FETCH_MAX_BYTES = 5 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 5000;
export const FETCH_MAX_REDIRECTS = 3;
/** One render's CDN fetches together (spec §4 layer 4): at most this many at a time, this many
 * requests and this many body bytes in all. Passing the count or the bytes rejects the render. */
export const HTML_FETCH_MAX_CONCURRENT = 6;
export const HTML_FETCH_MAX_REQUESTS = 200;
export const HTML_FETCH_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
