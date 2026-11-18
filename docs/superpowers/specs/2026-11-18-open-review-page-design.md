# Open the right Canonspec page for review

Date: 2026-11-18. Size: small change (server + CLI + kit, a few files each).

## Intent

The first time the agent draws a screen's design, it opens the HTML file in the browser for the developer to approve. That works. After a later change (a design replaced, spec items reworded, anchors left `suggested`), the agent only says "check it on Canonspec", and the developer has to find the screen themselves. The agent should open Canonspec on the page that is relevant to that change.

Target user first: the solo owner on local mode (see the project's target users). They should not lose the thread between the chat and the app.

## Goals

- After a push or a spec change that needs a person's eyes, the agent opens the related page in the browser itself, then says in the chat what to look at there.
- Works in local mode (signed in, no login page) and in team mode.

## Non-goals

- The pre-push preview stays as it is: the repository HTML file (or the visual companion). Approval before a push is still on that file.
- No new web pages. Only existing pages are linked.

## Anti-goals

- Opening a browser tab when nothing needs a person's review (backend-only work, read-only questions, every intermediate step).
- A link that lands on the wrong screen, or on a sign-in page in local mode.
- Printing the local UI token into the chat or the transcript.

## Today

- The server already builds app links: `buildItemUrl` / `parseAppUrlBase` (`packages/shared/item-url.ts`, origin from `NEXTAUTH_URL` + `NEXT_PUBLIC_BASE_PATH`). `get_screen_spec` returns a `url` per item.
- `create_design_from_html` and `replace_design_html` return no link (`apps/web/src/lib/mcp/design-tools.ts`).
- Pages that take deep links: `screens/<id>/curate?design=&item=`, `screens/<id>/view?item=`, `screens/<id>/designs/<designId>/compare` (with no params it compares the approved version, else the previous one, against the newest).
- Local mode: `canonspec ui --open` opens the app signed in, at `/` only. `/api/local-session` already accepts and validates `callbackUrl`; the CLI does not pass one.
- `spec-design` step 8 says "a pointer to the screen"; step 7 says a person confirms anchors "on the Canonspec web app". `spec-authoring` step 5.4 reports the screen in text only.

## Approaches

1. **Server returns links, CLI can open a page signed in, kit opens them** (chosen). The server owns origin, base path and locale, so links are right in every deployment. Local mode keeps its sign-in through the existing token redirect.
2. **Kit builds URLs itself** from `.canonspec.json`. Rejected: local mode has no server URL in that file, and the skill would have to guess the locale prefix and base path.
3. **Kit change only, using item `url`s from `get_screen_spec`.** Rejected: covers spec items but not design pushes, and local mode may land on the sign-in page.

## Design

### Server (MCP)

- `create_design_from_html` and `replace_design_html` results gain `url` per design:
  - created design → `curate?design=<id>`
  - replaced design (action replaced) → `designs/<id>/compare`
  - a new section added by a replace → `curate?design=<id>`
- `get_screen_spec` gains a screen-level `screenUrl` (`curate`), next to the existing item `url`s.
- Built with the same `appUrlBase()` + `pickUrlLocale()` as item links, outside the content fingerprint (same reason as item `url`).

### CLI (local mode)

- `canonspec ui --open --to <url-or-path>`: same as `--open`, plus the page goes into `callbackUrl`. A full URL is reduced to its path and query; `/api/local-session` keeps validating it. Without `--open`, `--to` puts the `callbackUrl` in the printed link.
- Prints only the plain address, as `--open` does now.

### Kit

- `spec-driver`: one short section, "Opening a Canonspec page for the developer": local mode → `canonspec ui --open --to <url>` (full path `~/.canonspec/runtime/node_modules/.bin/canonspec` if not on PATH); team mode → `open` / `xdg-open` / `start "" <url>`. Open failed or no URL in the result (older server) → give the link in the chat instead.
- `spec-design` step 8: after a push, open the design's `url` (compare after a replace, board after a create), then hand off as today. Step 7 outcome "a person confirms on the web app" → open the board for that design.
- `spec-authoring` step 5.4: when items were written or AC added for the screen, open `screenUrl`.
- At most one tab per hand-off: several designs pushed on one screen → open the screen's board, list the other links in the chat.

## Verification

- Server: unit tests for the new `url` / `screenUrl` fields (base path, locale fallback); MCP test for create and replace.
- CLI: test `--to` with a path, a full URL, and a foreign origin (reduced to the path; the server still validates).
- Kit, a light trial run: the new skill only, on Opus and Haiku, 2–3 runs each, on a project in `~/php/kit-trials` with a screen that already has a design. A scripted user asks to change the design (approve), then to reword one item. The browser opener is replaced by a stub that logs the URL. Check: the right page, opened after the push and not before approval, nothing opened on a backend-only turn, the existing hand-off report still complete. Runs use the developer's subscription quota: ask before starting.

## Left to the builder

- Exact field names (`url` vs `appUrl`) as long as they match the item `url` style.
- Whether `--to` without `--open` is worth having; drop it if it complicates the token handling.
