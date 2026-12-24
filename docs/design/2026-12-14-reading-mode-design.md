# Reading mode in the viewer (spec folder import, part 1b)

> Superseded on 2026-12-24: the Read mode was merged into Table, see
> `2026-12-24-merge-read-into-table-design.md`.

Date: 2026-12-14. Status: approved in conversation (short design). Follows
`2026-12-14-spec-folder-import-design.md` (part 1a, merged a01a3b0a).

## Why

The BrSE spec folders are now imported (1a), but the viewer still reads like an authoring tool:
one item at a time, no ACs, no questions. The user hand-built a reading version of one screen
(artifact "sc0101 bản đọc cho dev") and that is what "readable" means here:

- the design stays in view on one side, the spec scrolls on the other;
- the item being read is highlighted on the design, and clicking a box scrolls to that item;
- Vietnamese names first, Japanese on demand;
- each item shows its own ACs and its open questions right under it;
- data in an AC's Given is shown as a table.

The user reads alone and locally first; devs get the same view later through the HTML export
(part 3), which already embeds this viewer.

## Goals

- A third viewer mode, **Read**, beside Explore and Table, on every screen (imported or not).
- Left: the design, always visible, with zoom. The item in focus is outlined and the rest dimmed.
  Clicking a box selects that item and scrolls the right pane to it.
- Right: a scrolling list grouped by area (section), with area tabs at the top that jump to the
  area and follow the scroll. Per item card:
  - code (original ID when set, else badge) and name in the primary language; the Japanese
    (other language) name beside it when the "Japanese" switch is on;
  - item type and spec facts (required, default, format, max…), then the logic;
  - **its ACs**: every confirmed AC that targets the item, each as Given / When / Then, in AC
    order, with the AC code;
  - **its open questions**: open / answered questions linked to the item, with code, body and
    answer if any; closed ones hidden behind a count.
- Items with no box (unanchored) are listed in their own group at the end of their area.
- Screen-level rules (BR, UI, MESSAGES, STATES) get their own tab "Rules", each with the ACs
  that target it.
- ACs that target no item and no rule, and screen-level questions (no item), get a "Screen" group.
- A Markdown table inside a Given / When / Then renders as a table (the spec Markdown renderer
  already does tables; make sure the AC text goes through it).
- Scrolling the right pane moves the focus on the design to the item at the top of the pane.
- The mode works in the web app's view page and in the exported HTML (same viewer build).
- Remember the last mode and the Japanese switch per viewer (local preference, like today's mode).

## Non-goals

- No change to content: the reading mode shows what is stored, as the BrSE wrote it. Splitting a
  merged AC or rewriting text is part 2 (LLM comments) or the user's own edits.
- No comments in the reading mode yet (part 2 adds them, with the LLM marker).
- No editing from the reading mode.
- No new database tables or columns.
- Flows, overview and shared specs keep their own pages.

## Anti-goals

- The reading mode must never show something the stored spec does not say (no invented summaries,
  no AI text).
- An item, AC or question that exists for the screen must not silently disappear from the reading
  mode: anything that fits no item lands in the "Screen" group.

## Constraints

- One viewer build (`packages/viewer`) serves the app and the export; the bundle contract
  (`packages/shared/specbundle.schema.ts`, `SpecBundle`) is shared and versioned. ACs and
  questions are added to it as optional fields so old exports and callers keep working.
- Audience rules already in the bundle builder apply: the export (`customer`) shows only what is
  published today (nodes in `review`/`approved`, confirmed ACs). Questions in the export: only
  when the export already includes a Q&A section; otherwise leave them out of `customer` bundles
  (decided in part 3).
- The bundle is rendered in one language (`lang`); the Japanese switch needs the item's other
  language name carried alongside (names only, not logic).
- Theming, i18n (vi/en/ja UI strings) and keyboard access follow the existing viewer.

## Approaches

1. **A new mode inside the existing viewer** (chosen). Reuses the design stage, zoom, hotspots,
   spot focus and the export pipeline; the export gets the reading mode for free.
2. A separate reading page in the web app. Faster to style freely, but duplicates the stage and
   would need its own export path; the export would not get it.
3. Generate a static reading HTML per screen from the CLI (like the hand-made artifact). Works
   offline without the app, but it is a second renderer that drifts from the app and cannot show
   later edits or comments.

## Left to the builder

- Exact layout breakpoints (stacked on narrow screens: design on top, list below), card styling
  within the viewer's existing look.
- How the focus follows the scroll (intersection observer or scroll position).
- The bundle field names for ACs, questions and alternate names, as long as they are optional.
- Whether the export's existing separate AC section stays (it may become redundant once the
  reading mode is the export's default; decide in part 3).
