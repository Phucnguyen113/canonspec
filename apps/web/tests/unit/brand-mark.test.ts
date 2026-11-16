import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND_GLYPH, BRAND_TILE } from '@/lib/brand-glyph';

const repo = path.resolve(__dirname, '../../../..');
const read = (p: string) => readFileSync(path.join(repo, p), 'utf8');

// The glyph's own markup, in the coordinates of its 32-unit grid.
function glyphMarkup(svg: string) {
  const { frame, slashes } = BRAND_GLYPH;
  const rect = new RegExp(
    `<rect x="${frame.x}" y="${frame.y}" width="${frame.width}" height="${frame.height}" rx="${frame.rx}"[^>]*stroke-width="${frame.strokeWidth}"`,
  );
  expect(svg).toMatch(rect);
  for (const [x1, y1, x2, y2] of slashes) {
    expect(svg).toContain(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`);
  }
}

describe('logo B: a screen with // inside', () => {
  it.each(['apps/web/src/app/icon.svg', 'docs/images/readme/logo.svg'])('%s draws the glyph on the emerald tile', (file) => {
    const svg = read(file);
    glyphMarkup(svg);
    expect(svg).toContain(`fill="${BRAND_TILE.background}"`);
    expect(svg).toContain(`stroke="${BRAND_TILE.glyph}"`);
    expect(svg).toContain(`transform="${BRAND_TILE.glyphTransform}"`);
    expect(svg).not.toMatch(/#4f46e5/i);
  });

  it('the app draws its mark through BrandMark, not a copied old glyph', () => {
    for (const file of ['apps/web/src/components/app-sidebar.tsx', 'apps/web/src/app/[locale]/signin/page.tsx']) {
      const src = read(file);
      expect(src).toContain('<BrandMark');
      expect(src).not.toContain('<rect x="6" y="6" width="8" height="8"');
    }
  });

  it('both sign-in variants (GitHub and local) show the mark', () => {
    const src = read('apps/web/src/app/[locale]/signin/page.tsx');
    expect(src.match(/<BrandMark /g)?.length).toBe(2);
  });

  it('the OG card draws the same tile', () => {
    const src = read('apps/web/src/app/[locale]/opengraph-image.tsx');
    expect(src).toContain('BRAND_GLYPH');
    expect(src).toContain('BRAND_TILE');
  });
});
