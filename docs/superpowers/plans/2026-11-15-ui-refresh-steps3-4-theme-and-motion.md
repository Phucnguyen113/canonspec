# UI Refresh Steps 3–4: Pest-style Theme and Motion — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the web app as a dark-first, emerald-accented, Pest-like UI (tokens, fonts, theme default, style details) and add front-screen effects plus short work-screen motion.

**Architecture:** All colour lives in `apps/web/src/app/globals.css` tokens; the viewer (`packages/viewer/src/styles.ts`) and the export HTML chrome mirror them by value, and a unit test keeps the mirror and the contrast floors honest. Theme default flips to dark by rendering `data-theme="dark"` on the server and letting the init script override it. Effects are CSS keyframes plus two tiny client pieces (a pointer-tracking backdrop and a view-transition wrapper for the Curate | View tabs); no animation library.

**Tech Stack:** Next.js 16.2.10 App Router, React 19.2.4, Tailwind 4 (`@theme`, `light-dark()`), next-intl 4.13, `next/font/google`, Vitest, Playwright (scripted browser checks).

**Spec:** `docs/superpowers/specs/2026-11-15-web-app-ui-refresh-design.md` (sections "Bước 3" and "Bước 4").

## Global Constraints

- No raw Tailwind palette colours in components; every new colour is a token in `globals.css`.
- Text on an accent fill ≥ 4.5:1 in both themes; three text tiers (`ink` > `ink-muted` > `ink-faint`) stay ordered by contrast in both themes.
- No white flash: the server HTML must already be dark when the reader has made no choice.
- Every effect is off under `prefers-reduced-motion: reduce` (the existing block at the end of `globals.css` stays last).
- No grid, beam, or spotlight on Curate, View, spec editor, forms, admin, settings. Work-screen motion is 150–250 ms.
- No per-row animation on long lists: at most the first 12 rows of a list get an entrance animation.
- No GSAP, no Motion library, no Next `experimental.viewTransition` flag.
- Body font stays Be Vietnam Pro. Headings: Archivo (`font-stretch: 112%`). Mono: JetBrains Mono. Both with the `vietnamese` subset.
- Unit tests: run single files with `pnpm exec vitest run <file>` from `apps/web`. The known pre-existing failure is `usage registry stays in sync` (registry-drift); nothing else may fail. Don't run unit and MCP suites at the same time.
- The user's `next dev` occupies this worktree directory on port 3000. Browser checks run in a temporary detached worktree in the scratchpad (`pnpm install`, copy `.env`, build the viewer, `ALLOW_DEV_AUTH_FALLBACK=1`, a cloned DB made with `createdb … && pg_dump screenspec | psql`), removed afterwards.

## Decisions this plan makes (spec left them to the builder)

| Item | Decision |
|---|---|
| Light accent | `#047857` (white text 5.5:1). The spec's `#059669` measures 3.8:1 with white. |
| Accent hover | dark `#34d399`, light `#065f46` |
| `positive-*` hue | sky: text `light-dark(#0369a1, #38bdf8)`, soft `light-dark(#f0f9ff, rgba(56,189,248,.14))`; tags get a ✓ |
| Toggle order | Dark → Light → System |
| Headings | Archivo on h1–h3; page-title h1s go to weight 800 (`font-extrabold`); h2/h3 keep their class weights (an 800 small-caps label reads as shouting) |
| Viewer neutrals | Mirror the new zinc neutrals too, not only the accent. `styles.ts` says its tokens must stay in step with `globals.css`; violet-tinted panels inside a zinc page would look broken. Only the viewer's layout and behaviour stay as they are. |
| Curate \| View on narrow screens | Unchanged from step 2 (inline pill, wraps under breadcrumbs) |
| Keyframe organisation | Utility classes in `globals.css` `@layer components` |

## Review Focus

