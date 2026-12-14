---
name: test-run
description: Only in a repository whose root has a .canonspec.json file; otherwise do not load it or bring up Canonspec. Use when the person wants screens tested in a real browser - running or re-running the rows of a test checklist on an environment (local, dev, staging) and writing each result into the checklist file. Examples - "test giúp màn đăng nhập trên trình duyệt", "chạy checklist màn giỏ hàng trên staging", "ブラウザでこの画面をテストして", "チェックリストを実行して", "test the login screen in the browser", "re-run the failed rows on dev"
---

# Test run

Run checklist rows in a real browser and write each result into the team's checklist file. **A result is only what the browser showed you.** Reading the code, guessing or "this should work" is never a result; a row you could not run is pending (blocked), with the reason. Shared rules (the `canonspec` CLI, resolving a screen, failures, images, secrets): `../spec/reference.md`; read it first.

Results are written with `canonspec checklist update <file> --profile <name> --results <updates.json>` (it saves `<file>.bak` first); `.canonspec.json` changes only through `node <this skill's directory>/../setup/scripts/config.mjs` (`set-qa-env`, `set-qa-account`). Never edit either by hand. On a team server `.canonspec.json` is committed: saving an environment or account changes it for the whole team; say so when you offer.

## Before the first row

In this order; each step that asks waits for the answer.

