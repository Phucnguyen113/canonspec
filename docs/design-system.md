# Design System

The web app's visual system is defined in one place: `apps/web/src/app/globals.css`. Components never use raw Tailwind palette classes (`gray-300`, `blue-600`, ...) — they use the semantic tokens and component classes below. If a new UI need isn't covered, extend `globals.css` first, then use the new token/class in markup.

## Typography

Set in `apps/web/src/app/[locale]/layout.tsx` via `next/font`:

- **Be Vietnam Pro** (`--font-sans-base`) — UI text. Chosen for full Vietnamese diacritic coverage (the app is en (default)/vi/ja; Geist/Inter lack the `vietnamese` subset). Japanese glyphs fall through to the system stack declared in `globals.css`.
- **Archivo** (`--font-display-base`, used through `--font-display`) — h1–h3 and the brand name, widened to `font-stretch: 112%` on its `wdth` axis (the base layer sets both on `h1, h2, h3`). Variable font with the `vietnamese` subset; `--font-display` falls through to the body chain, so ja headings use the same Japanese faces as the text under them.
- **JetBrains Mono** (`--font-mono-base`) — screen IDs, badge numbers, zoom percentages, tags and the `//` eyebrows. Pair numeric UI text with `tabular-nums`.

Page titles are `text-2xl font-extrabold sm:text-3xl`; `h1–h3` get Archivo, tight tracking and `text-wrap: balance` from the base layer. h2/h3 keep their own (lighter) class weights: an 800-weight small label reads as shouting.

## Color tokens

Declared in `@theme`, resolved with `light-dark()`. **Both schemes ship.** `:root` declares `color-scheme: light dark`, so every `light-dark()` follows the OS preference; `:root[data-theme='light']` and `:root[data-theme='dark']` override it when the reader has picked a side explicitly.

Keeping the light branches written all along is what made turning the light theme on a one-line change rather than a rewrite. Do not "clean up" either branch by deleting it.

### How a theme is chosen

**Dark is the default.** The locale layout renders `<html data-theme="dark">`, so a reader who has never chosen gets dark from the first byte. Three states remain, and "System" is a real one rather than a synonym for whichever branch the OS currently sits on — a reader on System who crosses their OS's sunset schedule expects the app to follow them across it. No `data-theme` attribute *is* System; it is removed only for a stored System choice.

- `ThemeToggle` (`apps/web/src/components/theme-toggle.tsx`) cycles Dark → Light → System and stores every choice, System included, under `localStorage['canonspec-theme']` (`'dark' | 'light' | 'system'`). Nothing stored means dark, so System has to be written down or the next load would put that reader back on dark. A two-way toggle would delete System permanently the first time anyone touched the control.
- `THEME_INIT_SCRIPT` (`apps/web/src/lib/init-scripts.ts`) is a plain inline `<script>` in the layout's `<head>`: `'light'` sets light, `'system'` removes the attribute, anything else leaves the server's dark. It is **not** `next/script` with `strategy="beforeInteractive"`: in the App Router that strategy serialises the script into a `self.__next_s` queue which Next's client runtime drains after the JS bundle loads, so the page had already painted — measured, `data-theme` was still the server value at DOMContentLoaded. A parser-blocking script in `<head>` runs before `<body>` exists. `<html>` carries `suppressHydrationWarning` for the attributes the script changes ahead of React (`data-theme`, and the sidebar's `data-sidebar`). The script lives in a plain module, not in the `'use client'` toggle: a value exported from a client module reaches the server layout as a client reference rather than the string, and interpolated into the inline script it renders the reference's stub. `apps/web/tests/unit/theme-init-script.test.ts` runs it against every stored value.
- Which of the toggle's three glyphs shows is decided **in CSS** (`.theme-icon` in the base layer), off the same attribute. Choosing it in JS would render one glyph on the server and correct it after hydration — a visible pop in the header on every page load.

`.theme-icon` lives in `@layer base`, not `@layer components` with the other component classes, because Tailwind drops it from the components layer. `.page-actions` and `.progress-fill` survive there and these rules did not; a silently-missing rule is the worse trade.