1. **A returning reader who had picked Light** must stay on Light; a reader with nothing stored (old "System" users) moves to Dark. → Task 2 script tests.
2. **First paint with slow or no JS** must be dark, not white. → Task 2 browser check with JavaScript disabled.
3. **White text left on an accent fill somewhere** (e.g. a badge using `bg-accent text-white`) falls to 2.5:1 on the dark accent. → Task 1 source-scan test.
4. **Reduced motion:** beams, blur-in, spotlight tracking and view transitions must all be off. → Task 6 browser check, Task 7 unit test.
5. **A long screen list and realtime inserts:** row 13+ must not animate, and a row added by realtime after mount must not blur in. → Task 5 helper test, Task 6 browser check.

---

### Task 1: Colour tokens and contrast test

**Files:**
- Modify: `apps/web/src/app/globals.css` (the `@theme` colour block, `.btn-primary`, `::selection` stays)
- Modify: every component with `text-white` on a `bg-accent` fill (find with the scan in Step 1)
- Modify: `apps/web/src/app/icon.svg`, `apps/web/src/app/[locale]/opengraph-image.tsx`
- Modify: `apps/web/tests/unit/realtime/presence-store.test.ts` (dark surface `#131320` → `#111114`)
- Modify: `docs/design-system.md` ("Color tokens" table; rewrite "There is no brand gradient" for the new direction: one flat emerald, glow only on the primary action and progress in dark)
- Create: `apps/web/tests/unit/support/color.ts`, `apps/web/tests/unit/design-tokens.test.ts`

**Interfaces:**
- Produces (`tests/unit/support/color.ts`):
  - `readTokens(css: string, prefix: '--color-' | '--sv-'): Record<string, { light: string; dark: string }>` (parses `--x: light-dark(a, b)`; a single value fills both)
  - `contrast(fg: string, bg: string): number` (WCAG 2.x; `fg` may be `rgba(...)`, composited over `bg`)
  - `over(rgba: string, base: string): string` (hex)
  - `hue(hex: string): number` (degrees)
- Produces (tokens): `--color-on-accent`, `--shadow-glow`; all existing token names kept.

- [ ] **Step 1: Write the failing test** `tests/unit/design-tokens.test.ts`

```ts
const t = readTokens(fs.readFileSync('src/app/globals.css', 'utf8'), '--color-');
for (const side of ['light', 'dark'] as const) {
  it(`${side}: text on accent fill ≥ 4.5`, () => expect(contrast(t['on-accent'][side], t.accent[side])).toBeGreaterThanOrEqual(4.5));
  it(`${side}: text on accent hover ≥ 4.5`, () => expect(contrast(t['on-accent'][side], t['accent-strong'][side])).toBeGreaterThanOrEqual(4.5));
  it(`${side}: accent-text on canvas and surface ≥ 4.5`, ...);           // both bgs
  it(`${side}: accent-text on accent-soft (over surface) ≥ 4.5`, ...);   // over(accent-soft, surface)
  it(`${side}: ink-muted on surface ≥ 4.5, ink-faint on canvas ≥ 3.5`, ...);
  it(`${side}: tiers ordered ink > muted > faint on canvas`, ...);
  it(`${side}: positive-text ≥ 4.5 on positive-soft over surface`, ...);
  it(`${side}: positive hue is ≥ 25° away from accent-text`, () => expect(Math.abs(hue(t['positive-text'][side]) - hue(t['accent-text'][side]))).toBeGreaterThanOrEqual(25));
}
it('dark canvas is #09090b', () => expect(t.canvas.dark).toBe('#09090b'));
it('no component puts white text on an accent fill', () => {
  // every .tsx under src/: a className string containing both /\bbg-accent\b(?![-/])/ and /\btext-white\b/
  expect(offenders).toEqual([]);
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd apps/web && pnpm exec vitest run tests/unit/design-tokens.test.ts`
Expected: FAIL (`on-accent` missing, canvas `#0a0a0f`, positive hue too close).

- [ ] **Step 3: Rewrite the `@theme` colour block in `globals.css`**

Values (light / dark):

