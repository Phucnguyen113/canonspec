// What the screenshots of one render may add up to (limits.ts): device pixels, charged before
// each capture so an over-budget one is never taken, and PNG bytes, charged after each (a PNG's
// size is only known once encoded). Either running out rejects the whole render.
import { IngestError } from '../errors';
import { HTML_DEVICE_SCALE, HTML_MAX_RENDER_DEVICE_PIXELS, HTML_MAX_RENDER_PNG_BYTES } from './limits';

export const SCREENSHOT_BUDGET_DETAIL = 'design too large — split into fewer or smaller sections';

export class ScreenshotBudget {
  private pixels = 0;
  private bytes = 0;

  /** Before capturing `rect` (CSS px) at `scale`. */
  chargePixels(rect: { w: number; h: number }, scale: number = HTML_DEVICE_SCALE): void {
    const pixels = Math.ceil(rect.w * scale) * Math.ceil(rect.h * scale);
    if (this.pixels + pixels > HTML_MAX_RENDER_DEVICE_PIXELS) throw tooLarge();
    this.pixels += pixels;
  }

  /** After a capture produced `bytes` of PNG. */
  chargeBytes(bytes: number): void {
    this.bytes += bytes;
    if (this.bytes > HTML_MAX_RENDER_PNG_BYTES) throw tooLarge();
  }
}

function tooLarge(): IngestError {
  return new IngestError('html_rejected', 'The design is too large to render: split it into fewer or smaller sections.', [SCREENSHOT_BUDGET_DETAIL]);
}
