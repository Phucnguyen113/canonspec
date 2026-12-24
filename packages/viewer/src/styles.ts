// Plain CSS as a string, injected via a <style> tag at mount time instead of relying on a
// bundler-extracted stylesheet -- this is what lets the exact same build output work
// unmodified whether it's mounted inside the Next app (Phase 5) or dropped as an inline
// <script> into Phase 6's self-contained export (which has no <link> to a separate CSS
// asset and must stay a single file with zero network requests). All rules are scoped
// under `.sv-root` so the widget can't leak style onto -- or take style from -- the host
// page around it.
export const STYLE_ID = 'spec-viewer-styles';

export const CSS = `
.sv-root, .sv-root * { box-sizing: border-box; }
.sv-root {
  /* Self-contained token set mirroring the web app's design system
     (apps/web/src/app/globals.css, see docs/design-system.md) -- duplicated by value,
     not var()-referenced, so the standalone export keeps working with zero host CSS.
     This looks like a DRY violation and is not one: the export has no app stylesheet and
     no <link>, so a var() pointing at --color-accent would resolve to nothing and the
     viewer would lose its colour entirely when a client opens the file offline. The price
     is that a palette change has to be made in BOTH files; keep every value below in step
     with its --color-* counterpart.
     color-scheme stays pinned to dark HERE, which is the standalone-export case: an
     exported file is a deliverable handed to a client, and it should look exactly like
     what was demoed rather than flipping because that client's laptop is in Light mode.
     Inside the app the opposite is true -- the viewer is one panel on a themed page and
     must follow it -- so the app opts out via \`.sv-host-themed\` below. Two contexts, two
     defaults, and the export is the one that stays untouched. */
  --sv-surface: light-dark(#ffffff, #111114);
  --sv-surface-2: light-dark(#f4f4f5, #18181b);
  --sv-ink: light-dark(#18181b, #f4f4f5);
  --sv-ink-muted: light-dark(#52525b, #a1a1aa);
  --sv-ink-faint: light-dark(#71717a, #71717a);
  --sv-line: light-dark(#e4e4e7, #27272a);
  --sv-line-strong: light-dark(#d4d4d8, #3f3f46);
  --sv-accent: light-dark(#047857, #10b981);
  --sv-accent-strong: light-dark(#065f46, #34d399);
  --sv-accent-text: light-dark(#047857, #34d399);
  --sv-accent-soft: light-dark(#ecfdf5, rgba(16, 185, 129, 0.12));
  /* Text on an accent fill. The dark accent is a bright emerald and white on it is 2.5:1, so
     filled tabs and the tour button use this, never #fff. */
  --sv-on-accent: light-dark(#ffffff, #022c22);
  /* Viewer-only: the chip fill a hotspot badge falls back to before its hue is known. The
     badges are always white-on-fill, so this is the deep emerald (white 5.5:1) in both schemes
     rather than the bright dark-scheme accent. */
  --sv-accent-chip: #047857;
  /* Darker than the app canvas (#09090b) on purpose: the stage should recede behind the
     design image rather than sit level with the page around it. */
  --sv-stage-bg: light-dark(#e9e9ee, #000);
  /* Pop-out lift factor. The sharp layer, the spot frame, and every hotspot sitting on
     the revealed rect all scale by exactly this -- any divergence shows up directly as
     hotspots drifting off the design they label, so it lives in one place. */
  --sv-spot-scale: 1.05;
  /* Scrim strength while a spotlight is open, as a brightness multiplier: .5 = 50% dimmer.
     Both the dimmed image layer and the stage background behind it derive from this one
     number, so they can never drift apart. */
  --sv-dim: .5;
  /* Fill for every OTHER anchor's chip while an item is open -- one grey, no hue, so the
     open item's tag is the only saturated label on the stage (docs/design-system.md, the
     focus row of the stage contract). Viewer-only like --sv-dim: no app token to mirror.
     White text clears 4.5:1 on both branches. */
  --sv-chip-neutral: light-dark(#5b5b66, #55555f);
  /* Height of the stage FRAME -- the dark box the design sits inside. One value for every
     design on a screen, which is what stops the layout jumping when the reader switches
     design tabs: a 420x560 modal and a 1440x900 screen now occupy the same box.
     Viewport-relative is fine and is not what nav-renderer.test.ts guards: that test
     requires the stage to ignore page chrome ABOVE it, and vh does.
     The px cap prevents excessive dead background on very tall viewports (e.g. 1440×2000,
     where 72vh would be ~1440px for a ~517px design); 900px bounds that while letting 72vh
     win at every ordinary window size. */
  --sv-stage-h: min(72vh, 900px);
  /* The callout connector is the one place a second hue is used. Everything else in the
     viewer is the single emerald accent (docs/design-system.md); this line has to be picked
     out from a dimmed screenshot along its whole length, and a two-stop run reads as one
     deliberate thread rather than another UI element in the accent colour.
     Amber-to-cyan. It ran violet-to-cyan until the accent became violet and the start stop
     WAS the accent; amber sits far from the emerald accent on the wheel and both stops stay
     saturated enough to read
     over a dimmed screenshot. Light-scheme stops are darker because the line still crosses
     a mid-grey dimmed surround. */
  --sv-callout-from: light-dark(#d97706, #fbbf24);
  --sv-callout-to: light-dark(#0891b2, #22d3ee);

  position: relative;
  color-scheme: dark;
  color: var(--sv-ink);
  font-family: var(--font-sans-base, -apple-system, "Segoe UI", Roboto, sans-serif), -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
}
/* The app's opt-out from the pinned dark above. The host sets this class on the container
   it mounts the viewer into (apps/web ViewerMount), so it is present in the app and absent
   from the standalone export -- the export file never contains the class and therefore
   cannot accidentally inherit a theme from a page it was opened in.
   \`color-scheme\` is an inherited property, so \`inherit\` simply restores what pinning it
   to dark had switched off: the value on the host <html>, which is where the app's theme
   toggle writes. Every \`light-dark()\` above then resolves against the app's theme with no
   further plumbing, and no token has to be duplicated a third time. */
.sv-host-themed .sv-root { color-scheme: inherit; }
.sv-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
.sv-tabs, .sv-mode-switch, .sv-lang-switch { display: flex; gap: 6px; }
/* Design labels come straight from Figma page names and run long ("[Ad_CL_003] Candidate
   detail_Accept Naitei-Profile/Basic Information"). Unbounded, they wrap to 3-4 lines INSIDE
   the button and a screen with a dozen designs turns its tab bar into a wall. Bound the
   button and wrap the ROW instead; the full label stays reachable via each tab's title. */
.sv-tabs { flex-wrap: wrap; }
.sv-tabs .sv-btn { display: inline-flex; align-items: center; gap: 6px; max-width: 22ch; }
.sv-tab-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-btn {
  background: var(--sv-surface); color: var(--sv-ink-muted); border: 1px solid var(--sv-line-strong); border-radius: 6px;
  padding: 6px 14px; font-size: 13px; cursor: pointer; line-height: 1.2;
  transition: background-color .15s ease, color .15s ease, border-color .15s ease;
}
.sv-btn:hover { background: var(--sv-surface-2); color: var(--sv-ink); }
.sv-btn.active { background: var(--sv-accent); color: var(--sv-on-accent); border-color: var(--sv-accent); }
/* How many spec items sit on this design. Labels repeat across designs in real files, so
   this number is often the only thing distinguishing two identically-named tabs. */
.sv-tab-count {
  flex: none; min-width: 18px; padding: 0 5px; border-radius: 9px;
  background: var(--sv-surface-2); color: var(--sv-ink-muted);
  font-size: 11px; font-weight: 700; line-height: 17px; text-align: center;
}
/* The active tab fills with the accent and flips its text to --sv-on-accent -- the muted pill
   would vanish into it, so it gets its own translucent-on-accent treatment rather than inheriting. */
.sv-btn.active .sv-tab-count { background: color-mix(in srgb, var(--sv-on-accent) 16%, transparent); color: var(--sv-on-accent); }
/* A design nobody has specced yet. Kept visible, not hidden: "this design exists and has
   nothing on it" is real information, and hiding the tab would conceal the missing work. */
.sv-btn.empty { opacity: .5; }
.sv-btn:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 2px; }
.sv-spacer { flex: 1 1 auto; }

.sv-stage-wrap { position: relative; width: 100%; }
/* The dark box. Fills its column, fixed height, and centres whatever design is showing.
   Separate from .sv-stage because .sv-stage has to stay EXACTLY the size of the image:
   every hotspot and the spotlight express themselves as a CSS % of it (see scale.ts), so
   the moment the stage is bigger than the image, every badge drifts off the thing it
   labels. Giving the background its own element is what buys that. */
.sv-stage-frame {
  height: var(--sv-stage-h);
  display: flex; align-items: center; justify-content: center;
  background: var(--sv-stage-bg); border-radius: 10px;
  border: 1px solid var(--sv-line);
  overflow: hidden;
  transition: background-color .3s ease;
}
/* Three bounds, in order: don't overflow the column; NEVER exceed the design's own pixel
   size; don't exceed the frame's height. The middle one is the whole fix -- a 420x560 modal
   used to be stretched to the column width and came out blurry and too tall, while a
   1440x900 screen came out at 37%. --sv-design-w/h are unitless numbers (stage-vars.ts),
   which is why the \`* 1px\` is here and the division works. */
/* cursor:pointer stays here rather than on the frame, for the same reason the click and
   hover handlers do: the bare background beside a 1:1 modal is not clickable, and a pointer
   cursor over it would promise a hit that handleClick -- which resolves against the stage's
   own rect -- cannot deliver. */
.sv-stage {
  position: relative; cursor: pointer;
  transform-origin: 0 0;
  border-radius: 10px; overflow: hidden;
  /* Bound 3 measures against the frame's CONTENT box, not its border box: .sv-root's global
     border-box sizing means --sv-stage-h is the frame's full height including its 1px+1px
     border, so subtracting 2px here is what stops a tall design from being computed 2px too
     tall and having its top/bottom shaved off by the frame's own overflow:hidden. */
  width: min(
    100%,
    calc(var(--sv-design-w) * 1px),
    calc((var(--sv-stage-h) - 2px) * var(--sv-design-w) / var(--sv-design-h))
  );
  aspect-ratio: var(--sv-design-w) / var(--sv-design-h);
}
.sv-stage-frame.panning { cursor: grabbing; }
.sv-stage-frame.panning .sv-stage { cursor: grabbing; }

.sv-zoom-control {
  position: absolute; right: 12px; bottom: 12px; z-index: 3;
  display: flex; align-items: center; gap: 2px;
  padding: 2px; border-radius: 8px;
  background: var(--sv-surface); border: 1px solid var(--sv-line);
  box-shadow: 0 2px 8px rgba(0, 0, 0, .18);
}
.sv-zoom-btn, .sv-zoom-pct {
  border: 0; background: transparent; color: var(--sv-ink);
  font: inherit; cursor: pointer; border-radius: 6px;
}
.sv-zoom-btn { width: 26px; height: 26px; font-size: 16px; line-height: 1; }
.sv-zoom-pct { min-width: 44px; height: 26px; font-size: 12px; font-variant-numeric: tabular-nums; }
.sv-zoom-btn:hover, .sv-zoom-pct:hover { background: var(--sv-line); }
.sv-zoom-btn:focus-visible, .sv-zoom-pct:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 1px; }
/* The image is contain-fitted, and the design no longer always fills its column -- so bare
   background shows beside or below it. That bare area now belongs to the FRAME, so the frame
   is what has to be dimmed by the same factor. Dimming .sv-stage here instead would leave a
   1:1 modal darkened inside a brightly lit box, which reads as a broken render -- the exact
   failure this rule exists to prevent, just moved one element out. Mixing toward black by
   --sv-dim is what brightness() does to the image, expressed for a flat colour. */
.sv-stage-wrap.spotlight .sv-stage-frame {
  background: color-mix(in srgb, var(--sv-stage-bg) calc(var(--sv-dim) * 100%), #000);
}
.sv-stage img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block; }
/* Paint order matters: bg-blur must be UNDER bg-sharp. bg-sharp's clip-path punches a
   "hole" that reveals the crisp image only over the active node; if the (fully opaque)
   blur layer painted on top of that hole, it would cover the reveal completely -- verified
   as a real bug in spike/viewer.html, not a theoretical risk. */
/* One scrim for both colour schemes: the surround is DARKENED via brightness, never faded
   via partial opacity. Opacity would behave differently per scheme -- it fades toward
   whatever sits behind, which is a pale bg in light and black in dark -- so a single
   opacity value cannot mean the same thing in both. brightness() does, which is why the
   dim is fully scheme-independent and opacity here is only the 0 -> 1 reveal animation. */
.sv-bg-blur {
  filter: blur(1.5px) brightness(var(--sv-dim)) saturate(.7);
  transition: opacity .3s ease;
  opacity: 0;
}
/* Pop-out lift: while a spotlight is open the sharp layer scales up slightly, anchored at
   the active node's center (transform-origin set inline per node, see spotlightOrigin) --
   the clipped reveal physically grows past its dimmed footprint, reading as a card lifted
   off the design rather than merely a sharper patch of it. */
.sv-bg-sharp {
  transition: clip-path .32s cubic-bezier(.22,.9,.24,1), transform .32s cubic-bezier(.22,.9,.24,1);
  clip-path: inset(0% 0% 0% 0%);
}
.sv-stage-wrap.spotlight .sv-bg-sharp { transform: scale(var(--sv-spot-scale)); }
.sv-stage-wrap.spotlight .sv-bg-blur { opacity: 1; }

/* The "elevated card" frame around the active node -- separate element from bg-sharp
   because clip-path discards box-shadow along with everything outside the clipped rect. */
.sv-spot-frame {
  position: absolute; pointer-events: none; opacity: 0;
  /* The open item's own anchor hue: spot-focus.tsx puts its sv-hue-N class on the frame, so
     the colour the reader followed while browsing is the colour that marks it once open, on
     the frame, its tag and the pulse alike. Falls back to the accent before hues are known. */
  --sv-focus-line: var(--sv-hue-line, light-dark(rgba(79,70,229,.75), rgba(165,180,252,.85)));
  --sv-focus-fill: var(--sv-hue-chip, var(--sv-accent-chip));
  border: 1.5px solid var(--sv-focus-line); border-radius: min(14px, 22%);
  z-index: 1;
  /* Hue halo + drop elevation + faint inner highlight -- the lift reads through the
     shadow stack as much as through the scale. */
  box-shadow:
    0 0 0 4px color-mix(in srgb, var(--sv-focus-line) 32%, transparent),
    0 10px 28px -4px light-dark(color-mix(in srgb, var(--sv-focus-fill) 35%, transparent), rgba(0,0,0,.75)),
    0 18px 44px -8px light-dark(rgba(27,27,60,.4), rgba(0,0,0,.6)),
    0 0 0 1px light-dark(rgba(255,255,255,.5), rgba(255,255,255,.08)) inset;
  transition: opacity .3s ease, transform .32s cubic-bezier(.22,.9,.24,1),
              left .32s cubic-bezier(.22,.9,.24,1), top .32s cubic-bezier(.22,.9,.24,1),
              width .32s cubic-bezier(.22,.9,.24,1), height .32s cubic-bezier(.22,.9,.24,1);
}
/* Matches .sv-bg-sharp's scale: the frame's own center IS the node center, so the default
   transform-origin produces the same rect as the origin-anchored image scale. */
.sv-stage-wrap.spotlight .sv-spot-frame { opacity: 1; transform: scale(var(--sv-spot-scale)); }

/* The frame corner the name tag attaches to is squared, so tag and frame read as one
   label-on-a-box (spot-focus.tsx sets tag-VERTICAL-HORIZONTAL from focusTagPlacement). */
.sv-spot-frame.tag-above-left, .sv-spot-frame.tag-inside-left { border-top-left-radius: 0; }
.sv-spot-frame.tag-above-right, .sv-spot-frame.tag-inside-right { border-top-right-radius: 0; }
.sv-spot-frame.tag-below-left { border-bottom-left-radius: 0; }
.sv-spot-frame.tag-below-right { border-bottom-right-radius: 0; }

/* A ring that pulses out from the open item's NUMBER a few times when an item opens or the
   reader steps to the next one -- motion is what the eye catches first, even before colour.
   It lives inside the tag's number pill, and the tag is already counter-scaled to one screen
   size, so the ring is the same few px on a full-width container and on a 9px icon, at any
   zoom. Three pulses, then still: a ring that kept flashing would fight the spec text the
   reader opened the item to read. spot-focus.tsx keys the element on the node, so every step
   remounts it and the pulse replays. */
.sv-focus-ping {
  /* Starts 24px wide around the 16px number, the same size the approved demo pulsed from. */
  position: absolute; inset: -4px; border-radius: 999px; pointer-events: none;
  border: 2px solid var(--sv-focus-line);
  animation: sv-focus-ping 2.4s cubic-bezier(.2,.7,.3,1) .15s 3 both;
}
@keyframes sv-focus-ping {
  0% { transform: scale(1); opacity: .9; }
  45%, 100% { transform: scale(2.8); opacity: 0; }
}

/* The active item's number + name, flush to its frame. Height and max-width must match
   FOCUS_TAG_HEIGHT_PX / FOCUS_TAG_MAX_WIDTH_PX in focus-rect.ts -- placement is decided
   from those constants, not from a measured tag (spot-focus.tsx overrides max-width inline
   with the room focusTagPlacement found on the chosen side). It lives INSIDE the frame, so it inherits
   the frame's 1.05 pop-out and the stage's zoom; the scale here undoes both so it keeps one
   screen size. The 1.5px offsets equal the frame border, so the tag meets the border's
   outer edge. pointer-events:none for the same reason as .sv-tip: it sits over the stage. */
.sv-focus-tag {
  position: absolute; z-index: 1; pointer-events: none;
  display: flex; align-items: center; gap: 5px;
  height: 20px; max-width: 200px; box-sizing: border-box; padding: 2px 8px 2px 2px;
  background: var(--sv-focus-fill); color: #fff;
  font-size: 10.5px; font-weight: 600; line-height: 16px; white-space: nowrap;
  box-shadow: 0 2px 10px rgba(0,0,0,.45);
  transform: scale(calc(1 / (var(--sv-spot-scale) * var(--sv-zoom, 1))));
}
.sv-focus-tag.num-only { padding-right: 2px; }
.sv-focus-tag-num {
  position: relative; flex: none; min-width: 16px; height: 16px; padding: 0 4px; box-sizing: border-box; border-radius: 8px;
  background: #fff; color: var(--sv-focus-fill); font-size: 9.5px; font-weight: 700; text-align: center;
  font-variant-numeric: tabular-nums;
}
.sv-focus-tag-name { overflow: hidden; text-overflow: ellipsis; }
.sv-focus-tag.above { bottom: calc(100% + 1.5px); border-radius: 6px 6px 0 0; }
.sv-focus-tag.below { top: calc(100% + 1.5px); border-radius: 0 0 6px 6px; }
.sv-focus-tag.inside { top: 0; }
.sv-focus-tag.left { left: -1.5px; }
.sv-focus-tag.right { right: -1.5px; }
.sv-focus-tag.inside.left { left: 0; border-radius: 0 0 6px 0; }
.sv-focus-tag.inside.right { right: 0; border-radius: 0 0 0 6px; }
.sv-focus-tag.above.left { transform-origin: left bottom; }
.sv-focus-tag.above.right { transform-origin: right bottom; }
.sv-focus-tag.below.left, .sv-focus-tag.inside.left { transform-origin: left top; }
.sv-focus-tag.below.right, .sv-focus-tag.inside.right { transform-origin: right top; }

/* Per-anchor hues (badge-hues.ts assigns them; BADGE_HUE_COUNT there must match the
   number of rules here). The one deliberate exception to the single-accent rule in
   docs/design-system.md: on a dense design every chip and border in the one accent colour left
   the NUMBER as the only thing telling anchors apart, and a chip centred on the seam
   between two stacked rows could belong to either. Each box, its chip and its leader now
   share one hue that no nearby box uses. The open node keeps its hue on its spot-frame, tag and pulse.
   --sv-hue-chip is the chip fill under white text (>= 4.5:1 in both schemes);
   --sv-hue-line is the border/leader stroke, lighter in dark so it reads over the dimmed
   screenshot. */
.sv-hue-0 { --sv-hue-chip: #2563eb; --sv-hue-line: light-dark(#2563eb, #60a5fa); }
.sv-hue-1 { --sv-hue-chip: #047857; --sv-hue-line: light-dark(#047857, #34d399); }
.sv-hue-2 { --sv-hue-chip: #c2410c; --sv-hue-line: light-dark(#c2410c, #fb923c); }
.sv-hue-3 { --sv-hue-chip: #a21caf; --sv-hue-line: light-dark(#a21caf, #e879f9); }
.sv-hue-4 { --sv-hue-chip: #0e7490; --sv-hue-line: light-dark(#0e7490, #22d3ee); }
.sv-hue-5 { --sv-hue-chip: #e11d48; --sv-hue-line: light-dark(#e11d48, #fb7185); }
.sv-hue-6 { --sv-hue-chip: #a16207; --sv-hue-line: light-dark(#a16207, #facc15); }
.sv-hue-7 { --sv-hue-chip: #7c3aed; --sv-hue-line: light-dark(#7c3aed, #a78bfa); }

.sv-hotspot {
  position: absolute; border: 1.5px solid var(--sv-hue-line, var(--sv-accent-text)); border-radius: 3px;
  opacity: 0; background: transparent; padding: 0;
  transition: opacity .12s ease, transform .32s cubic-bezier(.22,.9,.24,1);
}
/* A hotspot inside the revealed rect overlays the SCALED sharp layer, so it must carry the
   same scale about the same point (transform-origin set inline per hotspot, see
   nestedHotspotOrigin) -- otherwise the nodes nested in a selected container node sit
   offset from the design content they mark. Hotspots outside the reveal show through the
   unscaled blur layer and are deliberately left alone. */
/* Spotlight-only on purpose, NOT extended to .reveal-all: this scale exists to match the
   spotlight's scaled sharp layer. With reveal-all on and no spotlight open there is no
   scaled layer to match, so applying it would push these hotspots off the content they
   mark. ("reveal" in the comment above means the spotlight's revealed rect, a different
   thing from the .reveal-all toggle.) */
.sv-stage-wrap.spotlight .sv-hotspot.nested { transform: scale(var(--sv-spot-scale)); }
/* While a spotlight is open, the OTHER hotspots stay faintly visible so the reader can
   see where to jump next without hunting blind; hover/focus still brings one to full. */
/* .reveal-all is the toolbar toggle: same treatment, asked for explicitly instead of implied
   by an open spotlight. One opacity for both, so toggling on and then clicking a hotspot
   doesn't make the others shift brightness for no reason. */
.sv-stage-wrap.spotlight .sv-hotspot,
.sv-stage-wrap.reveal-all .sv-hotspot { opacity: .55; }
.sv-hotspot.hover, .sv-hotspot:focus-visible,
.sv-stage-wrap.spotlight .sv-hotspot.hover, .sv-stage-wrap.spotlight .sv-hotspot:focus-visible,
.sv-stage-wrap.reveal-all .sv-hotspot.hover, .sv-stage-wrap.reveal-all .sv-hotspot:focus-visible { opacity: 1; }
/* While the pointer is on an anchor, push every other visible one further back so the
   hovered box stands out from a wall of same-weight outlines. Keyed on .has-hover (set only
   while something is hovered) rather than on .hover alone, since the active node also
   carries .hover and must not dim the rest on its own. */
.sv-stage-wrap.has-hover.spotlight .sv-hotspot:not(.hover):not(:focus-visible),
.sv-stage-wrap.has-hover.reveal-all .sv-hotspot:not(.hover):not(:focus-visible) { opacity: .22; }
/* Focus state (an item is open): every anchor that is neither the open one nor hovered steps
   back to one neutral chip -- no hue, no box border, smaller. Pairing chips to boxes by hue
   is a browsing job; while reading one item, eight saturated hues made the open item's own
   marker just one more colour to search through. Hovering an anchor (.hover) restores its
   hue, border and size, so jumping to it stays one look away. Specificity: 5 classes, above
   the .55 spotlight/reveal-all rule (3) and below the has-hover .22 rule (6), which still
   wins while something is hovered. The chip stays centred on its corner (inset = -size/2),
   so the de-collision offsets computed at 18px stay correct and only gain clearance. */
.sv-stage-wrap.spotlight .sv-hotspot:not(.hover):not(:focus-visible) { opacity: .85; border-color: transparent; }
.sv-stage-wrap.spotlight .sv-hotspot:not(.hover):not(:focus-visible) .sv-badge {
  top: -7px; left: -7px; width: 14px; height: 14px; font-size: 8px;
  background: var(--sv-chip-neutral); color: #fff;
  /* White separating ring: over a light design the dimmed surround is mid-grey and a grey fill
     alone is ~1.5:1 against it. With the ring at this opacity it clears 3:1 (WCAG 1.4.11) on
     light and dark surrounds alike. */
  box-shadow: 0 0 0 1px #fff;
}
/* The open item's own chip gives way to its tag (spot-focus.tsx), which carries the number. */
.sv-stage-wrap.spotlight .sv-hotspot[aria-pressed="true"] .sv-badge { visibility: hidden; }
/* The active node's own hotspot rect is slightly smaller than the scaled-up reveal --
   its border would draw a second, misaligned box inside the spot-frame, so only the
   badge stays visible for it. */
.sv-hotspot[aria-pressed="true"] { border-color: transparent; }
.sv-hotspot:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 1px; }
/* 18px must stay in sync with BADGE_DIAMETER_PX in use-badge-layout.ts -- that is the size
   the de-collision pass tests collisions against. The -9px inset centres the chip on the
   hotspot's top-left corner (its bbox corner); a displaced chip adds a translate on top,
   set inline per badge. */
.sv-badge {
  position: absolute; top: -9px; left: -9px; width: 18px; height: 18px; border-radius: 50%;
  background: var(--sv-hue-chip, var(--sv-accent-chip)); color: #fff; font-size: 10px; font-weight: 700;
  display: flex; align-items: center; justify-content: center; pointer-events: none;
}
/* An imported item's original ID (B6, BR-12) does not fit the circle: only that chip grows into a pill. */
.sv-badge.sv-badge-code {
  width: auto; min-width: 18px; padding: 0 5px; box-sizing: border-box; border-radius: 9px; white-space: nowrap;
}
/* A visible chip takes the pointer, so hovering or clicking #25 acts on node 25 -- the
   stage resolves it by data-sv-chip (use-stage-interaction.ts) instead of hit-testing
   whatever box lies under the chip. Only while visible: an invisible chip catching the
   pointer would hijack hover on the neighbouring box it overhangs. */
.sv-stage-wrap.spotlight .sv-badge, .sv-stage-wrap.reveal-all .sv-badge, .sv-hotspot.hover .sv-badge {
  pointer-events: auto; cursor: pointer;
}
/* The hovered node's number + name, so a design can be scanned without opening every item.
   A sibling of the hotspot buttons, never a child -- hotspots inside an open spotlight are
   scaled (.sv-hotspot.nested) and would drag the text along with them.
   pointer-events:none is load-bearing, not decoration: this sits over the stage, which is
   what hit-tests clicks, so anything else here would swallow them. Which edge it anchors to
   is decided per node in hotspot-tip.tsx; it always grows toward the middle of the stage, so
   the stage's overflow:hidden cannot clip it however long the name is. */
.sv-tip {
  position: absolute; pointer-events: none; z-index: 2;
  max-width: min(240px, 60%);
  display: flex; align-items: center; gap: 6px;
  padding: 4px 9px; border-radius: 6px;
  background: light-dark(rgba(27,27,34,.92), rgba(38,38,48,.95));
  color: #fff; font-size: 11.5px; line-height: 1.45; font-weight: 550;
  border: 1px solid light-dark(rgba(255,255,255,.12), rgba(255,255,255,.14));
  box-shadow: 0 4px 14px rgba(0,0,0,.28);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.sv-tip-num {
  flex: none; min-width: 15px; height: 15px; padding: 0 3px; border-radius: 8px;
  background: var(--sv-hue-chip, var(--sv-accent-chip)); color: #fff;
  font-size: 9.5px; font-weight: 700; line-height: 15px; text-align: center;
}

/* Hairlines from a displaced chip back to the corner it labels. Each line tracks the
   visibility of its OWN hotspot rather than the layer's -- a leader drawn to a chip nobody
   can see is just a stray mark, and in the default state only the hovered hotspot is
   visible. Mirrors the .sv-hotspot opacity ladder exactly. */
.sv-badge-leaders { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.sv-badge-leaders line {
  stroke: var(--sv-hue-line, var(--sv-accent-text)); stroke-width: 1; stroke-dasharray: 2 2;
  opacity: 0; transition: opacity .12s ease;
  vector-effect: non-scaling-stroke;
}
.sv-stage-wrap.reveal-all .sv-badge-leaders line { opacity: .55; }
.sv-badge-leaders line.hover, .sv-stage-wrap.reveal-all .sv-badge-leaders line.hover { opacity: 1; }
.sv-stage-wrap.has-hover.reveal-all .sv-badge-leaders line:not(.hover) { opacity: .22; }
/* Hidden while a spotlight is open: the chips of nodes nested in the active one ride the
   sharp layer's 5% pop-out scale (see .sv-hotspot.nested) but this unscaled layer does not,
   so its lines would drift off those chips by a few pixels for the whole animation. */
.sv-stage-wrap.spotlight .sv-badge-leaders line { opacity: 0; }

/* Apple-teardown callout: a thin line from the active node out to a single card holding
   name/type/spec -- Explore mode only (Table mode shows the same info in its sheet row). */
.sv-callout-svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; opacity: 0; transition: opacity .2s ease .08s; }
.sv-stage-wrap.spotlight .sv-callout-svg { opacity: 1; }
/* Not a neutral hairline: this line crosses the dimmed surround, so a translucent grey
   stroke sinks into it and the reader loses the thread between the node and the card
   explaining it. The stroke itself is a gradient defined per instance in explore.tsx (the
   gradient vector has to follow the line's own endpoints, which only the component knows);
   the glow lives here. */
.sv-callout-svg line {
  stroke-width: 1.5;
  filter: drop-shadow(0 0 4px light-dark(rgba(124,58,237,.45), rgba(168,85,247,.5)));
}
/* Endpoints, so the eye can find where the line starts and where it lands rather than
   tracing it. Each end takes the gradient stop nearest to it, so the two dots read as the
   ends of one thread rather than as two unrelated marks: a hollow ring on the node's edge,
   a solid glowing dot where it meets the card. */
.sv-callout-svg .sv-callout-anchor {
  fill: light-dark(#fff, #17171d);
  stroke: var(--sv-callout-from);
  stroke-width: 1.5;
}
.sv-callout-svg .sv-callout-cap {
  fill: var(--sv-callout-to);
  filter: drop-shadow(0 0 4px var(--sv-callout-to));
}
/* The spec panel. Docked to the stage-wrap's RIGHT edge by default -- the design is centred in
   its frame, so the right gutter is empty space the panel can live in without ever covering the
   design (the old callout anchored INSIDE the stage and overlapped it). It is a flex column so a
   long spec scrolls inside the body while the header (drag handle) and the tour footer stay put.
   max-height is the frame's height, not the wrap's, so the panel never runs past the design box
   into the hint line below it. Only opacity transitions: the panel holds its docked position
   across tour steps, so there is no per-step position animation to smooth, and killing the
   position transition is also what lets a drag track the pointer 1:1 (see .dragging). */
.sv-callout-card {
  position: absolute; right: 12px; top: 12px;
  /* 380px on a desktop where the design leaves a wide gutter; never wider than the column
     itself, so on a phone (no gutter) it fits instead of overflowing the viewport. */
  width: min(380px, calc(100% - 24px));
  max-height: calc(var(--sv-stage-h) - 24px);
  display: flex; flex-direction: column; opacity: 0;
  background: color-mix(in srgb, var(--sv-surface) 94%, transparent);
  backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--sv-line); border-radius: 12px;
  box-shadow: 0 20px 50px rgba(0,0,0,.35);
  transition: opacity .2s ease .08s;
}
.sv-stage-wrap.spotlight .sv-callout-card { opacity: 1; }
/* Once dragged, the panel is placed by inline left/top -- right must yield or it would be
   over-constrained (left + right + a fixed width) and the inline left would be ignored. */
.sv-callout-card.floating { right: auto; }
/* No transition while a drag is live so the panel sits exactly under the pointer, and no text
   selection as the cursor sweeps across the header. */
.sv-callout-card.dragging { transition: none; user-select: none; }
/* The draggable header. Holds the title + meta and is the only grab surface -- the body and
   footer stay interactive (scroll, tour buttons). */
.sv-callout-head { position: relative; flex: none; padding: 16px 18px 12px; cursor: grab; touch-action: none; }
.sv-callout-card.dragging .sv-callout-head { cursor: grabbing; }
.sv-drag-grip {
  position: absolute; top: 12px; right: 14px; color: var(--sv-ink-faint);
  font-size: 14px; line-height: 1; letter-spacing: 1px; pointer-events: none; user-select: none;
}
/* The scrolling middle. A long Logic value scrolls here instead of stretching the whole panel
   into a "snake"; the header and footer stay pinned above and below it. */
.sv-callout-body { flex: 1 1 auto; overflow-y: auto; padding: 4px 18px 14px; }
.sv-callout-card h2 { font-size: 15px; margin: 0 0 3px; padding-right: 22px; font-weight: 650; display: flex; align-items: center; gap: 8px; }
.sv-callout-card .sv-num {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 19px; height: 19px; border-radius: 50%; background: var(--sv-hue-chip, var(--sv-accent-chip)); color: #fff;
  font-size: 11px; font-weight: 800;
}
.sv-callout-card .sv-meta { color: var(--sv-ink-muted); font-size: 11.5px; margin: 0 0 0 27px; }
/* Icon column + text column. The icon is nudged down by its top margin so it sits on the
   label's cap height rather than the line box, and it never shrinks -- a long wrapped value
   must push the text column, not squeeze the glyph out of shape. */
.sv-callout-card .sv-field { display: flex; gap: 10px; margin-bottom: 12px; }
.sv-callout-card .sv-field-icon { flex: none; margin-top: 1px; color: var(--sv-ink-muted); }
.sv-callout-card .sv-field-body { min-width: 0; }
.sv-callout-card .sv-field label { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: var(--sv-ink-muted); margin-bottom: 3px; }
.sv-callout-card .sv-val { font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.sv-callout-card .sv-empty { color: var(--sv-ink-muted); font-size: 12.5px; font-style: italic; margin: 0; }

/* Tour footer: where the reader is in this design's items, and how to move. Explore mode
   only -- Table mode's row list is already the item list. Separated from the spec fields by
   a rule so a long Logic value cannot visually run into the controls. */
/* Pinned to the panel's bottom (flex:none in the card's column) so the nav is always reachable
   no matter how far the spec body scrolls. Carries its own padding now the card itself has none. */
.sv-tour { flex: none; margin-top: 0; padding: 12px 18px 14px; border-top: 1px solid var(--sv-line); }
.sv-tour-status { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.sv-tour-count { flex: none; font-size: 11.5px; font-weight: 650; color: var(--sv-ink-muted); font-variant-numeric: tabular-nums; }
.sv-tour-bar { flex: 1 1 auto; height: 4px; border-radius: 2px; background: var(--sv-line); overflow: hidden; }
.sv-tour-bar span { display: block; height: 100%; border-radius: 2px; background: var(--sv-accent); transition: width .32s cubic-bezier(.22,.9,.24,1); }
.sv-tour-nav { display: flex; gap: 8px; }
.sv-tour-btn {
  flex: 1 1 0; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 7px 10px; border-radius: 7px; border: 1px solid var(--sv-line-strong);
  background: var(--sv-surface); color: var(--sv-ink); font-size: 12.5px; font-weight: 600;
  cursor: pointer; line-height: 1.2;
  transition: background-color .15s ease, border-color .15s ease, color .15s ease;
}
.sv-tour-btn:hover:not(:disabled) { background: var(--sv-surface-2); }
.sv-tour-btn.primary { background: var(--sv-accent); border-color: var(--sv-accent); color: var(--sv-on-accent); }
/* The filled button has to restate its background on hover, and at matching specificity.
   The generic hover rule above is three (class + :hover + :not(:disabled)) against this
   button's two (class + class), so it otherwise wins and swaps in the pale surface colour
   while the light text stays -- leaving light on near-white, i.e. an invisible button. */
.sv-tour-btn.primary:hover:not(:disabled) {
  background: var(--sv-accent-strong);
  border-color: var(--sv-accent-strong);
  color: var(--sv-on-accent);
}
/* Kept visible rather than hidden at the ends of a design: a control that vanishes moves the
   other button under the cursor mid-tour. Dimmed says "this is the end" without shifting. */
.sv-tour-btn:disabled { opacity: .4; cursor: default; }
.sv-tour-btn:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 2px; }
.sv-hint { font-size: 12px; color: var(--sv-ink-faint); margin-top: 12px; }
.sv-hint-count { color: var(--sv-ink-muted); font-weight: 650; }

/* Table mode: stage (left) + spec sheet (right), same stage mechanics minus the callout. */
.sv-table-layout { display: flex; gap: 20px; align-items: flex-start; }
.sv-table-layout .sv-stage-wrap { flex: 1 1 auto; width: auto; min-width: 0; position: sticky; top: 12px; }
/* width:auto overrides the base rule's width:100% so flex-basis:auto doesn't resolve to the
   full container -- otherwise the wrap's flex weight inflates and the pane gets starved below
   its intended 620px ceiling. Without this, a 2000px viewport was giving ~1400px to the stage
   and ~576px to the pane instead of the intended ~1265px / 620px split. */
/* A readable ceiling, not a share of the page. The sheet layout's logic paragraph is the
   widest thing here, and at a 55% share of an uncapped page it ran ~1300px -- long enough
   that the eye loses the line on every wrap, which is the same reading failure the nine
   columns caused, just from the other direction. The ceiling holds it near a 90-character
   measure; at 12.5px with this font, 620px is where that lands. Whatever the sheet does not
   need goes to the stage, which is where the design was starved. */
.sv-table-pane {
  flex: 0 1 auto; width: min(100%, 620px); max-height: 80vh; overflow: auto;
  background: var(--sv-surface); border: 1px solid var(--sv-line); border-radius: 10px;
}
/* Below 1240px the two-pane split would give the stage less width than the old 45% rule did,
   so stacking is strictly better: the design gets the full pane width instead of a squeezed
   column. At 1240px crossover both layouts offer ~520px; below that the stage column shrinks
   further with the container in two-pane (losing pixels the reader complained about) but grows
   in stack (gaining the full width). This odd number is the break-even point. Stacked, one
   column: the stage frame drops its fixed height and hugs the design. */
@media (max-width: 1240px) {
  .sv-table-layout { flex-direction: column; }
  .sv-table-layout .sv-stage-wrap { flex: 1 1 auto; width: 100%; min-width: auto; position: static; top: auto; }
  .sv-table-pane { flex: 0 1 auto; width: 100%; }
  .sv-stage-frame { height: auto; }
}

/* Phone and small tablet. The viewer is the one surface a client actually opens on a phone --
   it is the read-only deliverable, not the authoring tool -- so this is a real layout rather
   than damage control.
   The tab bar is what breaks first. \`.sv-tabs\` wraps, which is right on a desktop where the
   tabs run 3-4 per row; on a 390px screen each 22ch button takes a full row of its own, and a
   screen with ten designs pushes the design itself ~460px down the page. The reader scrolls
   through a wall of tab buttons to reach the thing they opened the page for.
   So below 640px the bar stops wrapping and scrolls sideways instead: fixed height, one row,
   swipe to reach the rest. \`scroll-snap\` makes the swipe land on a tab rather than between
   two, and \`-webkit-overflow-scrolling\` keeps the momentum feel on iOS.
   Tabs also get narrower (14ch) and the row keeps its scrollbar hidden -- a visible scrollbar
   over a 36px-tall strip costs more than the affordance is worth, and the partially-visible
   next tab already signals that the row continues. */
@media (max-width: 640px) {
  .sv-tabs {
    flex-wrap: nowrap;
    overflow-x: auto;
    scroll-snap-type: x proximity;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    padding-bottom: 2px;
  }
  .sv-tabs::-webkit-scrollbar { display: none; }
  .sv-tabs .sv-btn { flex: none; max-width: 14ch; scroll-snap-align: start; }

  /* Touch targets. 6px/14px padding gives a ~30px-tall control; a fingertip needs ~44px, and
     these are the viewer's primary navigation. */
  .sv-btn { padding: 9px 14px; }

  /* The stage frame's \`min(72vh, 900px)\` assumes a landscape-ish window. On a 390x844 phone
     72vh is ~600px of frame for a design that renders ~180px wide, which is mostly empty
     background. Hugging the design is what the stacked layout above already does at 1240px;
     this extends it to the explore mode, where the frame height was still fixed. */
  .sv-stage-frame { height: auto; }
}
/* Not sticky: the per-design count is permanently visible on the design tab anyway, so this
   line may scroll away -- the sheet has no sticky header of its own to compete with either. */
.sv-table-summary {
  margin: 0; padding: 9px 12px; font-size: 12px; color: var(--sv-ink-muted);
  background: var(--sv-surface); border-bottom: 1px solid var(--sv-line);
}
/* Rows for the design currently on the stage. The sheet is screen-wide, so this is what
   makes "5 of these 296 items are the picture you're looking at" visible while scanning.
   On the row itself, not a first cell -- there are no cells any more. */
.sv-row.on-stage { box-shadow: inset 2px 0 0 var(--sv-accent); }
.sv-sheet-section + .sv-sheet-section .sv-section-heading { border-top: 1px solid var(--sv-line); }
.sv-section-heading {
  margin: 0; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em;
  color: var(--sv-ink-muted); padding: 10px 12px 6px;
}
.sv-sheet { list-style: none; margin: 0; padding: 0; }
/* The nine-column grid is gone. It had no column widths at all, so the browser sized every
   column by min-content: the Logic column -- the one holding the longest text -- came out
   narrowest, the table overflowed its own scroll container, and rows ran hundreds of pixels
   tall wrapping one word per line. A row is now one readable block. */
.sv-row {
  display: flex; gap: 10px; align-items: flex-start; cursor: pointer;
  padding: 9px 12px; border-bottom: 1px solid var(--sv-line);
  /* Not the 60px this used to clear: that number cleared a sticky .sv-table th inside this
     same scroll container, and that header is gone (.sv-table-summary above it is not
     sticky -- see its own comment). A row already visible within the old margin no longer
     has anything to clear, so this only has to keep a scrolled-to row from sitting flush
     against the pane's own edge -- in line with the row's own padding. */
  scroll-margin: 12px;
}
.sv-row:hover { background: var(--sv-surface-2); }
.sv-row.active { background: var(--sv-accent-soft); }
.sv-row:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: -2px; }
.sv-row-badge {
  flex: none; font-size: 11px; font-family: ui-monospace, monospace; color: var(--sv-ink-muted);
  font-variant-numeric: tabular-nums; padding-top: 2px; min-width: 2ch; text-align: right; white-space: nowrap;
}
/* min-width:0 so a long unbroken token (a URL in a format field) shrinks the flex item
   rather than pushing the row wider than the pane. */
.sv-row-body { min-width: 0; flex: 1 1 auto; }
.sv-row-name { margin: 0; font-size: 12.5px; font-weight: 600; color: var(--sv-ink); }
.sv-chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0 0; }
.sv-chip {
  font-size: 10px; color: var(--sv-ink-muted); background: var(--sv-surface-2);
  border-radius: 4px; padding: 1px 6px; max-width: 100%; overflow-wrap: anywhere;
}
.sv-chip.on { color: var(--sv-accent-text); background: var(--sv-accent-soft); }
/* pre-wrap for the same reason .sv-logic-text has it: the line breaks an author typed are
   part of the spec, and collapsing them silently rewrites their content. */
.sv-row-logic {
  margin: 5px 0 0; font-size: 12.5px; line-height: 1.55; color: var(--sv-ink-muted);
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.sv-row .sv-design-tag {
  display: inline-block; max-width: 140px; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; vertical-align: middle; font-size: 10px; color: var(--sv-ink-muted);
  background: var(--sv-surface-2); border-radius: 4px; padding: 1px 6px; margin-left: 6px;
}
.sv-row .sv-unspecified, .sv-read-card > .sv-unspecified { color: var(--sv-ink-faint); font-style: italic; }

.sv-logic { border: 1px solid var(--sv-line); border-radius: 6px; margin: 0 0 12px; background: var(--sv-surface); }
.sv-no-design { margin: 0; padding: 24px 12px; color: var(--sv-ink-muted); text-align: center; }
.sv-logic-toggle {
  display: block; width: 100%; text-align: left; padding: 8px 12px; font-size: 13px;
  font-weight: 600; color: var(--sv-ink); background: none; border: 0; cursor: pointer;
}
.sv-logic-toggle:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: -2px; }
.sv-logic-body { padding: 0 12px 10px; }
.sv-logic-hint { margin: 0 0 8px; font-size: 11.5px; color: var(--sv-ink-muted); }
.sv-logic-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.sv-logic-item { display: flex; gap: 8px; align-items: flex-start; }
.sv-logic-item.active { outline: 2px solid var(--sv-accent-text); outline-offset: 4px; border-radius: 4px; }
.sv-logic-badge {
  flex: none; font-size: 10.5px; font-family: ui-monospace, monospace; color: var(--sv-ink-muted);
  background: var(--sv-surface-2); border-radius: 4px; padding: 2px 6px; margin-top: 1px;
}
.sv-logic-content { min-width: 0; }
.sv-logic-name { margin: 0; font-size: 12.5px; font-weight: 600; color: var(--sv-ink); }
.sv-logic-text { margin: 2px 0 0; font-size: 12.5px; color: var(--sv-ink-muted); white-space: pre-wrap; }
.sv-logic-text.sv-unspecified { color: var(--sv-ink-faint); font-style: italic; }

/* Copy-link button (copy-link-button.tsx), in the callout head, the active table row and each
   business-logic item. Quiet by default -- it is a secondary action beside the content. The
   fallback field only appears when the clipboard refused, so its width can take the full row. */
.sv-copy-link { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; cursor: auto; }
.sv-callout-card .sv-copy-link { margin-left: 27px; }
.sv-copy-link-btn {
  display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; font-size: 11.5px;
  color: var(--sv-ink-muted); background: none; border: 1px solid var(--sv-line-strong);
  border-radius: 999px; cursor: pointer;
}
.sv-copy-link-btn .sv-field-icon { margin: 0; width: 13px; height: 13px; }
.sv-copy-link-btn:hover { color: var(--sv-accent-text); border-color: var(--sv-accent-text); }
.sv-copy-link-btn:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 2px; }
.sv-copy-link-btn.done { color: var(--sv-accent-text); border-color: var(--sv-accent-text); background: var(--sv-accent-soft); }
.sv-copy-link-fallback { display: flex; flex-direction: column; gap: 4px; width: 100%; font-size: 11.5px; color: var(--sv-ink-muted); }
.sv-copy-link-fallback input {
  width: 100%; min-width: 0; padding: 4px 6px; font: 11.5px ui-monospace, monospace; color: var(--sv-ink);
  background: var(--sv-surface-2); border: 1px solid var(--sv-line-strong); border-radius: 4px;
}

/* Links to the source file (source-links.tsx): in every heading of Table's cards, and beside the
   copy-link button in Explore. As quiet as that button -- the reader came for the spec. */
.sv-source-links {
  display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 7px; cursor: auto;
  font-size: 11px; font-weight: 400; color: var(--sv-ink-faint);
}
.sv-source-links .sv-field-icon { flex: none; margin: 0; width: 12px; height: 12px; color: inherit; }
.sv-source-links a, .sv-source-links button {
  font: inherit; font-family: ui-monospace, monospace; color: var(--sv-ink-muted); text-decoration: none;
  background: none; border: 0; padding: 0; cursor: pointer;
}
.sv-source-links a:hover, .sv-source-links button:hover { color: var(--sv-accent-text); text-decoration: underline; }
.sv-source-links a:focus-visible, .sv-source-links button:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 2px; border-radius: 2px; }
.sv-callout-card .sv-source-links, .sv-row .sv-source-links, .sv-logic-item .sv-source-links { display: flex; margin-top: 6px; }
.sv-callout-card .sv-source-links { margin-left: 27px; }

/* Formatted spec logic (spec-text.tsx). Compact on purpose: it sits in a callout card, a table
   row and the logic panel, all of which set the font size -- these rules only add structure. */
.sv-md { overflow-wrap: anywhere; }
.sv-md > *, .sv-md blockquote > * { margin: 0; }
.sv-md > * + *, .sv-md blockquote > * + * { margin-top: 6px; }
.sv-md blockquote { padding-left: 10px; border-left: 3px solid var(--sv-line-strong); }
.sv-md ul, .sv-md ol { padding-left: 1.3em; margin: 0; }
/* Explicit markers: Tailwind's preflight (ul, ol { list-style: none }) strips them inside apps/web,
   and the UA's nested-list rule turns a list inside the logic panel's <ul> into circles. These
   selectors outrank both (and .sv-logic-list); only a list nested in an item gets circles. */
.sv-md ul { list-style: disc outside; }
.sv-md ol { list-style: decimal outside; }
.sv-md li ul { list-style: circle outside; }
.sv-md li + li { margin-top: 2px; }
.sv-md li > ul, .sv-md li > ol { margin-top: 2px; }
.sv-md .sv-md-h { font-weight: 600; color: var(--sv-ink); }
.sv-md strong { font-weight: 600; color: var(--sv-ink); }
.sv-md code {
  font-family: ui-monospace, monospace; font-size: .92em;
  background: var(--sv-surface-2); border-radius: 4px; padding: 0 4px;
}
.sv-md .sv-md-code, .sv-md .sv-md-diagram pre {
  overflow-x: auto; white-space: pre; overflow-wrap: normal; padding: 8px 10px; margin: 0;
  background: var(--sv-surface-2); border: 1px solid var(--sv-line-strong); border-radius: 6px;
}
.sv-md pre code { background: none; padding: 0; }
/* Labels were measured outside the text, so they must not take on its wrapping. */
.sv-md .sv-md-diagram { overflow-x: auto; overflow-wrap: normal; white-space: normal; }
.sv-md a { color: var(--sv-accent-text); text-decoration: underline; text-underline-offset: 2px; }
/* Tham chiếu spec (ref-chip.tsx, backlinks.tsx). A chip is a button or a link depending on
   where it leads; both look the same, and a broken one reads as struck-through text. */
.sv-ref {
  display: inline; font: inherit; color: var(--sv-accent-text); background: var(--sv-accent-soft);
  border: 1px solid transparent; border-radius: 4px; padding: 0 4px; cursor: pointer; text-decoration: none;
}
a.sv-ref:hover, button.sv-ref:hover { border-color: var(--sv-accent); }
span.sv-ref { cursor: default; }
.sv-ref-code { font-size: .8em; opacity: .6; text-decoration: none; }
.sv-codes-toggle { white-space: nowrap; }
.sv-ref-broken { color: var(--sv-ink-faint); background: none; text-decoration: line-through; }
.sv-ref-note { text-decoration: none; font-size: .85em; }
.sv-ref-wrap { position: relative; }
.sv-ref-peek {
  display: none; position: absolute; z-index: 30; left: 0; top: 100%; width: min(24rem, 80vw);
  padding: 6px 8px; border: 1px solid var(--sv-line); border-radius: 6px; background: var(--sv-surface);
  color: var(--sv-ink-muted); font-size: 12px; max-height: 14rem; overflow: auto; box-shadow: 0 4px 16px rgba(0,0,0,.12);
}
/* The popover sits flush under the chip (no margin) with a ::before bridge, so the pointer
   never crosses a dead zone that would close it. */
.sv-ref-peek::before { content: ''; position: absolute; left: 0; right: 0; top: -6px; height: 6px; }
/* Hover popover only where hovering exists; on touch a tap expands the block instead. */
@media (hover: hover) {
  .sv-ref-wrap:not(.is-open):hover > .sv-ref-peek, .sv-ref-wrap:not(.is-open):focus-within > .sv-ref-peek { display: block; }
}
.sv-ref-expand {
  display: block; margin: 4px 0 6px; padding: 6px 8px; border: 1px solid var(--sv-line);
  border-left: 3px solid var(--sv-accent); border-radius: 6px; background: var(--sv-surface-2); color: var(--sv-ink-muted);
}
.sv-ref-open-full { display: inline-block; margin-top: 4px; font: inherit; font-size: 12px; color: var(--sv-accent-text); background: none; border: 0; padding: 0; cursor: pointer; text-decoration: underline; }
.sv-rule-strip {
  position: sticky; bottom: 0; z-index: 5; padding: 6px 10px; background: var(--sv-surface);
  border-top: 1px solid var(--sv-line); box-shadow: 0 -2px 8px rgba(0,0,0,.06);
}
.sv-rule-strip-body { display: flex; gap: 8px; align-items: baseline; }
.sv-rule-strip-title { flex: none; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--sv-ink-faint); }
.sv-rule-strip-list { display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: baseline; min-width: 0; font-size: 12.5px; }
/* Two chip lines even before the first measurement. Only while measuring: clipping would
   cut the hover popover otherwise. */
.sv-rule-strip-list { line-height: 20px; }
.sv-rule-strip-list.is-measuring { max-height: 42px; overflow: hidden; }
.sv-rule-strip-probe { visibility: hidden; }
.sv-rule-strip-more { white-space: nowrap; }
/* The strip sits at the bottom of the scrolling pane: popovers open upward, and an expanded
   block is bounded so it cannot cover the pane. */
.sv-rule-strip .sv-ref-peek { top: auto; bottom: 100%; }
.sv-rule-strip .sv-ref-peek::before { top: auto; bottom: -6px; }
.sv-rule-strip .sv-ref-expand { max-height: 40vh; overflow: auto; }
.sv-rule-strip-more { font: inherit; font-size: 12px; color: var(--sv-accent-text); background: none; border: 0; padding: 0 4px; cursor: pointer; }
.sv-rule-strip-compact { display: none; font: inherit; font-size: 13px; color: var(--sv-accent-text); background: none; border: 0; padding: 2px 0; cursor: pointer; }
@media (max-width: 639px) {
  .sv-rule-strip-compact { display: inline-block; }
  .sv-rule-strip:not(.is-open) .sv-rule-strip-body { display: none; }
  .sv-rule-strip-body { flex-direction: column; gap: 4px; margin-top: 4px; }
}
.sv-return-pill {
  position: fixed; z-index: 40; left: 50%; bottom: 16px; transform: translateX(-50%);
  padding: 8px 14px; border-radius: 999px; border: 1px solid var(--sv-accent); background: var(--sv-surface);
  color: var(--sv-accent-text); font: inherit; font-size: 13px; cursor: pointer; box-shadow: 0 4px 16px rgba(0,0,0,.18);
}
.sv-backlinks { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--sv-line); }
.sv-backlinks-title { margin: 0 0 4px; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--sv-ink-faint); }
.sv-backlinks ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.sv-backlinks-context { display: block; font-size: 12px; color: var(--sv-ink-muted); }
.sv-screen-backlinks { position: relative; }
.sv-screen-backlinks > summary { list-style: none; }
.sv-screen-backlinks-pop {
  position: absolute; z-index: 20; top: 100%; right: 0; width: min(24rem, 80vw); margin-top: 4px; padding: 8px;
  border: 1px solid var(--sv-line); border-radius: 8px; background: var(--sv-surface);
}

/* Formatted Markdown tables (spec-text.tsx), in every mode. The wrapper
   scrolls sideways so a wide data table never pushes the card wider than the pane. */
.sv-md .sv-md-table { overflow-x: auto; }
.sv-md table { border-collapse: collapse; font-size: 12px; min-width: 50%; }
.sv-md th, .sv-md td { border: 1px solid var(--sv-line-strong); padding: 3px 7px; text-align: left; vertical-align: top; }
.sv-md th { background: var(--sv-surface-2); color: var(--sv-ink); font-weight: 600; }
/* \`.sv-md\` breaks anywhere, which would squeeze columns to a letter each and leave nothing to
   scroll. In a cell words stay whole, and the floor keeps CJK text (breakable anywhere) readable. */
.sv-md th, .sv-md td { overflow-wrap: break-word; min-width: 6em; }
/* A popover in a cell is in the top layer (table-peek.ts): drop the browser's centring. */
.sv-ref-peek:popover-open { position: fixed; inset: auto; margin: 0; }
/* Chromium ends the :hover chain at the top layer, so the wrap's hover rule would hide the popover
   as the pointer enters it. It is mounted only while peeked, so being open is enough. */
@media (hover: hover) { .sv-ref-peek:popover-open { display: block; } }

/* Table over a reading block: the stage (left, sticky) + cards (right), the 1b layout. Same split and
   breakpoint as Table mode, so switching between the two does not move the design. */
.sv-read-layout { display: flex; gap: 20px; align-items: flex-start; }
.sv-read-layout .sv-stage-wrap { flex: 1 1 auto; width: auto; min-width: 0; position: sticky; top: 12px; }
.sv-read-pane {
  position: relative; flex: 0 1 auto; width: min(100%, 640px); max-height: 85vh; overflow: auto;
  background: var(--sv-surface); border: 1px solid var(--sv-line); border-radius: 10px;
}
/* No design (the spec arrived first): the cards take the whole width, still at a readable measure. */
.sv-read-layout.no-design .sv-read-pane { width: 100%; max-width: 880px; margin: 0 auto; }
@media (max-width: 1240px) {
  .sv-read-layout { flex-direction: column; }
  .sv-read-layout .sv-stage-wrap { width: 100%; position: static; top: auto; }
  .sv-read-pane { width: 100%; }
}
.sv-read-header {
  padding: 10px 12px; border-bottom: 1px solid var(--sv-line); font-size: 12px; color: var(--sv-ink-muted);
  display: flex; flex-direction: column; gap: 6px;
}
.sv-read-screen { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.sv-read-screen-name { font-size: 14px; font-weight: 600; color: var(--sv-ink); }
.sv-read-sync { margin: 0; display: flex; flex-wrap: wrap; gap: 8px; font-family: ui-monospace, monospace; font-size: 11.5px; }
.sv-read-counts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.sv-read-count { font-size: 11.5px; padding: 2px 7px; border-radius: 6px; background: var(--sv-surface-2); white-space: nowrap; }
.sv-read-count.is-main { font-weight: 600; color: var(--sv-ink); }
.sv-read-count.is-zero { color: var(--sv-ink-faint); }
.sv-btn.sv-read-count { padding: 2px 7px; font-size: 11.5px; }
.sv-read-warnings[open] { flex-basis: 100%; }
.sv-read-warnings > summary { list-style: none; padding: 2px 7px; font-size: 11.5px; color: light-dark(#92400e, #fbbf24); }
.sv-read-warnings > summary::-webkit-details-marker { display: none; }
.sv-read-warnings ul { margin: 6px 0 0; padding: 6px 8px; list-style: none; background: var(--sv-surface-2); border-radius: 6px; }
.sv-read-warnings li + li { margin-top: 3px; }
.sv-read-header > .sv-read-ac-context { margin: 0; }
.sv-read-switches { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.sv-read-filter { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--sv-ink-muted); }
.sv-read-bar {
  position: sticky; top: 0; z-index: 6; display: flex; align-items: center; gap: 8px;
  padding: 8px 12px; background: var(--sv-surface); border-bottom: 1px solid var(--sv-line);
}
.sv-read-tabs { flex: 1 1 auto; min-width: 0; display: flex; gap: 6px; overflow-x: auto; scrollbar-width: thin; }
.sv-open-all { flex: none; }
.sv-read-tabs .sv-btn { flex: none; max-width: 24ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Clears the sticky tab bar when a card or group is scrolled to. */
.sv-read-group, .sv-read-card { scroll-margin-top: 52px; }
.sv-read-group + .sv-read-group .sv-section-heading { border-top: 1px solid var(--sv-line); }
.sv-read-empty { margin: 0; padding: 24px 12px; color: var(--sv-ink-muted); text-align: center; font-size: 13px; }
.sv-read-card {
  position: relative; padding: 10px 12px 12px; border-bottom: 1px solid var(--sv-line); font-size: 12.5px; line-height: 1.55;
  color: var(--sv-ink-muted);
}
.sv-read-card[tabindex] { cursor: pointer; }
.sv-read-card[tabindex]:hover { background: var(--sv-surface-2); }
.sv-read-card.active { background: var(--sv-accent-soft); box-shadow: inset 3px 0 0 var(--sv-accent); }
.sv-read-card:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: -2px; }
.sv-read-card > * + * { margin-top: 8px; }
.sv-read-card-head { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; font-size: 13.5px; font-weight: 600; color: var(--sv-ink); }
.sv-read-code {
  font-family: ui-monospace, monospace; font-size: 11px; font-weight: 600; color: var(--sv-accent-text);
  background: var(--sv-accent-soft); border-radius: 4px; padding: 0 5px; white-space: nowrap;
}
.sv-read-other { font-weight: 400; font-size: 12.5px; color: var(--sv-ink-muted); }
.sv-read-type { margin: 4px 0 0; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sv-read-nobox { font-size: 11px; color: var(--sv-ink-faint); font-style: italic; }
.sv-read-label {
  margin: 0 0 3px; font-size: 10.5px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--sv-ink-faint);
}
.sv-read-facts .sv-chips { margin: 0 0 4px; }
.sv-read-gaps { padding: 6px 8px; border-left: 3px solid var(--sv-callout-from); background: var(--sv-surface-2); border-radius: 0 6px 6px 0; }
.sv-read-ac-list, .sv-read-q-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.sv-read-ac, .sv-read-question { border: 1px solid var(--sv-line); border-radius: 6px; padding: 6px 8px; background: var(--sv-surface); }
.sv-read-ac-head, .sv-read-q-head { margin: 0 0 4px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.sv-read-ac-title { font-weight: 600; color: var(--sv-ink); }
.sv-read-wait {
  font-size: 10.5px; font-weight: 600; border-radius: 4px; padding: 0 6px; white-space: nowrap;
  color: light-dark(#92400e, #fbbf24); background: light-dark(#fef3c7, rgba(251, 191, 36, .14));
}
.sv-read-gwt { display: grid; grid-template-columns: 3.6em minmax(0, 1fr); gap: 6px; }
.sv-read-gwt + .sv-read-gwt { margin-top: 3px; }
.sv-read-gwt-label { font-size: 11px; font-weight: 700; color: var(--sv-ink-faint); padding-top: 1px; }
.sv-read-ac-context { margin: 0 0 6px; font-size: 12px; }
.sv-read-ac-context > summary { cursor: pointer; color: var(--sv-ink-muted); font-weight: 600; }
.sv-read-ac-context > .sv-md { margin-top: 4px; padding: 4px 8px; background: var(--sv-surface-2); border-radius: 6px; }
.sv-read-q-status { font-size: 10.5px; color: var(--sv-ink-faint); }
.sv-read-question.is-open { border-left: 3px solid var(--sv-callout-from); }
.sv-read-q-answer { margin-top: 4px; padding-top: 4px; border-top: 1px dashed var(--sv-line); }
.sv-read-closed { margin: 4px 0 0; font-size: 11.5px; color: var(--sv-ink-faint); }
.sv-read-card.is-screen { border-bottom: 0; }
/* Out of the flow: the active card changes while the reader scrolls, and a button that added a
   line to it would move the text under their eyes. */
.sv-read-card > .sv-copy-link { position: absolute; top: 6px; right: 8px; margin: 0; z-index: 1; visibility: hidden; background: var(--sv-surface); border-radius: 999px; }
.sv-read-card.active > .sv-copy-link, .sv-read-card:hover > .sv-copy-link, .sv-read-card:focus-within > .sv-copy-link { visibility: visible; }
.sv-read-card:has(> .sv-copy-link) > .sv-read-card-head { padding-right: 110px; }
.sv-read-card .sv-design-tag {
  max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; font-weight: 400;
  color: var(--sv-ink-muted); background: var(--sv-surface-2); border-radius: 4px; padding: 1px 6px;
}
.sv-read-also { margin: 4px 0 0; font-size: 11.5px; color: var(--sv-ink-faint); }

/* The collapsed sections of an item (item-sections.tsx): one row of labels, the open ones below. */
.sv-item-sections { cursor: auto; font-size: 12.5px; line-height: 1.55; color: var(--sv-ink-muted); }
.sv-row .sv-item-sections, .sv-callout-card .sv-item-sections { margin-top: 8px; }
.sv-callout-state { margin: 0 0 12px; font-size: 12.5px; }
.sv-callout-state .sv-read-changes { margin-top: 6px; }
.sv-section-row { display: flex; flex-wrap: wrap; gap: 6px; }
.sv-section-btn {
  font: inherit; font-size: 11.5px; line-height: 1.6; padding: 1px 8px; border-radius: 6px; cursor: pointer;
  color: var(--sv-ink-muted); background: var(--sv-surface); border: 1px solid var(--sv-line-strong);
}
.sv-section-btn::before { content: '▸'; display: inline-block; width: 1em; color: var(--sv-ink-faint); }
.sv-section-btn[aria-expanded="true"]::before { content: '▾'; }
.sv-section-btn[aria-expanded="true"] { color: var(--sv-ink); background: var(--sv-surface-2); }
.sv-section-btn:hover { color: var(--sv-accent-text); border-color: var(--sv-accent-text); }
.sv-section-btn:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 2px; }
.sv-section-btn.is-waiting { color: light-dark(#92400e, #fbbf24); border-color: currentColor; }
.sv-section-btn.is-changed::after {
  content: ''; display: inline-block; width: 6px; height: 6px; margin-left: 5px; border-radius: 50%;
  vertical-align: middle; background: light-dark(#d97706, #fbbf24);
}
.sv-section-body { margin-top: 8px; }
.sv-section-rules { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.sv-section-rule { border: 1px solid var(--sv-line); border-radius: 6px; padding: 6px 8px; background: var(--sv-surface); }
.sv-section-rule-head { margin: 0 0 4px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.sv-read-own-source { margin-top: 6px; font-size: 12px; }
.sv-read-own-source > summary { cursor: pointer; color: var(--sv-ink-faint); }

/* Source state (design 2026-12-22 §5.4): yellow stale, red removed, grey not rewritten. */
.sv-read-badge {
  font: inherit; font-size: 10.5px; font-weight: 600; line-height: 1.6; border-radius: 4px; padding: 0 6px;
  white-space: nowrap; border: 1px solid transparent;
}
button.sv-read-badge { cursor: pointer; }
button.sv-read-badge:focus-visible { outline: 2px solid var(--sv-accent-text); outline-offset: 1px; }
.sv-read-badge.is-stale { color: light-dark(#854d0e, #facc15); background: light-dark(#fef9c3, rgba(250, 204, 21, .14)); border-color: light-dark(#fde047, rgba(250, 204, 21, .35)); }
.sv-read-badge.is-removed { color: light-dark(#991b1b, #fca5a5); background: light-dark(#fee2e2, rgba(248, 113, 113, .14)); border-color: light-dark(#fca5a5, rgba(248, 113, 113, .35)); }
.sv-read-badge.is-not-rewritten { color: var(--sv-ink-muted); background: var(--sv-surface-2); border-color: var(--sv-line-strong); }
.sv-read-source pre, .sv-read-changes pre {
  margin: 3px 0 0; padding: 5px 8px; max-height: 240px; overflow: auto; white-space: pre-wrap; word-break: break-word;
  font-family: ui-monospace, monospace; font-size: 11.5px; line-height: 1.5; color: var(--sv-ink);
  background: var(--sv-surface-2); border: 1px solid var(--sv-line); border-radius: 6px;
}
.sv-read-changes { display: flex; flex-direction: column; gap: 6px; padding: 6px 8px; border-left: 3px solid light-dark(#facc15, #a16207); background: var(--sv-surface); }
.sv-read-change-head { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.sv-read-change-side { margin-top: 4px; }
.sv-read-change-label { margin: 0; display: flex; align-items: baseline; gap: 6px; }
.sv-read-change-label .sv-read-label { margin: 0; }
.sv-read-commit { font-family: ui-monospace, monospace; font-size: 10.5px; color: var(--sv-ink-faint); }
.sv-read-none { margin: 2px 0 0; font-style: italic; color: var(--sv-ink-faint); }
.sv-read-piece-key {
  font: inherit; font-family: ui-monospace, monospace; font-size: 11px; font-weight: 600; color: var(--sv-ink);
  background: none; border: 0; padding: 0;
}
.sv-read-where { font-family: ui-monospace, monospace; font-size: 11px; color: var(--sv-ink-muted); word-break: break-all; }
a.sv-read-where { color: var(--sv-accent-text); }
.sv-read-source { font-size: 11.5px; }
.sv-read-source-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.sv-read-source-piece { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
.sv-read-source-piece > pre { flex-basis: 100%; }
.sv-read-source-piece.is-removed .sv-read-piece-key { text-decoration: line-through; }
.sv-read-source-mode { font-size: 10.5px; color: var(--sv-ink-faint); border: 1px solid var(--sv-line-strong); border-radius: 4px; padding: 0 4px; }
.sv-read-added, .sv-read-ack { margin: 3px 0 0; color: var(--sv-ink-muted); }
.sv-read-ack.is-waiting { color: light-dark(#92400e, #fbbf24); }

/* A spec issue in five parts (design 2026-12-22 §5.5.4). */
.sv-read-issue { display: flex; flex-direction: column; gap: 6px; margin: 4px 0; }
.sv-read-issue-title { font-weight: 600; color: var(--sv-ink); }
/* The crop: the design itself as the background, the frame shaped like the cropped region and
   the item outlined in red on every theme (it sits on the design, not on the page). */
.sv-read-crop {
  position: relative; max-width: 100%; background-repeat: no-repeat; background-color: var(--sv-stage-bg);
  border: 1px solid var(--sv-line-strong); border-radius: 6px; overflow: hidden;
}
.sv-read-crop-box { position: absolute; border: 2px solid #dc2626; border-radius: 2px; box-shadow: 0 0 0 1px rgba(255, 255, 255, .6); }
.sv-read-issue-part > .sv-read-label { margin-bottom: 2px; }
.sv-read-sides { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.sv-read-side { padding: 4px 8px; border-left: 3px solid var(--sv-line-strong); }
.sv-read-side-label { font-weight: 600; color: var(--sv-ink); }
.sv-read-quote { margin: 2px 0; white-space: pre-wrap; color: var(--sv-ink); font-style: italic; }

@media (prefers-reduced-motion: reduce) {
  .sv-stage-frame, .sv-bg-blur, .sv-bg-sharp, .sv-spot-frame, .sv-hotspot, .sv-callout-svg, .sv-callout-card,
  .sv-tour-bar span {
    transition-duration: 0s !important;
  }
  .sv-focus-ping { animation: none; }
}
`;

export function injectStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.appendChild(style);
}