| Token | Light | Dark |
|---|---|---|
| canvas | `#fafafa` | `#09090b` |
| surface / surface-2 | `#ffffff` / `#f4f4f5` | `#111114` / `#18181b` |
| ink / ink-muted / ink-faint | `#18181b` / `#52525b` / `#71717a` | `#f4f4f5` / `#a1a1aa` / `#71717a` |
| line / line-strong | `#e4e4e7` / `#d4d4d8` | `#27272a` / `#3f3f46` |
| accent / accent-strong | `#047857` / `#065f46` | `#10b981` / `#34d399` |
| accent-text | `#047857` | `#34d399` |
| accent-soft | `#ecfdf5` | `rgba(16, 185, 129, 0.12)` |
| on-accent | `#ffffff` | `#022c22` |
| positive-text / positive-soft | `#0369a1` / `#f0f9ff` | `#38bdf8` / `rgba(56, 189, 248, 0.14)` |
| bbox-anchored | `#0284c7` | `#38bdf8` |

`--shadow-glow: light-dark(0 6px 16px -8px rgba(4, 120, 87, 0.5), 0 0 18px -4px rgba(16, 185, 129, 0.65));`. Warning, danger, scrim, bbox-active/pending, diff-*, shadow-pop unchanged. Rewrite the comments that talk about violet. `.btn-primary` → `bg-accent text-on-accent hover:bg-accent-strong hover:shadow-glow`.

- [ ] **Step 4: Replace `text-white` with `text-on-accent` wherever it sits on `bg-accent`**; brand icon: rect `#10b981`, strokes/fill `#022c22`; OG image: background `#09090b`, title `#f4f4f5`, subtitle `#a1a1aa`, same icon. Update presence-store's dark surface to `#111114`.

- [ ] **Step 5: Run the test and the presence-store test**

Run: `pnpm exec vitest run tests/unit/design-tokens.test.ts tests/unit/realtime/presence-store.test.ts`
Expected: PASS. If a `USER_COLORS` entry drops below 3:1 on `#111114`, adjust that colour, not the test.

- [ ] **Step 6: Update `docs/design-system.md` token section, then commit**

```bash
git commit -m "feat(theme): zinc + emerald colour tokens with a contrast test"
```

### Task 2: Dark by default, toggle Dark → Light → System

**Files:**
- Modify: `apps/web/src/lib/init-scripts.ts` (`THEME_INIT_SCRIPT` and its doc comment)
- Modify: `apps/web/src/components/theme-toggle.tsx` (`THEMES`, `applyTheme`, `getSnapshot`, `getServerSnapshot`, comments)
- Modify: `apps/web/src/app/[locale]/layout.tsx` (`<html data-theme="dark" …>`)
- Modify: `apps/web/src/app/globals.css` (`:root` comment only; the `:not([data-theme])` system rules stay)
- Modify: `docs/design-system.md` ("How a theme is chosen")
- Create: `apps/web/tests/unit/theme-init-script.test.ts`

**Interfaces:**
- Stored values in `localStorage['screen-spec-theme']`: `'dark' | 'light' | 'system'`. Missing or unknown means dark.
- DOM contract (unchanged for CSS): `data-theme="dark"|"light"` = explicit side; no attribute = follow the OS.
- `THEMES = ['dark', 'light', 'system'] as const`.

- [ ] **Step 1: Write the failing test.** Run the script with `new Function('document', 'localStorage', THEME_INIT_SCRIPT)` against a fake `documentElement` that starts with `dataset.theme = 'dark'` (as the server renders it):

```ts
it.each([
  [null, 'dark'], ['dark', 'dark'], ['light', 'light'], ['system', undefined], ['purple', 'dark'],
])('stored %s → data-theme %s', (stored, expected) => { /* run; expect(root.dataset.theme).toBe(expected) */ });
it('storage that throws leaves dark', ...);
```

- [ ] **Step 2: Run it**: `pnpm exec vitest run tests/unit/theme-init-script.test.ts`. Expected: FAIL on `'system'` (attribute stays `dark`).

- [ ] **Step 3: Implement.** Script: `'light'` → set light; `'system'` → `delete dataset.theme`; anything else → leave the server's `dark`. `applyTheme` stores the choice for all three values (stores `'system'` instead of removing the key). `getSnapshot` unchanged (no attribute → `'system'`). `getServerSnapshot` returns `'dark'`. Layout renders `data-theme="dark"` on `<html>`; `suppressHydrationWarning` already covers the script's change.

