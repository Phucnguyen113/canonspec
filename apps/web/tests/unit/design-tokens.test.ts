import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast, hue, isColor, lightDarkArgs, over, readTokens } from './support/color';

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

  // light-dark() takes colours only. Wrapping whole shadow lists in it makes the declaration
  // invalid at computed-value time, and box-shadow silently falls back to none.
  it('every light-dark() in a shadow token takes colours only', () => {
    const shadows = [...globalsCss.matchAll(/--shadow-[a-z-]+\s*:\s*([^;]+);/g)].map((m) => m[1]);
    expect(shadows.length).toBeGreaterThan(0);
    const bad = shadows.flatMap((v) => lightDarkArgs(v).flat().filter((arg) => !isColor(arg)));
    expect(bad).toEqual([]);
  });

  // Tags and eyebrows are mono; without Japanese faces in the chain a ja label falls to the
  // system's monospace CJK font (MS Gothic, Osaka-Mono) next to Hiragino / Noto body text.
  it('every font stack carries the Japanese faces before its generic family', () => {
    for (const name of ['sans', 'mono']) {
      const stack = new RegExp(`--font-${name}:([^;]+);`).exec(globalsCss)?.[1] ?? '';
      expect(stack, name).toContain('"Hiragino Kaku Gothic ProN"');
      expect(stack, name).toContain('"Noto Sans JP"');
    }
  });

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

// The viewer (packages/viewer/src/styles.ts) carries its own copy of the palette by value: the
// exported HTML has no app stylesheet to var() into. A copy drifts unless something compares it.
describe('viewer and export palette', () => {
  const REPO = path.resolve(WEB, '../..');
  const stylesTs = fs.readFileSync(path.join(REPO, 'packages/viewer/src/styles.ts'), 'utf8');

  it('viewer tokens mirror the app tokens by value', () => {
    const sv = readTokens(stylesTs, '--sv-');
    const mirrored = ['surface', 'surface-2', 'ink', 'ink-muted', 'ink-faint', 'line', 'line-strong',
      'accent', 'accent-strong', 'accent-text', 'accent-soft', 'on-accent'];
    for (const k of mirrored) expect(sv[k], `--sv-${k}`).toEqual(t[k]);
  });

  it('the viewer chip fallback takes white text at 4.5:1', () => {
    const sv = readTokens(stylesTs, '--sv-');
    expect(contrast('#ffffff', sv['accent-chip'].dark)).toBeGreaterThanOrEqual(4.5);
  });

  it('no violet-era colour is left in the viewer or the export chrome', () => {
    const OLD = ['#0a0a0f', '#131320', '#1e1e30', '#242438', '#383852', '#ecebf5', '#a5a2bd', '#6e6b88',
      '#c4b5fd', '#5b4ccc', '#6655d8', '#b3a8f5', 'rgba(139,92,246', 'rgba(124, 108, 232'];
    const files = ['packages/viewer/src/styles.ts', 'apps/web/src/lib/export/render-html.ts',
      'apps/web/src/lib/export/render-index-html.ts', 'apps/web/src/lib/export/render-flow-html.ts'];
    const found = files.flatMap((f) => {
      const src = fs.readFileSync(path.join(REPO, f), 'utf8').toLowerCase();
      return OLD.filter((c) => src.includes(c)).map((c) => `${f}: ${c}`);
    });
    expect(found).toEqual([]);
  });
});

// The mono `// screens` labels above page titles (docs/design-system.md, component classes).
it('every locale has the same Eyebrow labels', () => {
  const keys = ['changeRequests', 'flows', 'guide', 'projects', 'questions', 'screens', 'settings', 'sharedSpecs', 'source', 'teams'];
  for (const locale of ['en', 'vi', 'ja']) {
    const messages = JSON.parse(fs.readFileSync(path.join(WEB, `messages/${locale}.json`), 'utf8'));
    expect(Object.keys(messages.Eyebrow ?? {}).sort(), locale).toEqual(keys);
  }
});
