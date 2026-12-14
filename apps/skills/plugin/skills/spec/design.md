# Designs: a screen drawn as HTML

Part of the spec skill; `reference.md` applies. The design is one HTML document per screen, kept in the repository, previewed, pushed to Canonspec only after the person approves that exact version, then anchored (each spec item boxed on the design) and reviewed. Later changes edit the same file and replace the design in place. Attributes and limits: `references/html-design-rules.md`.

## 1. Before drawing

- `canonspec tools` lists `create_design_from_html` → designs can be pushed; missing → say "this Canonspec server cannot create designs from HTML" and stop. No `replace_design_html` → an existing design cannot be changed in place: offer a new design beside it. No `preview_design_html` → preview in the browser only.
- The screen exists and is `draft` (`get_screen_spec`). `review` or `approved` → push nothing; say it is locked.
- The CDN hosts allowed: read them from `canonspec tools create_design_from_html` ("External resources … only over https from: …"). Never use another host; none listed → inline everything.

## 2. The file and where to start

`design/screens/<screen code>.html`, or `<designDir>/<screen code>.html` when `.canonspec.json` sets `designDir`. Never in a temp folder: the next change starts from it. Suggest committing it; that is the person's call.

The screen already has a design → `get_design_html` on it first (a design not made from HTML is refused: nothing to edit). Repository file present → compare its sha256 (`shasum -a 256 <file>`) with `sourceHash`: equal → edit the file; different → tell the person and let them choose which to start from, never pick yourself. No file → write `html` to the path byte for byte. `expectedSourceHash` is always the `sourceHash` you just read. Never redraw an existing design from scratch: it loses its anchors and approved decisions.

**Starting from an HTML file the person brings** (a designer's mockup, a client's prototype, a mockup approved earlier in the session): it is what was agreed. Keep it; never redraw or restyle it.
- Copy it to the screen's path above; never edit their original. A file that holds several screens → one file per screen, and say how you split it.
- Change only what a push needs: a `data-design` section per state it shows; `data-spec-id` / `data-spec-name` / `data-spec-type` on the elements that are spec items (§3); stylesheets, images and fonts that are local files or on hosts not allowed (§1) → inlined (`data:` URIs); scripts removed (static HTML only), naming the behaviour that goes with them.
- Compare it with the spec: an item the file does not draw, or UI the file draws that the spec lacks → list both; add or remove nothing yourself (an item missing from the spec may be a question for the client).
- Then §4 as for a drawn design, and show what you changed in their file (sections, attributes, inlined files, removed scripts).

**Rebuilding a screen that is already built** (adopt): the HTML copies what the code renders: layout, labels, order, and only the states the code has. A flaw is copied, not fixed; a missing control is not drawn. Use the app's own tokens and styles. Data the code does not show → plausible sample data, listed as unsure. A screenshot helps: ask for a file path, a subagent describes it.

## 3. Write the HTML

- One full document (`<!DOCTYPE html>`). One `[data-design="<label>"]` section per state the spec or the person calls for (main, empty, error, a dialog); never rename an existing label. A phone screen sets `data-width="390"`.
- Every element that is a spec item: `data-spec-id` = the item's `id`, `data-spec-name` = its `name` exactly, `data-spec-type` = its `itemType`. Decoration gets `data-spec-ignore`. Business rules (`specScope: "screen"`) are not drawn.
- Something the design needs that has no item yet → create the item first (spec skill, read-back), then draw it with its id.
- One visual system for the whole project (colors, type, spacing, components as CSS custom properties in one `<style>` block), taken from the design doc (a file the person brought keeps its own styles); none yet → propose it with the first screen and write it there once approved. Realistic content in the project's primary language, every state the spec implies, visible labels on inputs, readable contrast, focus styles. A real design, not a wireframe: the code is built to it.
- Limits: 5MB, 20 sections, 8,000 CSS px per section, static HTML only.

## 4. Preview, then ask