- [ ] **Step 4: Run the test.** Expected: PASS.

- [ ] **Step 5: Browser check** (temp worktree, see Global Constraints). Script in the scratchpad:
  - JavaScript disabled, fresh context, `/en/signin`: `getComputedStyle(document.body).backgroundColor` is `rgb(9, 9, 11)`.
  - JavaScript on, `localStorage` `light` set via `addInitScript`: body is `rgb(250, 250, 250)` at `domcontentloaded`.
  - Click the toggle three times from a fresh context: `data-theme` goes `dark → light → (absent)` and `localStorage` ends at `'system'`; with `colorScheme: 'light'` emulated the body is then light.
  Expected: all PASS.

- [ ] **Step 6: Update docs, commit**

```bash
git commit -m "feat(theme): dark is the default; System becomes a stored choice"
```

### Task 3: Viewer and export HTML follow the new palette

**Files:**
- Modify: `packages/viewer/src/styles.ts` (the `--sv-*` token block; `.sv-btn.active`, `.sv-tour-btn.primary` text; chip fallbacks; comments that say violet)
- Modify: `apps/web/src/lib/export/render-html.ts`, `render-index-html.ts`, `render-flow-html.ts` (inline chrome CSS)
- Modify: `apps/web/src/lib/export/__tests__/nav-renderer.test.ts` (expected CSS string)
- Modify: `apps/web/tests/unit/design-tokens.test.ts` (add the mirror test)

**Interfaces:**
- Consumes: `readTokens` from Task 1.
- Produces: `--sv-on-accent` (mirrors `--color-on-accent`), `--sv-accent-chip: #047857` (a fill that takes white text in both themes, used where a chip falls back from `--sv-hue-chip` to the accent).

- [ ] **Step 1: Write the failing mirror test**

```ts
it('viewer tokens mirror the app tokens by value', () => {
  const app = readTokens(globalsCss, '--color-'), sv = readTokens(stylesTs, '--sv-');
  for (const k of ['surface', 'surface-2', 'ink', 'ink-muted', 'ink-faint', 'line', 'line-strong', 'accent', 'accent-text', 'accent-soft', 'on-accent'])
    expect(sv[k], k).toEqual(app[k]);
});
it('export HTML carries no violet', () => {
  // render-html.ts, render-index-html.ts, render-flow-html.ts, styles.ts:
  // none of #0a0a0f #131320 #1e1e30 #242438 #383852 #ecebf5 #a5a2bd #6e6b88 #c4b5fd #5b4ccc #6655d8 #b3a8f5 rgba(139,92,246 rgba(124, 108, 232
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run tests/unit/design-tokens.test.ts`. Expected: FAIL on both.

- [ ] **Step 3: Implement.** Copy Task 1's values into `--sv-*`; `--sv-stage-bg` stays `light-dark(#e9e9ee, #000)`. `color: #fff` on `.sv-btn.active` and `.sv-tour-btn.primary` → `var(--sv-on-accent)`. Every `var(--sv-hue-chip, var(--sv-accent))` with `color: #fff` → `var(--sv-hue-chip, var(--sv-accent-chip))`. Export chrome: map old → new by role (canvas `#09090b`, surface `#111114`, surface-2 `#18181b`, line `#27272a`, line-strong `#3f3f46`, ink `#f4f4f5`, muted `#a1a1aa`, faint `#71717a`, link `#34d399`, approved tag sky `rgba(56,189,248,.14)` / `#38bdf8`, actor tag emerald `rgba(16,185,129,.12)` / `#34d399`; print branches: approved `#f0f9ff` / `#0369a1`, actor `#ecfdf5` / `#047857`). The `.sv-hue-*` palette is not changed.