1. **Browser tool**, before any other question. You need one that opens pages, clicks, types and saves screenshots (Playwright MCP, Chrome DevTools MCP, Claude in Chrome, computer use, a harness browser). UI rows also need it to set the viewport width and hover. None → say plainly that testing in a browser needs one tool, set up once, and recommend Playwright MCP; offer to add it with the command for this harness in `browser-setup.md` (this skill's directory), run it only after a yes, then ask the person to restart and say "continue the test run". Without a browser tool, stop: never review the code instead, never write a result.
2. **The checklist.** The team's file and its profile (`.canonspec/qa/`; the test-cases skill, step 1, when there is none). No checklist for the screen → the test-cases skill first. Read the rows: xlsx → `node <this skill's directory>/../spec/scripts/xlsx-to-json.mjs <file> --sheet <name>` (one sheet at a time), csv → read it; take the columns the profile maps. Ask the person to close the file in Excel until the report: a later save there would overwrite the results. Several run columns (a main and a sub device) → ask which one this run fills.
3. **The spec.** Resolve the screen, `get_screen_spec` and `list_acceptance_criteria` (the AC, the fixture, the designs). Rows the stamp marks as written for an older spec version → say so; the person decides whether to update them first (test-cases).
4. **Environment.** Saved in `.canonspec.json` as `qa.environments` (name → base URL).
   - None saved → ask which environment and its URL. Local mode, or the person builds the app → propose `local` with the URL from the repository's dev script (`dev` or `start` in `package.json`, its `--port` / `-p`), else the framework's default port (Next.js, Remix, Rails 3000; Vite 5173; Angular 4200; Django, Laravel 8000). A team server → ask for the dev or staging URL; never assume localhost. After the answer, offer to save it (`config.mjs set-qa-env --name <name> --url <url>`).
   - One saved → use it. Several and none named → ask, recommending the last one used.
   - **Production check.** Not production only when the host is `localhost`, `127.0.0.1` or `[::1]`, or one of its hostname labels (split on `.` and `-`, the last label dropped) is exactly `dev`, `stg`, `staging`, `test`, `preview` or `qa`; and the saved name is not `prod`, `production` or `live`. Anything else → say it may be production and ask; no yes → stop.
   - **Answering?** `curl -s -o /dev/null -w "%{http_code}" --max-time 10 <url>`: a status from 100 up answers. `local` not answering → offer to start the dev server in the background, after a yes. Any other environment → say so and stop.
   - Name it in the chat ("Testing on `staging`, https://stg.example.com").
5. **Accounts.** Personas come from the fixture, keyed by role. `qa.accounts` may hold `{ "user": "<login>" }` and sometimes `passwordEnv` (the name of an environment variable). Not saved → ask for the login and offer to save it (`config.mjs set-qa-account --persona <role> --user <login>`). The password never passes through you: fill the login, then ask the person to type the password in the browser window and press Sign in themselves. Only a browser tool that types an environment variable by name without showing it to you may use `passwordEnv`.
6. **Scope.** Rows whose result is not a pass, or that passed on another environment. The person can name rows, a group or "all". Show how many and which ids, then start.
7. **Destructive rows.** A row that deletes, pays, orders, sends a message or changes account or another user's data (an active or disabled check on such a control counts) → ask once whether this environment is safe for that, naming the rows. No → those rows are pending, note "environment not safe for destructive steps".

## Per row

1. **Precondition.** Set it up through the UI. Something the UI cannot do (a fixed "today", seeded data, another system) → ask once for the whole run, listing every row that needs it, for a way (a seed command, a test-only route). No way → pending, the note says what was missing. Never run it under other conditions.
2. **Steps.** Exactly as written.
3. **Expected.** Check the page as it is now, not the code. Save a screenshot as `<qaDir>/evidence/<screen code>/<YYYY-MM-DD>/<row id>.png` (`qaDir` from `.canonspec.json`, default `qa`), with the tool's option that writes the file without returning the image to you. A check about the look is judged by a subagent from the saved file (UI rows, below); text and the DOM you check yourself.
4. **Decide.** Pass: the page shows what Expected says. Fail: you followed the steps and the page shows something else (a missing or disabled control the steps need, an error); note expected vs seen in one or two lines. Pending: you could not set up or perform it for a reason outside the screen; note why and what would unblock it. The app stops answering → stop and say so.
5. **Write the row now**, before the next one, so a stopped run keeps its results: an updates file `[{ "id": "<row id>", "sheet": "<sheet>", "run": <n>, "result": "<the profile's word>", "tester": "agent (<model>)", "date": "<YYYY-MM-DD>", "note": "<note; evidence: <path>>" }]`, then `canonspec checklist update`. The result word is the profile's first word of that kind (`results.pass`, `results.fail`, `results.pending`).

**UI rows** (viewpoint `ui`, or about the look):

- **Design match** ("at width W px, matches design <label>"): set the viewport to W, open the screen in the precondition's state, take a full-page screenshot. A subagent compares it: its brief gives the screenshot paths, the design label and the screen; it loads the spec skill (`canonspec:spec` when installed as a plugin) and reads `reference.md`, gets the design with `get_design_image` (and exact values with `get_design_html` for an HTML design), writes nothing and does not ask the person. It lists every visible difference (a field, label, order, alignment, colour, size, spacing, icon); data values from the precondition are not differences; a part it cannot make out is named. You decide: differences → Fail with the list; a part not compared and no difference elsewhere → pending, never Pass. The tool cannot resize → pending, never another width.
- **A state:** screenshot at rest (`<row id>-before.png`), then hover, Tab until it has focus (never focus it with a script; never reached → Fail "not reachable with the keyboard"), or hold the mouse down and move off before release (active); screenshot again (`-after.png`). A subagent judges with the row's Expected word for word and the design's CSS for that state; "(baseline: design does not define this state)" means a visible change from the before shot is enough. Disabled: it must look different from enabled, and clicking or typing changes nothing.
- **Cursor:** read the computed `cursor` while hovering with the tool's script run (`pointer` expected); the note records the value. A tool that cannot → pending.
- No subagent → look at the screenshots yourself, once, the smallest set that decides the row.

**Checks a browser cannot see** (an email arrived, a file's contents, a database value) → pending, the note says what to check by hand, unless a tool here can (a mail catcher page, a command the person gave).

## After the run

1. Report: the environment; the count per result; rows not run this time keep their earlier result (say which). **Bugs**, one per Fail, ready to paste:
   ```
   Title: <screen code> <row id>: <what went wrong>   (a UI row: "UI: " before it)
   Screen: <name> (<code>) · AC: <AC codes, or none>
   Steps: <precondition, then steps>
   Expected: <expected> · Actual: <what the page showed>
   Evidence: <screenshot paths> · Environment: <name> (<URL>)
   ```
   A Fail on a suggested (unconfirmed) AC goes under "confirm the AC first", not in the bug list: the AC may be what is wrong. Then the pending rows with what would unblock them.
2. Record the results in Canonspec, as the test-results skill does from its step 2 (dry run, report, import after the yes), so the spec shows the NG criteria.
3. The Fails: the person builds the app and its code is in this repository → recommend fixing them and wait for a yes; after the fix, run only those rows again. Team QA (tests, does not build) → the bug list is the hand-off; no code changes unless asked. Unknown → the bug list plus one line offering a fix if they are the developer.

The app looks right and the row or AC looks wrong → say so; the row stays Fail. An AC changes only through the spec skill (change-request when approved) after the person's yes, never to make a run pass.

## Red flags

| Thought | Reality |
|---|---|
| "The code clearly handles it, mark Pass" | A result is only what the browser showed. |
| "No browser tool, I'll review the code instead" | Stop and offer the setup. No result without a browser. |
| "I can't set today's date, I'll use the real one" | Pending, with what was missing. |
| "Staging looks fine, no need to ask about destructive rows" | Ask before any row that deletes, pays, sends or changes real data. |
| "It's a team server, I'll try localhost" | Ask for the dev or staging URL. |
| "I'll put the password in the config to save time" | Never. The person types it in the browser. |
| "The design has no hover, so Pass" | The baseline: hover must change something visible. |
| "I'll write all results at the end" | One update per row, as you go. |
| "The AC is wrong, I'll change it so the run passes" | Never. The row stays Fail; the AC changes only through a read-back. |