`preview_design_html` (`mode: "replace"` and `expectedSourceHash` when replacing) writes nothing but counts against the server's render limit (10 per user per 10 minutes, `maxImages: 0` included). In the main conversation always pass `maxImages: 0`: you need the errors, `anchoring.skipped` and, when replacing, `reconcile`. Fix them and preview again. On the last round before asking, a subagent runs the preview with images and reports in words what it saw (each state rendered, nothing broken or clipped).

Show the person the file (open it in the browser) with what the image check found; when replacing, which items drop to `suggested` (old → new text) and which go `stale`. Ask them to check every state. Their yes covers exactly the version shown: note the file's sha256 then.

## 5. Push

Only after the yes to this exact version, on a screen still `draft`, with the file's content unchanged.

- No HTML design yet → `create_design_from_html` (`screenId`, `html`). It has the design you started from → `replace_design_html` with `expectedSourceHash` and a one-line `note`. Never delete and re-create a design.
- Refused with problems in the HTML → fix exactly those and call again, at most twice; a fix that changes what the person saw → show them again. Refused because the design changed meanwhile → read it again, tell the person, back to §2. Any other refusal → tell the person and stop.
- Transport failure → the design may exist already: read before calling again.

## 6. Anchor what is left

Items in `anchoring.anchored` and kept by `reconcile` need nothing. For items in `anchoring.skipped` or drawn without a `data-spec-id`: `list_design_candidates` (`limit: 500`, keep `poolVersion`); anchor an item only to the one candidate whose `figmaName` equals its name **and** whose `itemType` equals its type (`anchor_spec_item`, the candidate's `bbox` and `figmaNodeId` verbatim). None, several, or a name match with another type → leave it unanchored and list it. Never draw a bbox yourself.

## 7. Review before any confirmation

New anchors land `suggested`. Only a reviewer with fresh context may clear them for `confirm_anchors`; never review your own anchors.

- Skip the review and leave them `suggested` when: `get_project_overview` does not show `allowAgentAnchorConfirm: true`; there is no `confirm_anchors`; you cannot start a fresh subagent (not a fork); or the screen is not `draft`.
- The reviewer's brief holds only: the screen and the designs, how to read them (`get_screen_spec`, `get_design_image_annotated`), its role (a developer or QA seeing the screen for the first time), and the question: for each boxed item, "ok" or the problem that would make someone build or test it wrong (wrong box, contradiction, two readings, a missing value), with other remarks under "Non-blocking notes". None of your conclusions.
- Wrong box → re-anchor (or unanchor and list it). Unclear wording whose meaning is not in doubt → reword it, every language. A meaning problem → change nothing; a question for the person. Disagree with the reviewer → leave it `suggested` and say why. After fixes, a new reviewer; at most two rounds of fixes.
- `confirm_anchors` once, only for items the last review answered "ok", with `reviewNote` = the rounds, issues and fixes.

## 8. Hand off

Open one page (`reference.md`): the push result's `screenUrl` when anchors are left for a person or several designs were pushed, else the design's `url`. Report: designs created or replaced, items anchored and unanchored (with the reason), after a replace the kept, demoted (old → new text), upgraded and stale items by name, anchors confirmed and those left `suggested` (and why), the reviewer's questions, and the file path.

## Several screens

1. The first screen alone, §2–§5; its yes also approves the visual system (write it to the design doc).
2. Each remaining screen: a drafting subagent, one after another (the render limit). Brief: the screen, the file path, the design doc, a `designDbId` when replacing; "Load the spec skill (`canonspec:spec` when installed as a plugin) and read its `reference.md` and `design.md`; do §2–§4 for this screen, at most 3 renders; look at the last preview's images yourself; do not push, write spec items or ask the person; a question that blocks you → return it." Return: status (`ok`, `question`, `blocked`, `rate_limited`), the file, its sha256, sections drawn, preview findings, what it was unsure of, any item it needed.
3. One approval for all the remaining screens: show each file with its summary, ask once; changed screens are drafted again and shown again.
4. Push each approved screen in its own subagent (the HTML is large): it checks the file's sha256 equals the approved one (different → push nothing, return `changed`), runs §5–§6 only, and returns the push result. §7 and §8 stay with you.
