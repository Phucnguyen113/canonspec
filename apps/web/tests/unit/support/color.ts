// Colour helpers for the design-token tests: parse `light-dark()` tokens out of a stylesheet,
// and measure WCAG 2.x contrast. Pure functions, no DOM.

export type TokenPair = { light: string; dark: string };

/**
 * Every `<prefix>name: value;` declaration in `css`. `light-dark(a, b)` splits into the two
 * sides; a single value fills both. Later declarations win, as in CSS.
 */
export function readTokens(css: string, prefix: '--color-' | '--sv-'): Record<string, TokenPair> {
  const out: Record<string, TokenPair> = {};
  const re = new RegExp(`${prefix.replace(/-/g, '\\-')}([a-z0-9-]+)\\s*:\\s*([^;]+);`, 'g');
  for (const [, name, raw] of css.matchAll(re)) {
    const value = raw.trim();
    const ld = /^light-dark\(([\s\S]*)\)$/.exec(value);
    if (ld) {
      const [light, dark] = splitTopLevel(ld[1]);
      out[name] = { light: norm(light), dark: norm(dark) };
    } else {
      out[name] = { light: norm(value), dark: norm(value) };
    }
  }
  return out;
}

function splitTopLevel(s: string): [string, string] {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    else if (s[i] === ',' && depth === 0) return [s.slice(0, i), s.slice(i + 1)];
  }
  throw new Error(`light-dark() without two arguments: ${s}`);
}

const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();

type Rgba = [number, number, number, number];

function parse(color: string): Rgba {
  const c = norm(color);
  const hex = /^#([0-9a-f]{6})$/.exec(c);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as Rgba;
  const fn = /^rgba?\(([^)]+)\)$/.exec(c);
  if (fn) {
    const [r, g, b, a = '1'] = fn[1].split(',').map((p) => p.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  throw new Error(`unsupported colour: ${color}`);
}

const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** `rgba` composited over an opaque `base`, as hex. An opaque colour comes back unchanged. */
export function over(rgba: string, base: string): string {
  const [r, g, b, a] = parse(rgba);
  const [R, G, B] = parse(base);
  return toHex([r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)]);
}

function luminance(hex: string): number {
  const [r, g, b] = parse(hex)
    .slice(0, 3)
    .map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio. A translucent `fg` is composited over `bg` first. */
export function contrast(fg: string, bg: string): number {
  const [hi, lo] = [luminance(over(fg, bg)), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** HSL hue in degrees, 0–360. */
export function hue(color: string): number {
  const [r, g, b] = parse(color).slice(0, 3).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/** True when `value` is a colour this module can parse (#rrggbb, rgb(), rgba()) or `transparent`. */
export function isColor(value: string): boolean {
  if (norm(value) === 'transparent') return true;
  try {
    parse(value);
    return true;
  } catch {
    return false;
  }
}

/** The two arguments of every `light-dark(...)` call inside `value`, nested parentheses respected. */
export function lightDarkArgs(value: string): [string, string][] {
  const out: [string, string][] = [];
  let from = 0;
  for (;;) {
    const start = value.indexOf('light-dark(', from);
    if (start < 0) return out;
    let depth = 0;
    let end = start + 'light-dark('.length - 1;
    for (; end < value.length; end++) {
      if (value[end] === '(') depth++;
      else if (value[end] === ')' && --depth === 0) break;
    }
    const [a, b] = splitTopLevel(value.slice(start + 'light-dark('.length, end));
    out.push([a.trim(), b.trim()]);
    from = end + 1;
  }
}
