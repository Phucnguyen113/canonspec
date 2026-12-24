import { describe, expect, it } from 'vitest';
import { buildDesignOverlaySvg, type DesignOverlayItem } from '../render-design-overlay';

function overlayItem(badge: number, bbox: DesignOverlayItem['bbox']): DesignOverlayItem {
  return { badge, bbox };
}

describe('buildDesignOverlaySvg', () => {
  it('converts bbox fractions to pixels against the target image size', () => {
    const svg = buildDesignOverlaySvg({
      width: 1000,
      height: 800,
      items: [overlayItem(1, { x: 0.5, y: 0.25, w: 0.25, h: 0.1 })],
    });

    expect(svg).toContain('x="500.00" y="200.00" width="250.00" height="80.00"');
  });

  it('renders the same fractions correctly at a different output scale', () => {
    const bbox = { x: 0.5, y: 0.25, w: 0.25, h: 0.1 };
    const half = buildDesignOverlaySvg({ width: 500, height: 400, items: [overlayItem(1, bbox)] });

    // The scale-invariance the whole composite-after-downscale design depends on.
    expect(half).toContain('x="250.00" y="100.00" width="125.00" height="40.00"');
  });

  it('sizes the svg canvas to the requested dimensions', () => {
    const svg = buildDesignOverlaySvg({ width: 1568, height: 900, items: [] });

    expect(svg).toContain('width="1568.00"');
    expect(svg).toContain('height="900.00"');
    expect(svg).toContain('viewBox="0 0 1568.00 900.00"');
  });

  it('draws a chip carrying each badge number', () => {
    const svg = buildDesignOverlaySvg({
      width: 400,
      height: 400,
      items: [overlayItem(7, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }), overlayItem(128, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 })],
    });

    expect(svg).toContain('>7</text>');
    expect(svg).toContain('>128</text>');
  });

  it('draws both items when two share a badge number (badgeNumber has no uniqueness constraint)', () => {
    const svg = buildDesignOverlaySvg({
      width: 400,
      height: 400,
      items: [overlayItem(2, { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }), overlayItem(2, { x: 0.6, y: 0.6, w: 0.1, h: 0.1 })],
    });

    expect(svg.match(/>2<\/text>/g)).toHaveLength(2);
    expect(svg).toContain('x="40.00" y="40.00"');
    expect(svg).toContain('x="240.00" y="240.00"');
  });

  it('keeps the chip on-canvas for an out-of-range bbox but leaves the rect unclamped', () => {
    const svg = buildDesignOverlaySvg({
      width: 400,
      height: 400,
      items: [overlayItem(3, { x: 1.4, y: -0.2, w: 0.1, h: 0.1 })],
    });

    // Rect keeps the real (off-frame) coordinates -- the viewport clips it.
    expect(svg).toContain('x="560.00" y="-80.00"');
    // Chip is pulled inside the image so the badge is never invisible.
    const chip = svg.match(/<circle cx="([\d.]+)" cy="([\d.]+)"/);
    expect(chip).not.toBeNull();
    const cx = Number(chip?.[1]);
    const cy = Number(chip?.[2]);
    expect(cx).toBeGreaterThanOrEqual(0);
    expect(cx).toBeLessThanOrEqual(400);
    expect(cy).toBeGreaterThanOrEqual(0);
    expect(cy).toBeLessThanOrEqual(400);
  });

  it('skips an item with a non-finite bbox component instead of emitting NaN', () => {
    const svg = buildDesignOverlaySvg({
      width: 400,
      height: 400,
      items: [
        overlayItem(1, { x: Number.NaN, y: 0.1, w: 0.1, h: 0.1 }),
        overlayItem(2, { x: 0.1, y: 0.1, w: Number.POSITIVE_INFINITY, h: 0.1 }),
        overlayItem(3, { x: 0.2, y: 0.2, w: 0.1, h: 0.1 }),
      ],
    });

    expect(svg).not.toContain('NaN');
    expect(svg).not.toContain('Infinity');
    expect(svg).toContain('>3</text>');
    expect(svg).not.toContain('>1</text>');
    expect(svg).not.toContain('>2</text>');
  });

  it('returns a valid empty svg with no rect for an empty item list', () => {
    const svg = buildDesignOverlaySvg({ width: 100, height: 100, items: [] });

    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect(svg).not.toContain('<rect');
  });

  it('is deterministic and orders by badge regardless of input order', () => {
    const items = [overlayItem(9, { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }), overlayItem(4, { x: 0.5, y: 0.5, w: 0.1, h: 0.1 })];
    const params = { width: 300, height: 300, items };

    const first = buildDesignOverlaySvg(params);
    const second = buildDesignOverlaySvg(params);
    const reversed = buildDesignOverlaySvg({ ...params, items: [...items].reverse() });

    expect(first).toBe(second);
    expect(first).toBe(reversed);
    expect(first.indexOf('>4</text>')).toBeLessThan(first.indexOf('>9</text>'));
  });

  it('separates the chips of two items sharing a bbox corner', () => {
    // The production case: two items with identical top-left corners drew one chip entirely
    // underneath the other, and an image offers no hover or click to recover the hidden one.
    const svg = buildDesignOverlaySvg({
      width: 400,
      height: 400,
      items: [overlayItem(20, { x: 0.5, y: 0.5, w: 0.2, h: 0.05 }), overlayItem(22, { x: 0.5, y: 0.5, w: 0.4, h: 0.2 })],
    });

    const chips = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => ({
      cx: Number(m[1]),
      cy: Number(m[2]),
    }));
    expect(chips).toHaveLength(2);
    expect(Math.hypot(chips[0].cx - chips[1].cx, chips[0].cy - chips[1].cy)).toBeGreaterThanOrEqual(26);
  });

  it('tethers a displaced chip back to its own corner with a leader line', () => {
    const svg = buildDesignOverlaySvg({
      width: 400,
      height: 400,
      items: [overlayItem(1, { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }), overlayItem(2, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 })],
    });

    // One displaced chip -> exactly one leader, drawn as a halo/accent pair from the shared
    // corner (200,200) out to wherever the chip landed.
    expect(svg.match(/<line /g)).toHaveLength(2);
    expect(svg).toContain('x1="200.00" y1="200.00"');
  });

  it('draws no leader line when no chip had to move', () => {
    const svg = buildDesignOverlaySvg({
      width: 400,
      height: 400,
      items: [overlayItem(1, { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }), overlayItem(2, { x: 0.7, y: 0.7, w: 0.1, h: 0.1 })],
    });

    expect(svg).not.toContain('<line ');
  });
});

