# HTML Design Rules

What `create_design_from_html` and `replace_design_html` accept and how they turn the HTML into designs, anchor candidates and anchors. Sources: `docs/superpowers/specs/2026-11-13-html-design-import-design.md` §1 (input format) and §3 (render and extraction); `docs/superpowers/specs/2026-11-14-html-design-iteration-design.md` §1–§5 (`data-spec-id`, replace, reconcile). Every number below was checked against the server code, cited next to it.

The CDN allowlist is **not** in this file on purpose: it is server configuration. Read it from the tool description at runtime (the sentence "External resources ... only over https from: ...").

## The file

- One complete HTML document, UTF-8, starting with `<!DOCTYPE html>`.
- At most **5MB** (`HTML_MAX_BYTES`, `apps/web/src/lib/design-ingest/html/limits.ts`). Big inline `data:` images are the usual cause of going over.
- Static only: no fetch/XHR/WebSocket, no iframe, no form `action`, no eval or other script APIs. Inline scripts that only shape the page are fine. Never call history.pushState or change location.hash: any navigation aborts the render. (Tool description, `apps/web/src/lib/mcp/design-tools.ts`.)
- External scripts, styles, fonts and images only over https from the allowlisted hosts. Inline `data:` images are fine.
- At most 20,000 elements and nesting depth 256 (`HTML_MAX_ELEMENTS`, `HTML_MAX_DEPTH`, `limits.ts`). A screen design never gets near this; if it does, split it.

## Attributes

| Attribute | On | Meaning |
|---|---|---|
| `data-design="Label"` | A top-level block | That element is one design. Label is trimmed; empty → "Design n". Labels at most 200 characters (`HTML_LABEL_MAX`, `limits.ts`). Duplicate labels are allowed but warned about; avoid them. |
| `data-width="390"` | A `data-design` element | That design's viewport width in CSS px, overriding the call's `width`. |
| `data-spec-id="<item id>"` | Any element | The spec item's `id`. The element always becomes a candidate (even a `<div>` with no text of its own), with the stable `figmaNodeId` `html:node:<item id>`, and the server anchors that item to it (step below). 1 to 64 letters, digits, `_` or `-` (`HTML_SPEC_ID_RE`, `packages/shared/html-extract.ts`); anything else refuses the file. The same id twice in one section refuses the file; the same id in several sections is fine. |
| `data-spec-name="Name"` | Any element | The candidate's name (`figmaName`). Use the spec item's name exactly. |
| `data-spec-type="Button"` | Any element | The candidate's type. Must be one of the item types below; any other value is ignored with a warning. |
| `data-spec-ignore` | Any element | Leaves the element and all its children out of the candidates. Use on decoration. |

- At most **20** `data-design` sections per file (`HTML_MAX_SECTIONS`, `limits.ts`).
- A `data-design` inside another `data-design` is an error; the whole file is refused.
- No `data-design` at all → the whole `<body>` is one design labelled with `<title>` (or "HTML design").

### Item types

From `ITEM_TYPES` in `packages/shared/specbundle.schema.ts`:

`Icon`, `Text`, `Dropdown`, `Textbox`, `Button`, `Checkbox`, `Radio`, `Link`, `Image`, `Tab`, `Tag`, `Datepicker`, `Switch`, `Other`

## Width and height

- Width: whole CSS px from **320** to **2560**, default **1440** (`HTML_WIDTH_MIN`, `HTML_WIDTH_MAX`, `HTML_WIDTH_DEFAULT`, `limits.ts`). 390 is the usual phone width.
- Each section at most **8,000** CSS px tall (`HTML_MAX_SECTION_CSS_HEIGHT`, `limits.ts`). Taller, or zero size, fails the whole render; split a long page into several sections.
- Rendered at device scale 2 (`HTML_DEVICE_SCALE`).

## How candidates are extracted (per section)

