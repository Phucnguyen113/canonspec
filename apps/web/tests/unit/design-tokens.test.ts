import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast, hue, over, readTokens } from './support/color';

// The colour contract of docs/design-system.md, measured instead of trusted: every pair that
// carries text clears its floor in BOTH themes, the three text tiers stay ordered, and nothing
// paints white text on the emerald fill (2.5:1 on the dark accent).

const WEB = path.resolve(__dirname, '../..');
const globalsCss = fs.readFileSync(path.join(WEB, 'src/app/globals.css'), 'utf8');
const t = readTokens(globalsCss, '--color-');

describe('colour tokens', () => {
  for (const side of ['light', 'dark'] as const) {
    describe(side, () => {
      const v = (name: string) => {
        const pair = t[name];
        if (!pair) throw new Error(`missing token --color-${name}`);
        return pair[side];
      };

      it('text on the accent fill clears 4.5:1', () => {
        expect(contrast(v('on-accent'), v('accent'))).toBeGreaterThanOrEqual(4.5);
      });
      it('text on the accent hover fill clears 4.5:1', () => {
        expect(contrast(v('on-accent'), v('accent-strong'))).toBeGreaterThanOrEqual(4.5);
      });
      it('accent-text clears 4.5:1 on canvas and surface', () => {
        expect(contrast(v('accent-text'), v('canvas'))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(v('accent-text'), v('surface'))).toBeGreaterThanOrEqual(4.5);
      });
      it('accent-text clears 4.5:1 on accent-soft over surface', () => {
        expect(contrast(v('accent-text'), over(v('accent-soft'), v('surface')))).toBeGreaterThanOrEqual(4.5);
      });
      it('ink-muted clears 4.5:1 on surface; ink-faint clears 3.5:1 on canvas', () => {
        expect(contrast(v('ink-muted'), v('surface'))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(v('ink-faint'), v('canvas'))).toBeGreaterThanOrEqual(3.5);
      });
      it('text tiers stay ordered ink > muted > faint on canvas', () => {
        const ink = contrast(v('ink'), v('canvas'));
        const muted = contrast(v('ink-muted'), v('canvas'));
        const faint = contrast(v('ink-faint'), v('canvas'));
        expect(ink).toBeGreaterThan(muted);
        expect(muted).toBeGreaterThan(faint);
      });
      it('positive-text clears 4.5:1 on positive-soft over surface', () => {
        expect(contrast(v('positive-text'), over(v('positive-soft'), v('surface')))).toBeGreaterThanOrEqual(4.5);
      });
      it('positive hue sits at least 25° from the accent', () => {
        expect(Math.abs(hue(v('positive-text')) - hue(v('accent-text')))).toBeGreaterThanOrEqual(25);
      });
    });
  }

  it('the dark canvas is zinc-950', () => {
    expect(t.canvas.dark).toBe('#09090b');
  });
});

function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? tsxFiles(p) : p.endsWith('.tsx') ? [p] : [];
  });
}

it('no component puts white text on an accent fill', () => {
  const offenders: string[] = [];
  for (const file of tsxFiles(path.join(WEB, 'src'))) {
    const src = fs.readFileSync(file, 'utf8');
    // Every quoted or template string: a class list that pairs the fill with white text.
    for (const [lit] of src.matchAll(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g)) {
      if (/\bbg-accent(?![-/\w])/.test(lit) && /\btext-white\b/.test(lit)) offenders.push(`${path.relative(WEB, file)}: ${lit}`);
    }
  }
  expect(offenders).toEqual([]);
});