| Token | Role | Light value | Dark value |
| --- | --- | --- | --- |
| `canvas` / `surface` / `surface-2` | page background / cards & popovers / hover fills | `#fafafa` / `#ffffff` / `#f4f4f5` | `#09090b` / `#111114` / `#18181b` |
| `ink` / `ink-muted` / `ink-faint` | primary / secondary / tertiary text | `#18181b` / `#52525b` / `#71717a` | `#f4f4f5` / `#a1a1aa` / `#71717a` |
| `line` / `line-strong` | hairline borders / input & control borders | `#e4e4e7` / `#d4d4d8` | `#27272a` / `#3f3f46` |
| `accent`, `accent-strong`, `accent-text`, `accent-soft` | the one accent (emerald — shared with the SpecViewer engine); fill / hover fill / text on canvas / selected-state background | `#047857` / `#065f46` / `#047857` / `#ecfdf5` | `#10b981` / `#34d399` / `#34d399` / `rgba(16,185,129,.12)` |
| `on-accent` | text and icons sitting on an `accent` fill | `#ffffff` | `#022c22` |
| `positive-*`, `warning-*`, `danger-*` | status pairs (`-soft` background + `-text` foreground), never used as accents. Positive is **sky**, not green, so "approved" never reads as the accent; `.tag-positive` also carries a ✓ | `#0369a1` / `#b45309` / `#dc2626` | `#38bdf8` / `#fbbf24` / `#fb7185` |
| `scrim` | modal backdrop | `rgba(27,27,34,.32)` | `rgba(0,0,0,.5)` |
| `bbox-active` / `bbox-anchored` / `bbox-pending` | authoring-canvas bbox overlays | `#c026d3` / `#0284c7` / `#d97706` | `#e879f9` / `#38bdf8` / `#fbbf24` |

Measured contrast on the canvas: `ink` 17.0 light / 18.1 dark, `ink-muted` 7.4 / 7.8, `ink-faint` 4.6 / 4.1. `ink-faint` is the third tier (screen IDs, inactive language percentages) and has to stay visibly quieter than `ink-muted`, so the app has the same three tiers in both themes. `apps/web/tests/unit/design-tokens.test.ts` measures every floor in this section — change a value and the test tells you which pair broke.