describe('preview variant', () => {
  const stored = overlayItem(1, { x: 0.1, y: 0.1, w: 0.2, h: 0.1 });
  const preview: DesignOverlayItem = { bbox: { x: 0.5, y: 0.5, w: 0.2, h: 0.1 }, variant: 'preview' };

  it('leaves output byte-identical when no preview item is present', () => {
    const withoutVariant = buildDesignOverlaySvg({ width: 800, height: 600, items: [stored] });
    const withExplicitAnchored = buildDesignOverlaySvg({ width: 800, height: 600, items: [{ ...stored, variant: 'anchored' }] });

    expect(withExplicitAnchored).toBe(withoutVariant);
  });

  it('draws a preview box dashed and in a different hue from stored anchors', () => {
    const svg = buildDesignOverlaySvg({ width: 800, height: 600, items: [stored, preview] });

    expect(svg).toContain('stroke="#1b6ac9"');
    expect(svg).toContain('stroke-dasharray="10 6"');
    // The stored box keeps the solid accent treatment -- the two must not converge.
    expect(svg).toContain('stroke="#b8232c" stroke-width="2"/>');
    expect(svg).not.toContain('stroke="#b8232c" stroke-width="2" stroke-dasharray');
  });

  it('gives a preview box no chip -- it has no badge to match against any spec text', () => {
    const previewOnly = buildDesignOverlaySvg({ width: 800, height: 600, items: [preview] });

    expect(previewOnly).toContain('stroke-dasharray');
    expect(previewOnly).not.toContain('<circle');
    expect(previewOnly).not.toContain('<text');
  });

  it('does not shift where a stored item\'s chip lands', () => {
    const alone = buildDesignOverlaySvg({ width: 800, height: 600, items: [stored] });
    const withPreview = buildDesignOverlaySvg({ width: 800, height: 600, items: [stored, preview] });

    const chipOf = (svg: string) => svg.match(/<circle[^>]*>/)?.[0];
    expect(chipOf(withPreview)).toBe(chipOf(alone));
  });

  it('draws the preview last so an overlapping stored box cannot hide it', () => {
    const overlapping: DesignOverlayItem = { bbox: stored.bbox, variant: 'preview' };
    const svg = buildDesignOverlaySvg({ width: 800, height: 600, items: [overlapping, stored] });

    expect(svg.indexOf('stroke-dasharray')).toBeGreaterThan(svg.lastIndexOf('<circle'));
  });

  it('renders an out-of-range preview bbox verbatim, no clamping', () => {
    const svg = buildDesignOverlaySvg({ width: 800, height: 600, items: [{ bbox: { x: -0.1, y: 1.2, w: 0.2, h: 0.1 }, variant: 'preview' }] });

    expect(svg).toContain('x="-80.00" y="720.00"');
  });

  it('skips a preview box with a non-finite coordinate instead of emitting NaN markup', () => {
    const svg = buildDesignOverlaySvg({ width: 800, height: 600, items: [{ bbox: { x: Number.NaN, y: 0.1, w: 0.2, h: 0.1 }, variant: 'preview' }] });

    expect(svg).not.toContain('NaN');
    expect(svg).not.toContain('<rect');
  });

  it('skips an anchored item with no badge rather than drawing a numberless chip', () => {
    const svg = buildDesignOverlaySvg({ width: 800, height: 600, items: [{ bbox: stored.bbox }] });

    expect(svg).not.toContain('<rect');
    expect(svg).not.toContain('<circle');
  });
});

describe('buildDesignOverlaySvg with a label', () => {
  const bbox = { x: 0.1, y: 0.1, w: 0.2, h: 0.1 };
  it('draws the label in a pill instead of the badge number', () => {
    const svg = buildDesignOverlaySvg({ width: 1000, height: 800, items: [{ badge: 3, label: 'UI-6', bbox }] });
    expect(svg).toContain('>UI-6</text>');
    expect(svg).not.toContain('>3</text>');
    expect(svg).toContain('rx="13"');
  });
  it('escapes markup in a label', () => {
    const svg = buildDesignOverlaySvg({ width: 1000, height: 800, items: [{ badge: 3, label: '<b>&', bbox }] });
    expect(svg).toContain('&lt;b&gt;&amp;');
    expect(svg).not.toContain('<b>');
  });
  it('is unchanged without a label', () => {
    const svg = buildDesignOverlaySvg({ width: 1000, height: 800, items: [{ badge: 3, bbox }] });
    expect(svg).toContain('>3</text>');
    expect(svg).toContain('<circle');
  });
});