- [ ] **Step 4: Run** the test, then the viewer and export suites: `pnpm exec vitest run tests/unit/design-tokens.test.ts` and `pnpm --filter @screen-spec/viewer test` and `pnpm exec vitest run src/lib/export`. Expected: PASS (update only `nav-renderer.test.ts`'s expected string, which mirrors the CSS by value).

- [ ] **Step 5: Rebuild the viewer bundle** the app imports (`pnpm --filter @screen-spec/viewer build`), open one View page and one exported HTML in the temp worktree, screenshot both. Expected: emerald active tab with dark text, zinc panels.

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(viewer): viewer and exported HTML use the zinc + emerald palette"
```

### Task 4: Fonts and Pest style details

**Files:**
- Modify: `apps/web/src/app/[locale]/layout.tsx` (fonts)
- Modify: `apps/web/src/app/globals.css` (`--font-display`, heading base rule, `.eyebrow`, `.nav-active`, `.tag` + tones, `.tag-positive::before`, `.progress-fill` glow)
- Modify: page-title `<h1>`s in `apps/web/src/app/[locale]/**/page.tsx` (`font-semibold` → `font-extrabold`; the two bare `<h1>` in `flows/page.tsx` and `flows/[flowId]/edit/page.tsx` get the same classes as their siblings)
- Modify: `apps/web/src/components/app-sidebar.tsx` (`SectionLabel` uses `.eyebrow`; `NavItem` active uses `.nav-active`)
- Modify: page headers of home, teams, project (screen list), guide, flows, shared-specs, project settings (add an eyebrow above the h1)
- Modify: `apps/web/messages/{en,vi,ja}.json` (namespace `Eyebrow`)
- Modify: `docs/design-system.md` (Typography, component classes)
- Test: `apps/web/tests/unit/design-tokens.test.ts` (messages parity for `Eyebrow`)

**Interfaces:**
- `--font-display` (in `@theme`): `var(--font-display-base), var(--font-sans)` so ja glyphs fall through to the body chain.
- `.eyebrow`: `font-mono text-xs text-ink-faint`, `::before { content: '// ' / ''; color: var(--color-accent-text) }` (the alt text `''` keeps `//` out of screen readers).
- `.nav-active`: `bg-surface-2 font-medium text-ink shadow-[inset_2px_0_0_var(--color-accent)]`.
- Messages `Eyebrow`: keys `projects`, `teams`, `screens`, `guide`, `flows`, `sharedSpecs`, `settings`. en values lowercase (`projects`, `teams`, `screens`, `start here`, `flows`, `shared specs`, `settings`); vi and ja translated.

- [ ] **Step 1: Write the failing test**: `Eyebrow` has the same seven keys in en, vi, ja.
- [ ] **Step 2: Run it.** Expected: FAIL (namespace missing).
- [ ] **Step 3: Fonts.** `Archivo({ subsets: ['latin', 'vietnamese'], axes: ['wdth'], variable: '--font-display-base' })` (variable font: no `weight` array with `axes`); `JetBrains_Mono({ subsets: ['latin', 'vietnamese'], weight: ['400', '500'], variable: '--font-mono-base' })` replaces IBM Plex Mono. Add both variables to `<html className>`. Base rule: `h1, h2, h3 { font-family: var(--font-display); font-stretch: 112%; }` beside the existing letter-spacing rule. Brand name in the sidebar (`appName` span) gets `font-[family-name:var(--font-display)] font-extrabold [font-stretch:112%]`.
- [ ] **Step 4: Style details.** Add `.eyebrow`, `.nav-active`; `.tag` gains `border border-current/20 font-mono` and keeps `rounded` (4px); `.tag-neutral` uses `border-line`; `.tag-positive::before { content: '✓' / ''; }`; `.progress-fill { box-shadow: var(--shadow-glow) }`. Page-title h1 weight 800. Eyebrows above h1 on the seven pages listed; sidebar section labels use `.eyebrow`.
- [ ] **Step 5: Run** the test (PASS), `pnpm --filter web exec tsc --noEmit`, `pnpm --filter web lint` (no new warnings).
- [ ] **Step 6: Browser check** in the temp worktree: screenshots of home, project page, Curate, View in `en`, `vi`, `ja`, dark and light, at 1440 and 390. Assert in the script: computed `font-family` of `h1` starts with the Archivo variable's family name; `.eyebrow` text has no visible `//` in the accessibility tree (`page.getByRole('heading')` names contain no `//`); no horizontal scroll at 390. Look at the vi screenshots for broken diacritics in headings.
- [ ] **Step 7: Commit**

```bash
git commit -m "feat(theme): Archivo headings, JetBrains Mono, mono eyebrows, accent-bar nav, mono tags"
```

### Task 5: Motion primitives and work-screen motion

**Files:**
- Create: `apps/web/src/lib/motion.ts`
- Create: `apps/web/tests/unit/motion.test.ts`
- Modify: `apps/web/src/app/globals.css` (keyframes and classes below; keep the reduced-motion block last)
- Modify: `apps/web/src/components/ui/popover.tsx` (panel), `ui/toast.tsx`, the dialog panels and scrims in `shared-spec-edit-dialog.tsx`, `shared-spec-create.tsx`, `spec-form-modal.tsx`, `authoring-board.tsx:2081`, and the mobile sidebar panel in `app-sidebar.tsx:118-120`
- Modify: `apps/web/src/components/screen-tabs.tsx`, `screen-list.tsx` (transition classes only)

**Interfaces:**
- `export const MAX_STAGGERED = 12;`
- `export function entranceStyle(index: number): { className: string; style: React.CSSProperties } | null` → `{ className: 'animate-blur-in', style: { '--i': index } }` for `0 ≤ index < 12`, `null` otherwise.
- `export function rafThrottle<A extends unknown[]>(fn: (...args: A) => void, raf?: (cb: FrameRequestCallback) => number): (...args: A) => void` — at most one call per frame, with the latest arguments.
- CSS classes: `.animate-blur-in` (opacity 0, `filter: blur(8px)`, `translateY(6px)` → none; 0.5 s; stagger `min(var(--i)*40ms, 440ms)`; `backwards`), `.animate-pop-in` (opacity 0, `scale(.96)` → none; 160 ms; `transform-origin: top`), `.animate-dialog-in` (opacity 0, `translateY(8px) scale(.98)`; 200 ms), `.animate-fade-in` (scrims; 150 ms), `.animate-slide-in-left` (mobile sidebar; 220 ms).

- [ ] **Step 1: Write the failing test** `tests/unit/motion.test.ts`

```ts
it('staggers the first 12 rows and leaves the rest still', () => {
  expect(entranceStyle(0)).toEqual({ className: 'animate-blur-in', style: { '--i': 0 } });
  expect(entranceStyle(11)?.style).toEqual({ '--i': 11 });
  expect(entranceStyle(12)).toBeNull();
  expect(entranceStyle(500)).toBeNull();
});
it('rafThrottle calls once per frame with the latest args', () => {
  const frames: FrameRequestCallback[] = []; const fn = vi.fn();
  const throttled = rafThrottle(fn, (cb) => frames.push(cb));
  throttled(1); throttled(2); throttled(3);
  expect(fn).not.toHaveBeenCalled(); expect(frames).toHaveLength(1);
  frames[0](0); expect(fn).toHaveBeenCalledExactlyOnceWith(3);
  throttled(4); expect(frames).toHaveLength(2);
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run tests/unit/motion.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `lib/motion.ts`** and the CSS classes.
- [ ] **Step 4: Apply** `animate-pop-in` to the popover panel and toast; `animate-fade-in` to dialog scrims and `animate-dialog-in` to their panels; `animate-slide-in-left` to the mobile sidebar panel. ScreenTabs links and the screen-list View button use `transition-[background-color,color,box-shadow,opacity] duration-200`; the active tab gets `shadow-glow`. `.card-interactive:hover` adds `shadow-glow` alongside `shadow-pop`. Nothing on Curate's row list gets an animation.
- [ ] **Step 5: Run** the test (PASS), typecheck, lint.
- [ ] **Step 6: Commit**

```bash
git commit -m "feat(motion): short pop, dialog and hover motion on work screens"
```

### Task 6: Front-screen effects (grid, spotlight, beams, blur-in)

**Files:**
- Create: `apps/web/src/components/fx-backdrop.tsx`
- Modify: `apps/web/src/app/globals.css` (`.fx-backdrop`, `.fx-grid`, `.fx-spot`, `.fx-beam`, `@keyframes beam-x`, `beam-y`; reduced-motion: `.fx-beam { display: none }`)
- Modify: `apps/web/src/app/[locale]/signin/page.tsx` (hero; both the OAuth and the local sign-in variants)
- Modify: `apps/web/src/app/[locale]/page.tsx`, `teams/page.tsx`, `projects/[projectId]/page.tsx`, `projects/[projectId]/guide/page.tsx` (header region gets the backdrop; h1 + eyebrow get `animate-blur-in`; list rows switch from `animate-rise` + manual `--i` to `entranceStyle(index)`)
- Modify: `apps/web/src/components/screen-list.tsx` (rows: `entranceStyle` only for ids present on first render)
- Modify: `apps/web/src/app/globals.css` `.empty-state` (static `.fx-grid` background, no spotlight, no beam)
- Modify: `docs/design-system.md` (Motion section: where effects live and where they never go)

**Interfaces:**
- Consumes: `rafThrottle`, `entranceStyle`, `MAX_STAGGERED` (Task 5).
- `export function FxBackdrop(props: { beams?: number /* default 2, max 3 */ }): JSX.Element` — client component; renders `<div aria-hidden className="fx-backdrop">` with `.fx-grid`, `.fx-spot`, and `beams` × `.fx-beam`. Parent must be `relative isolate overflow-hidden`; the backdrop is `absolute inset-0 -z-10 pointer-events-none`.
- Spotlight: `pointermove` on `window` through `rafThrottle`, writes `--spot-x` / `--spot-y` (px, relative to the backdrop's rect) on the backdrop element. Not attached when `matchMedia('(prefers-reduced-motion: reduce)')` or `matchMedia('(hover: none)')` matches; listener removed on unmount.
- Grid: 1px lines in `--color-line` every 40px, `mask-image: radial-gradient(ellipse at top, #000 30%, transparent 75%)`. Spot: `radial-gradient(240px circle at var(--spot-x, 50%) var(--spot-y, -100px), var(--color-accent-soft), transparent 70%)`. Beam: 1px × 80px gradient (`transparent → --color-accent → transparent`) sliding along a grid line, 6–9 s linear infinite, each beam a different line and delay.
- Screen list: `const [initialIds] = useState(() => new Set(screens.map((s) => s.id)))`; a row animates only when `initialIds.has(id)` and `entranceStyle(index)` is non-null.

- [ ] **Step 1: Write the browser check first** (scratchpad `fx-check.mjs`, run in the temp worktree against a cloned DB that has one project with ≥ 30 screens; add screens to the clone if needed):
  - On `/en`, `/en/teams`, `/en/projects/<id>`, `/en/projects/<id>/guide`, `/en/signin` (signed out): `.fx-backdrop` count = 1, `.fx-beam` count ≥ 1.
  - On `/en/projects/<id>/screens/<sid>/curate` and `/view`: `.fx-backdrop, .fx-beam, .fx-spot` count = 0.
  - Project page: rows 0–11 have `animate-blur-in`; rows 12+ have no animation (`el.getAnimations().length === 0`).
  - Realtime insert: after load, create a screen in the same project through the MCP/API path used by the MCP tests; when the new row appears, it has no `animate-blur-in`.
  - `reducedMotion: 'reduce'`: `.fx-beam` computed `display` is `none`; after `pointermove`, `--spot-x` on `.fx-backdrop` is unset; 50 ms after load, `document.getAnimations().filter(a => a.playState === 'running')` is empty.
  - Pointer: move the mouse to (300, 200); `--spot-x` on the backdrop becomes a px value.
  - No horizontal scroll at 390 px on any front page.
- [ ] **Step 2: Run it.** Expected: FAIL (no backdrop yet).
- [ ] **Step 3: Implement** `FxBackdrop`, the CSS, and the page changes.
- [ ] **Step 4: Run it.** Expected: PASS. Also run `pnpm exec vitest run tests/unit/motion.test.ts`, typecheck, lint.
- [ ] **Step 5: Screenshots** of each front page in dark and light for the user (paths reported in the task summary).
- [ ] **Step 6: Update docs, commit**

```bash
git commit -m "feat(motion): grid, spotlight, beams and blur-in on front screens"
```

### Task 7: View transitions between screen sub-pages

**Files:**
- Create: `apps/web/src/lib/view-transition.ts`, `apps/web/src/components/screen-tab-link.tsx`, `apps/web/src/components/route-change-signal.tsx`
- Modify: `apps/web/src/components/screen-tabs.tsx` (use `ScreenTabLink`), `apps/web/src/components/app-shell.tsx` (mount `RouteChangeSignal`), `apps/web/src/app/globals.css` (`::view-transition-old(root)`, `::view-transition-new(root)` 180 ms; the desktop sidebar gets `view-transition-name: app-sidebar` so it doesn't fade)
- Create: `apps/web/tests/unit/view-transition.test.ts`

**Interfaces:**
- `lib/view-transition.ts`:
  - `export function routeCommitted(): Promise<void>` — resolves on the next `signalRouteChange()` or after 1000 ms, whichever comes first.
  - `export function signalRouteChange(): void`
  - `export function navigateWithTransition(navigate: () => void, env?: { doc?: Pick<Document, 'startViewTransition'>; reducedMotion?: boolean }): void` — calls `navigate()` directly when `startViewTransition` is missing or reduced motion is on; otherwise `doc.startViewTransition(() => { navigate(); return routeCommitted(); })`.
- `RouteChangeSignal`: client, `usePathname()` in an effect → `signalRouteChange()`. Renders nothing.
- `ScreenTabLink`: client wrapper around next-intl's `Link` with `onNavigate={(e) => { e.preventDefault(); navigateWithTransition(() => router.push(href)) }}` (`useRouter` from `@/i18n/navigation`). Ctrl/Cmd-click still opens a new tab (it never reaches `onNavigate`). Verify next-intl's `Link` forwards `onNavigate`; if not, use `next/link` with the locale-prefixed href from `getPathname`.

- [ ] **Step 1: Write the failing test**

```ts
it('navigates directly when the API is missing', () => { const nav = vi.fn(); navigateWithTransition(nav, { doc: {} as never }); expect(nav).toHaveBeenCalledOnce(); });
it('navigates directly under reduced motion', ...);   // startViewTransition must not be called
it('wraps navigation and waits for the route signal', async () => {
  // fake doc whose startViewTransition(cb) stores cb's returned promise
  // nav called inside cb; promise pending until signalRouteChange(); then resolved
});
it('gives up waiting after 1000 ms', async () => { vi.useFakeTimers(); /* advance 1000 → resolved */ });
```

- [ ] **Step 2: Run** `pnpm exec vitest run tests/unit/view-transition.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the three files and the CSS.
- [ ] **Step 4: Run** the test (PASS), typecheck, lint.
- [ ] **Step 5: Browser check** in the temp worktree (Chromium): from Curate click the View tab: URL changes to `/view`, the View page renders, `document.startViewTransition` was called once (spy via `addInitScript`), Back returns to Curate, and the sidebar's bounding box is identical in screenshots taken mid-transition and after. With `reducedMotion: 'reduce'` the spy is not called. **Drop rule (spec):** if the transition flashes an empty page, breaks Back, or leaves the old page frozen for > 1 s, revert this task's commit and note it in the summary; in-page motion from Tasks 5–6 stays.
- [ ] **Step 6: Commit**

```bash
git commit -m "feat(motion): view transition when switching Curate | View"
```

## Final verification (after Task 7)

- [ ] Unit suite: `pnpm --filter web test:unit` → only the registry-drift failure.
- [ ] MCP suite (separately, in the temp worktree): `pnpm --filter web test:mcp` → 302 passed.
- [ ] Viewer tests, typecheck, lint (no new warnings), `pnpm build` succeeds.
- [ ] Re-run step 2's `row-layout-check.mjs` (fonts changed widths): PASS at all 7 cases.
- [ ] Clean up: drop the clone DB, remove and prune the temp worktree, `git status` clean.
- [ ] Whole-branch review by a fresh reviewer (code-reviewer prompt) over Tasks 1–7.