- Taken: `button`, `[role=button]` → Button; `a[href]` → Link; `input` by type (checkbox → Checkbox, radio → Radio, date/datetime-local → Datepicker, others → Textbox); `textarea` → Textbox; `select` → Dropdown; `img` → Image; `svg` → Icon; `[role=tab]` → Tab; `[role=switch]` → Switch; any element with its own non-empty text → Text. `data-spec-type` overrides the type.
- Dropped: hidden (`display:none`, `visibility:hidden`, `opacity:0`, zero size), outside the section's box, or inside `data-spec-ignore`.
- `figmaName` = `data-spec-name`, else `aria-label`, else the text (cut to 200 characters), else the tag name. Keep `data-spec-name` values at most 200 characters.
- `figmaNodeId` = `html:node:<item id>` for an element with `data-spec-id`, the same in every upload. Otherwise `html:` + the DOM index path from the section, e.g. `html:0.3.1`: unique only within one upload, and never matched across uploads.
- An element with `data-spec-id` that is dropped (hidden, outside the box, ignored, past 500) gives a warning naming the id.
- `bbox` is in fractions of the section's box, the unit `anchor_spec_item` takes.
- At most **500** candidates per design (`HTML_MAX_CANDIDATES`, `packages/shared/html-extract.ts`); past that the first 500 in reading order are kept, with a warning. `list_design_candidates` returns 200 by default, so pass `limit: 500`.

## Anchors from `data-spec-id`

On create and on replace, each `data-spec-id` item is anchored (`suggested`) to its candidate when it is on this screen, is not `specScope: "screen"`, and has no anchor yet. In several sections → the first design in section order. Otherwise it is listed in `anchoring.skipped` with a reason: not on this screen (or no such id), a screen-scope item, already anchored elsewhere (including anchors drawn by hand), or not extracted (dropped, see above). Anchoring changes the screen's fingerprint, so results carry `newFingerprint`.

## Replace and reconcile

`replace_design_html` takes the same input plus `expectedSourceHash` (the `sourceHash` from `get_design_html`, the sha256 of the file's bytes) and `map` (`{ "<section label>": "<design id>" }`).

- Matching, in order: `map`; the HTML design with the section's label; one section and exactly one HTML design on the screen. A matched design is replaced in place (same id, label, order); an unmatched section becomes a new design; HTML designs the file does not mention stay as they are and are listed in `untouched`. Figma and image designs are never replaced.
- Refused when no section matches (the error lists the screen's HTML designs), when two designs or two sections share a label, or when a matched design's `sourceHash` is no longer `expectedSourceHash` (someone replaced it meanwhile).
- `reconcile`, per replaced design, by node id. Anchors on `html:node:` ids carry over by this table; anchors drawn by hand go `stale` only if the design's size changed, as on a Figma resync:

| Before | Element in the new file | Result |
|---|---|---|
| `confirmed` | same text and type | kept, still `confirmed` |
| `confirmed` | text or type changed | demoted to `suggested`, with old → new text and type |
| `suggested` | still there | kept, `suggested` |
| any | gone | `stale` |
| `stale` | back | rematched, `suggested` |
| on a positional `html:` id, or `stale` | the item's `data-spec-id` is now in the file | upgraded to `html:node:`, `confirmed` only if it was confirmed and the old element's text and type match (an old element with no text cannot be compared: `suggested`) |

  "Text" is the element's whole inner text plus placeholder, value and `aria-label`. A moved element is not demoted. A positional anchor with no `data-spec-id` match goes `stale` and loses its positional id (the new file reuses paths for other elements); it keeps its design and box.

  Shapes: `kept`, `stale`, `rematched` are node ids; `demoted`: `{ nodeId, before, after }`, each side `{ text, itemType }`; `upgraded`: `{ nodeId, anchorStatus, before?, after? }`, with `before`/`after` when a confirmed anchor became `suggested`.
- `preview_design_html` renders as create (`mode: "create"`, default) or replace (`mode: "replace"`) would and writes nothing. It returns the same summary (a section that would become a new design has no id, only its label), then one image per section, downscaled to at most 1568px on the long edge; images past 4MB in total are listed in `imagesOmitted`. `maxImages: 0` returns only the JSON part (errors, anchoring) and still counts as one render against the render limit. Use it for every round you preview in the main conversation; look at images once, on the last round before asking the developer: a subagent previews with images and reports what it saw (each state rendered, nothing broken or clipped) plus the JSON findings, in place of your own preview that round; no subagent available → omit `maxImages` on that round and look yourself.
- `get_design_html` returns `html` (the stored file, byte for byte), `sourceHash`, and `designs` (every design on the screen made from that file). Only for HTML designs.

## Results and errors

- All or nothing: a refused file creates or changes nothing. The refusal lists each problem, with its line where known.
- Create returns the new designs (`id`, `label`, `width`, `height`, `candidateCount`), `anchoring`, `newFingerprint` and `warnings`. Replace adds `action` (`replaced` | `created`) to each design, plus `untouched` and `reconcile`.
- Refused on an approved screen; needs the editor role (preview too, since it renders); renders are rate limited.
- If create or replace fails in transport, the designs may already exist or be replaced: re-read the screen (and `get_design_html`) before retrying.
