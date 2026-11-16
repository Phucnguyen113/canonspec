// Logo B: a rounded screen frame with a `//` inside -- the spec lives in the design and reads like
// code, for people and for coding agents alike. Coordinates are on a 32-unit grid; every drawing of
// the mark (BrandMark, app/icon.svg, the OG card, docs/images/readme/logo.svg) uses these numbers.
export const BRAND_GLYPH = {
  frame: { x: 4, y: 6, width: 24, height: 20, rx: 4, strokeWidth: 2.4 },
  slashes: [
    [11.5, 21, 14.5, 12],
    [17.5, 21, 20.5, 12],
  ] as const,
  slashWidth: 2.6,
} as const;

// The tile form (favicon, OG card, README): the glyph at 80% on an emerald rounded square.
export const BRAND_TILE = {
  background: '#10b981',
  glyph: '#022c22',
  radius: 7,
  glyphTransform: 'translate(3.2 3.2) scale(0.8)',
} as const;
