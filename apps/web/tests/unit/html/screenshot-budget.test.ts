// The per-render screenshot budget (R16): device pixels before each capture, PNG bytes after.
import { describe, expect, it } from 'vitest';
import { IngestError } from '@/lib/design-ingest/errors';
import { HTML_MAX_RENDER_DEVICE_PIXELS, HTML_MAX_RENDER_PNG_BYTES } from '@/lib/design-ingest/html/limits';
import { SCREENSHOT_BUDGET_DETAIL, ScreenshotBudget } from '@/lib/design-ingest/html/screenshot-budget';

function refusal(fn: () => void): IngestError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(IngestError);
    return error as IngestError;
  }
  throw new Error('expected an IngestError');
}

describe('ScreenshotBudget', () => {
  it('charges device pixels (CSS px × scale²) across sections, refusing the one that passes the limit', () => {
    const budget = new ScreenshotBudget();
    // 2560 × 8000 CSS px at 2x = 81,920,000 device px: one fits, a second does not.
    budget.chargePixels({ w: 2560, h: 8000 }, 2);
    const error = refusal(() => budget.chargePixels({ w: 2560, h: 8000 }, 2));
    expect(error.code).toBe('html_rejected');
    expect(error.details).toEqual([SCREENSHOT_BUDGET_DETAIL]);
  });

  it('allows exactly the pixel limit, and a refused charge does not count', () => {
    const budget = new ScreenshotBudget();
    budget.chargePixels({ w: HTML_MAX_RENDER_DEVICE_PIXELS / 1000, h: 1000 }, 1);
    refusal(() => budget.chargePixels({ w: 1, h: 1 }, 1));
    expect(() => budget.chargePixels({ w: 0, h: 0 }, 1)).not.toThrow();
  });

  it('rounds fractional device sizes up, as the screenshot does', () => {
    const budget = new ScreenshotBudget();
    budget.chargePixels({ w: HTML_MAX_RENDER_DEVICE_PIXELS / 2 - 1, h: 0.5 }, 2); // (limit - 2) × 1
    refusal(() => budget.chargePixels({ w: 1, h: 1.2 }, 2)); // 2 × 3
  });

  it('charges PNG bytes cumulatively, refusing once the total passes the limit', () => {
    const budget = new ScreenshotBudget();
    budget.chargeBytes(HTML_MAX_RENDER_PNG_BYTES / 2);
    budget.chargeBytes(HTML_MAX_RENDER_PNG_BYTES / 2); // exactly the limit
    const error = refusal(() => budget.chargeBytes(1));
    expect(error.code).toBe('html_rejected');
    expect(error.details).toEqual([SCREENSHOT_BUDGET_DETAIL]);
  });
});