The **bbox overlays** are the one place a hue outside the accent is allowed in the app (the viewer's callout connector is the other, below). They sit on a Figma screenshot whose colours the app neither controls nor knows, so they have to stay legible over anything; the light branches run darker and more saturated because an overlay tuned for a dark canvas washes out over a white one. The badge chip on each bbox (`bg-black/70` + white text) is the single element in the app that does **not** theme, for the same reason: a themed chip would follow the page instead of the thing it labels.

**One flat emerald, and it glows in one place.** The direction (2026-11, modelled on pestphp.com) is a zinc page with a single emerald accent. Nothing draws a gradient surface. `--shadow-glow` is a halo in dark and a soft tinted drop in light; it belongs to the primary action on hover, the active Curate | View tab and the progress fill — spent anywhere else it stops meaning "this is the thing to press". Headings stay plain `ink`; weight and scale carry hierarchy.

**Text on the accent fill uses `on-accent`, never white.** The dark accent is a bright `#10b981`, and white on it measures 2.54:1; `on-accent` (`#022c22`) measures 5.97 on it and 7.88 on the hover fill. The light accent is the deeper `#047857` so that white clears 5.48 (`#059669` would only reach 3.77). `design-tokens.test.ts` also scans every component for `bg-accent` paired with `text-white`.

`--shadow-pop` is for things that float over the page (popovers, dialogs, the slide-over): a hairline edge — dark on light, a faint white highlight on dark, where a black shadow on near-black renders nothing — plus a neutral low-opacity drop. It no longer carries an accent glow.

## Brand mark

Logo B: a rounded screen frame with `//` inside (the spec lives in the design and reads like code). The geometry is `BRAND_GLYPH` in `apps/web/src/lib/brand-glyph.ts`, on a 32-unit grid. In the app, `BrandMark` (`components/brand-mark.tsx`) draws the bare glyph in `currentColor` next to the name (`text-accent`). The tile form (`BRAND_TILE`: glyph `#022c22` at 80% on `#10b981`, radius 7/32) is used by `app/icon.svg`, the OG card and `docs/images/readme/logo.svg`; `tests/unit/brand-mark.test.ts` keeps them in step.

## Component classes

- Buttons: `btn` + one of `btn-primary` / `btn-outline` / `btn-ghost` / `btn-danger`; add `btn-sm` for compact contexts. Hover, active-press scale, focus ring, and disabled states are built in. `btn-primary` is a flat `accent` fill with `on-accent` text that moves to `accent-strong` and picks up `--shadow-glow` on hover.
- Type: page titles are plain `ink` in Archivo at `font-extrabold` (the sign-in hero goes larger). There is no gradient-text utility.
- Links: `link`.
- Forms: `label.field` wrapping the caption text and an `input`/`select`/`textarea` with `.input` (add `.input-sm` when space is tight).
- Surfaces: `card` for bordered panels, `empty-state` for dashed "nothing here yet" placeholders.
- Labels: `eyebrow` is the mono, lowercase `// screens` line above a page title and over each sidebar group; the `//` is a `::before` with empty alt text, so a screen reader reads only the word. Page eyebrows come from the `Eyebrow` message namespace.
- Navigation: `nav-active` marks the current sidebar item — `surface-2` fill plus a 2px accent bar on the left edge.
- Tags: `tag` + a tone (`tag-neutral` / `tag-accent` / `tag-positive` / `tag-warning` / `tag-danger`). Mono 11px, 4px corners, a hairline in the tag's own colour. `tag-positive` adds a ✓ so "approved" never rests on hue alone.
- Badges: `tag` + `tag-neutral` / `tag-accent` / `tag-positive` / `tag-warning`.
- Lists: `list` (one bordered panel, hairline-divided, deliberately no `overflow: hidden` so row popovers escape it) + `list-row`; `section-head` for a section's title-and-add-action row. Management pages (project settings, teams, users) use lists, not tables with an "Actions" column.
- Danger fill: `btn-danger-solid` (`danger` / `danger-strong`, one value in both schemes) for the confirm step of a destructive action only.

## Shared UI primitives (`apps/web/src/components/ui/`)

Built once, used by every management screen. Client components read their strings with `useTranslations` directly (the locale layout's `NextIntlClientProvider` passes every namespace); new code does not thread `labels` props.

- **`RowMenu`** — the `⋯` at the end of a row. Secondary and destructive actions live here, never as a row of always-visible buttons. An item with `confirm` turns the menu into "<question> [Cancel] [Confirm]" before it runs; every removal, demotion and promotion goes through that.
- **`Picker`** — "+ Add …" button opening a searchable list (arrow keys, Enter). Replaces native `<select>`s for choosing people, teams, projects and languages.
- **`RoleSelect`** — one control for combinable roles: the trigger summarises ("Editor, Reviewer" / "View only"), the panel explains each role once. Callers update optimistically and revert on error.
- **`Person` / `Avatar`** — name first, `@login` underneath (omitted when equal), initials avatar. `Avatar tone="accent"` where it sits on a `surface-2` hover background.
- **`useToast()`** — feedback for in-place saves ("Saved roles for …"), errors, and Undo after a removal. Mounted once in `AppShell`.
- **`Breadcrumbs`** (and the server-side `ProjectBreadcrumbs`) — replaces per-page "← Back to …" links.
- **`StatusBadge`** — a screen status as a translated, coloured label (namespace `ScreenStatus`); never print the raw enum.
- **`Popover`** — the anchored panel the above are built on (Escape / outside click close).

Two save models, chosen per job and never mixed in one section: a single-field change (a role, a lead, a member) saves the moment it is made and confirms with a toast; a multi-step edit whose steps only make sense together (language order + primary language) is a draft with a sticky save bar that appears only while something is unsaved.

Dates shown to the reader go through `formatDateTime(value, locale)` (`lib/format-date.ts`) with the app locale; bare `toLocaleString()` follows the browser's language instead.

## Motion

CSS keyframes and transitions only — no animation library. Everything is off under `prefers-reduced-motion` (the block at the end of `globals.css` stays last; looping beams are hidden there rather than shortened, which would only make them flicker).

**Front screens** — sign-in, the project list, teams, the screen-list header of a project, Start here:

- `FxBackdrop` (`components/fx-backdrop.tsx`): a 40px grid fading out from the top, an accent spotlight that follows the pointer (`--spot-x/y`, set at most once a frame through `rafThrottle`; not attached under reduced motion or without hover), and two or three beams sliding along grid lines. Render it as a direct child of the page's `.shell relative isolate`, never inside the header row: its `-z-10` only stays under the content when both share one stacking context. Because the shell becomes a stacking context, do not put it on a page that opens a `fixed` dialog from inside the shell.
- Title and rows blur in on first render: `animate-blur-in` on the title block, `entranceStyle(index)` (or `entranceFor(id, index, initialIds)` for a live list) on rows. Only the first `MAX_STAGGERED` (12) rows animate; a row a realtime refresh adds later just appears.
- `empty-state` carries a static grid, no motion.

**Work screens** — Curate, View, the spec editor, forms, admin, settings — get only short motion (150–250 ms) on things that appear or change state: `animate-pop-in` (popovers, toasts), `animate-dialog-in` + `animate-fade-in` (dialogs and their scrim), `animate-slide-in-left` (mobile sidebar), and transitions on hover, focus and the Curate | View tab. No grid, beam or spotlight there, and no per-row animation on Curate's list.

## Responsive

Standard Tailwind breakpoints. Gutters step 16 → 24 → 40 (`px-4 sm:px-6 lg:px-10`) on `.shell` and `.shell-wide`: at 390px a 24px gutter spends 12% of the screen on empty margin, and it is the content that pays.

**Use `.page-header` and `.page-actions` for a page's title row.** Both existed before but only one page used `.page-header`, so every other page hand-rolled `flex items-center justify-between` — without `flex-wrap`, and usually with `shrink-0` on the action cluster. That combination pushed the viewer page to a 536px scroll width inside a 390px viewport. `.page-actions` wraps and never shrink-0s.

Which surfaces get real mobile layouts is a deliberate split, not an accident of effort:

- **Read surfaces get full phone layouts** — the project list, the screen list, and the `/view` viewer. The viewer especially: it is the read-only deliverable a client actually opens on a phone.
- **The authoring board is desktop-only below `md`.** Anchoring means dragging a rectangle onto a Figma screenshot to within a few pixels; at 390px the design renders ~180px wide, so the work cannot be done accurately at all. The canvas and its hint row are hidden and `labels.canvasTooNarrow` stands in. The spec list below stays visible, so the page is still worth opening to *read* what has been anchored. Hiding with `hidden` is safe for the canvas's measurement effect: it refuses to capture a `baseWidth` from a sub-50px reading and its `ResizeObserver` re-measures when the canvas becomes visible again.

Two recurring traps this codebase has already hit:

- **`truncate` does nothing on a `<button>` or other inline-block.** `width: auto` resolves to max-content, so there is nothing to clip against and the element grows to fit its text. Add `block w-full` (and `text-left`, which a button would otherwise centre). A design-label button in `design-manager.tsx` was dragging the import page out to a 691px scroll width this way; the `<p>` branch beside it never had the bug because `<p>` is already a block.
- **Long labels come from Figma, not from us.** Design names run past 60 characters ("[Ad_CL_003] Candidate detail_Accept Naitei-Profile/Basic Information"). Anything rendering one needs a width bound plus `truncate`, or a `title` attribute and somewhere to wrap.

Navigation is a left sidebar (`app-sidebar.tsx`, mounted by `app-shell.tsx`), not a top bar. The old bar held two settings links and a sign-in cluster and never changed with where the reader was; the sidebar lists every project the reader can open and expands the current one into Screens / Shared specs / Export / Settings (Settings for maintainers only, from `GET /api/nav?project=`). The locale layout may not read the session, so the sidebar fetches `/api/nav` client-side on each navigation; that route is navigation only, never a gate.

- **Desktop** collapses to a 56px icon rail. The state lives on `<html data-sidebar="collapsed">`, written before first paint by `SIDEBAR_INIT_SCRIPT`, and every collapsed-state rule is the `collapsed:` custom variant in CSS — never React state, which would render expanded content into the narrow column on every full load until hydration.
- **Below `md`** it becomes a slim top bar plus a drawer; the drawer always shows the full layout and never takes `collapsed:` classes, even when `<html>` carries the attribute from the reader's desktop preference. It renders only while open, so its links are not in the tab order otherwise.
- `/signin` has no sidebar.

## SpecViewer engine

`packages/viewer/src/styles.ts` carries its own `--sv-*` token set that mirrors the app tokens **by value** (not by `var()` reference), so standalone HTML exports keep working with zero host CSS. This looks like a DRY violation and is not one: an export has no app stylesheet and no `<link>`, so a `var(--color-accent)` would resolve to nothing and the viewer would lose its colour entirely when someone opens the file offline. The price is that a palette change must be made in **both** files — every `--sv-*` value has to stay in step with its `--color-*` counterpart, and a single stale value shows up as a viewer that is subtly the wrong shade inside its own app.

**The viewer has two contexts and two different correct defaults.** `.sv-root` still pins `color-scheme: dark`, which is the standalone-export case: an export is a deliverable handed to a client and should look exactly like what was demoed rather than flipping because that client's laptop is in Light mode. Inside the app the opposite is true — the viewer is one panel on a themed page and must follow it — so the app opts out with `.sv-host-themed .sv-root { color-scheme: inherit }`.

`apps/web` puts that class on the container it mounts into (`ViewerMount`), so it is present in the app and absent from every export; an export file cannot pick up a theme from a page it happens to be opened in. `color-scheme` is an inherited property, so `inherit` simply restores what pinning it to dark switched off: the value on the host `<html>`, where the theme toggle writes. Every `light-dark()` in the viewer then resolves against the app's theme with no further plumbing and no token duplicated a third time. The class lives on the host, not in the viewer, because only the host knows it is a host.

`.sv-root` inherits `--font-sans-base` when mounted inside the app, falling back to the system stack in exports.

**The export pages carry their own palette too, and it is a third copy.** `.sv-root`'s `color-scheme` covers the widget and nothing outside it, so the document around it needs styling of its own — left to the UA defaults it renders white with black text and an 8px margin, and the dark viewer sits on it as an island. Two files own that shell and both must move with the palette:

- `apps/web/src/lib/export/render-html.ts` — `PAGE_CSS` (document background, always emitted) and `NAV_CSS` (the prev/next bar, only in project ZIPs)
- `apps/web/src/lib/export/render-index-html.ts` — `INDEX_CSS` (the ZIP's table of contents)

Both are dark-only, and stay that way now that the app itself is dual-theme. They used to switch on `prefers-color-scheme`, which meant a reader on a light machine got a white index leading to dark screen pages. Matching the app's theme is not an option here either: the app's theme lives in the author's `localStorage`, and an export is read by a client on a different machine. Pinning dark is what keeps the ZIP internally consistent and matching the demo. Each keeps a `@media print` block that restores a light, ink-cheap rendering — a dark page is the right default on screen and the wrong one on paper.

`apps/web/src/lib/export/__tests__/nav-renderer.test.ts` locks the single-screen document byte-for-byte. Changing the template means updating that literal deliberately; that is what the test is for.

Hotspots are invisible at rest (`opacity: 0`) and appear on hover or when the reader turns on the **Show hotspots** toggle in the viewer toolbar, both at `.55` so switching between them never shifts brightness. While a spotlight is open they switch to the focus treatment in the stage contract below. The toggle defaults to off: the densest real designs carry ~75 spec items, and drawing all of those over the design at rest buries the content the reader came to read. Per-design item counts on the design tabs (and in the Explore hint line and Table summary) are what tell the reader how much there is to check without revealing anything.

The spotlight dim is one scrim for both colour schemes: `brightness(var(--sv-dim))` plus a 1.5px blur on the under-layer, with `--sv-dim` (default `.5`, i.e. 50% dimmer) as the single tuning point. It is `brightness`, not partial opacity, because opacity fades toward whatever sits behind — a pale background in light, black in dark — so one opacity value cannot mean the same thing in both schemes. Since the design image is `contain`-fitted, the stage background is darkened by the same factor while a spotlight is open (`color-mix` against `--sv-dim`); without that, an aspect-ratio mismatch leaves bright letterbox bars framing a darkened design. What the other hotspots do while a spotlight is open is set by the stage contract below.

**Stage overlay contract.** Every state of the viewer stage, and what each overlay element does in it. Any change to the stage overlay names the cell it changes. The overlay serves two jobs that pull against each other: *pairing* (which box does chip #25 belong to) wants every anchor distinct, *focus* (which item is open) wants one anchor distinct from all the rest. Hues serve pairing, so they live only in the browse state; in the focus state the open item's tag is the only saturated label on the stage.

| Element | Rest | Browse (hover / Show hotspots) | Focus (item open) |
|---|---|---|---|
| Scrim | none | none | `--sv-dim` `.5` + 1.5px blur |
| Other anchors' chips | hidden | own hue, 18px, `.55` | `--sv-chip-neutral` + 1px white ring, 14px, no hue, `.85` |
| Other anchors' box borders | hidden | hue border | hidden |
| Leader lines | hidden | shown for displaced chips | hidden |
| Anchor hovered during focus | — | — | regains hue + border + 18px + name tooltip; the rest drop to `.22` |
| Active item | — | — | frame at least 32px on screen (`focus-rect.ts`) + number/name tag flush to it (`spot-focus.tsx`), both in the anchor's own hue + a ring that pulses out from the tag's number 3 times on open and on every step (off under reduced motion); its own chip hidden |
| Callout line to card | — | — | leaves from the frame edge |

Spec: `docs/archive/superpowers/specs/2026-10-02-viewer-focus-state-design.md`. `stage-navigation.test.ts` pins the focus column.

The callout connector — the line from the spotlighted node to the spec card — is **the one deliberate exception to the single-accent rule**. It is an amber→cyan gradient (`--sv-callout-from` / `--sv-callout-to`) rather than the accent, because it has to be picked out of a dimmed screenshot along a length that often spans most of the stage, and a second hue reads as one continuous thread instead of another UI element wearing the accent. It used to run violet→cyan; when the accent became violet the start stop *was* the accent, so the exception moved to amber, which also sits far from today's emerald. Both stops stay saturated enough to read over the dim. (`--sv-callout-from` shares a value with `warning-text`; the two never meet — one is drawn over a dimmed stage, the other inside a panel.) Its endpoints take the nearest gradient stop: a hollow ring where it leaves the node, a glowing dot where it meets the card. The gradient is defined per viewer instance in `explore.tsx` with `gradientUnits="userSpaceOnUse"` tied to the line's own endpoints — the default `objectBoundingBox` would be degenerate, since a near-horizontal line has an almost zero-height bounding box. Do not reach for a second hue anywhere else without the same kind of reason.

Spec rows in the callout card are each marked with a 15px stroke icon (`packages/viewer/src/spec-icons.tsx`), hand-drawn rather than pulled from an icon package because the viewer ships as a single self-contained bundle with zero network requests. Every icon is `aria-hidden`: the label beside it already names the field, so an icon is never the only way to read a row.

Hovering a hotspot shows a small tooltip with its badge number and name (`.sv-tip`), so a design can be scanned without opening every item. It is suppressed for the node already open. It renders as a *sibling* of the hotspot buttons, never a child — hotspots inside an open spotlight carry the pop-out scale and would drag the text with them — and it anchors to whichever of the node's edges faces the middle of the stage, so it always grows inward and the stage's `overflow: hidden` cannot clip it.
