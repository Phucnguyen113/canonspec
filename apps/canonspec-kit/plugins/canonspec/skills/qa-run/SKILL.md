---
name: qa-run
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when testing screens in a browser, running or re-running a test checklist (CL), or recording test results someone reports
---

# QA Run

## Overview

Acceptance criteria (AC) are the test cases Canonspec keeps for a screen: Given / When / Then, coded `AC-1`, `AC-2`…, plus one shared test fixture (the test data they refer to). A QA checklist (CL) is the CSV file **canonspec:qa-checklist** exports from them, one row per AC, with columns for the result. This skill runs CL rows in a real browser and records each result in the file.

**A result is only what the browser showed you.** Reading the code, guessing, or "this should work" is never a result. A row you could not run is `Blocked`, with the reason. Operation names come from **canonspec:spec-driver**; screen resolution from its "Resolve the screens" section.

All file changes go through two scripts, run from the repository root:

- the CL: `node <this skill's directory>/../qa-checklist/scripts/checklist.mjs` (`export`, `set-result`, `summary`);
- `.canonspec.json`: `node <this skill's directory>/../canonspec-setup/scripts/config.mjs` (`set-qa-env`, `set-qa-account`).

Never edit the CL or `.canonspec.json` by hand. On an error a script prints a message and exits with 1: show it and fix the input; a "locked" CL → ask the person to close it (Excel), then run again. On a team server `.canonspec.json` is committed, so `set-qa-env` and `set-qa-account` change it for the whole team; say so when you offer to save.

Result values are matched trimmed and in any case (`pass` is `Pass`).

The person only tells you results ("AC-3 fail, the button is greyed out") → skip to "Results the person reports".

## Before the first row

In this order. Each step that asks something waits for the answer.

### 1. Browser tool

Check this first, before any other question. You need a tool that opens pages, clicks, types and takes screenshots: Playwright MCP, Chrome DevTools MCP, Claude in Chrome, computer use, or a browser built into the harness. Look at your tool list and use whichever is there. For rows whose Viewpoint is `ui` it must also set the viewport size and hover over an element. A tool that cannot → the `ui` rows that need it are `Blocked` with the reason (cannot resize: the design-match rows; cannot hover or hold the mouse down: the hover or active rows); the other rows still run.

None → say so plainly, before you ask anything else: testing in the browser needs one browser tool, set up once. Recommend Playwright MCP: it runs with Node, which Canonspec already needs, and opens its own browser with its own profile, so it does not touch the person's Chrome. Offer to add it to this harness with the command in `browser-setup.md` (in this skill's directory); run it only after a yes, then tell them to restart the harness and ask again ("continue the test run") in the new session. They prefer another tool → give its line from `browser-setup.md` and let them set it up.

Without a browser tool, stop. Never review the code instead, and never write a result.

### 2. The CL

Resolve the screen (spec-driver's "Resolve the screens") and `readScreenSpec`. Keep its code, `list_acceptance_criteria`'s AC list and fixture, and the project's `primaryLanguage`. No CL at `<qaDir>/<screen code>/checklist.csv` (`qaDir` from `.canonspec.json`, default `qa`) → run **canonspec:qa-checklist** first. The person does not want new AC written now → its step 7 only (export what exists).

Ask the person to close the CL in Excel or any other spreadsheet app before the run, and to keep it closed until the report. On macOS the script can replace the file while Excel has it open, and a later save in Excel then overwrites the results.

### 3. Re-export

Export the CL again so it matches the current AC, exactly as qa-checklist step 7 does (the `list_acceptance_criteria` result saved to a temporary file outside the repository, deleted after):

```
node <this skill's directory>/../qa-checklist/scripts/checklist.mjs export --screen <screen code> --ac <file> --lang <en|vi|ja>
```

Skip this when qa-checklist exported it just now. Results whose AC did not change are kept; changed AC come back as `Retest`. Canonspec not reachable (spec-driver's connection check) → run on the CL as it is, and say it was not refreshed against the spec.

### 4. Test environment

Always settled before any browser step. Environments live in `.canonspec.json` as `qa.environments`, a name → base URL map (`local`, `dev`, `staging`…).

- **None saved** → ask which environment to test and its URL:
  - local mode (`"mode": "local"`) or the person says they build the app themselves → propose `local`, with the URL from the repository's dev script: the `dev` or `start` script in `package.json` (a `--port` / `-p` in it wins), else the framework's default port (Next.js, Remix, Rails: 3000; Vite: 5173; Angular: 4200; Django, Laravel: 8000);
  - a team server → ask for the dev or staging URL; QA usually tests there. Never assume `localhost`: offer `local` only if the person says they test a copy running on this machine.
  After the answer, offer to save it; after a yes, run `config.mjs set-qa-env --name <name> --url <url>`.
- **One saved** → use it.
- **Several saved** and the person named none → ask which one, recommending the last one used: the `Environment` of the CL row with the latest `Date`; none yet → the first saved.

Name the environment and its URL in the chat ("Testing on `staging`, https://stg.example.com"). Every row you write gets it in `--env`.

**Production check**, before any browser step. A URL counts as not production only when its host is `localhost`, `127.0.0.1` or `[::1]`, or when one of its hostname labels is exactly `dev`, `stg`, `staging`, `test`, `preview` or `qa`. To get the labels, split the host on `.` and `-` and drop the last label (the TLD): `shop-stg.example.com` gives `shop`, `stg`, `example`, so it is not production; `latest.shop.com`, `contest.io`, `devices.example.com` and `myapp.dev` have no such label. Anything else may be production → say so and ask whether to test there. Ask too when the environment's saved name is `prod`, `production` or `live`, whatever the URL. No yes → stop.

**Not answering.** Check the URL once: `curl -s -o /dev/null -w "%{http_code}" --max-time 10 <url>`. Any status code from 100 up means it answers; `000`, a timeout or any other curl error means it does not. `local` not answering → say so and offer to start the dev server with the repository's script, in the background (your harness's background run, so it does not block you), only after a yes; then wait until the URL answers. Any other environment not answering → say so and stop: the person fixes it.

### 5. Accounts

The personas come from the fixture ("Mai, signed-in customer"); a persona is keyed by its role in lower case (`customer`). For each persona that signs in, in the rows in scope, `qa.accounts` in `.canonspec.json` may hold `{ "user": "<login>" }`, and sometimes `"passwordEnv": "<NAME>"`, the name of an environment variable that holds the password. Not saved → ask for the login, and offer to save it: after a yes, run `config.mjs set-qa-account --persona <role> --user <login>`.

A password never passes through you. You never read its value: never `echo`, `printenv`, `env`, `cat`, or any command whose output would show it; never in the chat, the CL, a Note, the bug list or any file. At the sign-in form, fill the login yourself; for the password:

- your browser tool can type an environment variable by its name without the value reaching you (none of the tools in `browser-setup.md` can today) → only then ask which variable holds it (offer `QA_<ROLE>_PASSWORD`), save it with `--password-env <NAME>` on `set-qa-account` after a yes, and give the tool `passwordEnv`. To check the variable is set, only `[ -n "${NAME:-}" ] && echo set || echo unset`. Setting it is up to the person, in the shell that starts the harness;
- otherwise → do not ask for a variable. Ask the person to type the password into the open browser window and press Sign in themselves, and to say when it is done. The browser's profile usually keeps them signed in for later runs.

### 6. Scope

The rows not yet run on this environment: those whose Result is not `Pass`, and those whose `Environment` differs from the one chosen in step 4 (a `Pass` on `staging` is not yet run on `dev`). The person can name rows, a section, or "all". Leave out rows with AC status `removed` (the AC no longer exists) and rows with no AC code (added by hand; tell the person to fill those in). Rows with AC status `suggested (unconfirmed)` are run like the others. Show the scope (how many rows, and their codes) and start; no extra confirmation unless step 4 or 7 asked one.

### 7. Destructive rows

Any row in the scope that deletes, pays, places an order, sends an email or message to someone, or changes account settings or another user's data → ask once whether this environment is safe for that, naming the rows. An active or disabled row on a control that deletes, pays, orders, sends or changes account data counts too: a press can turn into a click, and a control that should be disabled may not be. No → those rows are `Blocked` with Note "environment not safe for destructive steps"; run the others.

## Per row

1. **Given.** Set it up in the app: open the page, sign in as the persona, create the data through the UI. When a Given needs what the UI cannot do (a fixed "today", an order in a given state, seeded data, another system) → ask the person once, for the whole run and listing every row that needs it, for a way: a seed command, a test-only route, a date override. No way → that row is `Blocked`, Note says what was missing. Never run it under other conditions (the real date, other data).
2. **When.** Do exactly the steps it says.
3. **Then.** Check it against what the page shows now: read the page, not the code. Take a screenshot at that moment and save it as `<qaDir>/<screen code>/evidence/<YYYY-MM-DD>/AC-n.png` (today's date; a tool that saved it elsewhere → move it there). When the tool has an option that writes the file without returning the image to you (a path option, or the tool's script run such as `page.screenshot({ path })`), save it that way. A tool that cannot save a file → no evidence and no screenshot path to hand over: look at the page yourself, once, and say so and what you saw in the Note. A Then about how the page looks is judged by a subagent from the saved screenshot (see the `ui` rows below); a Then about text or the DOM you check yourself.
4. **Decide.**
   - `Pass`: the page shows what the Then says.
   - `Fail`: you did the Given and the When as written, and the page shows something else, including a control the When needs that is missing or disabled, or an error. Note: expected vs seen, in one or two lines.
   - `Blocked`: you could not set up the Given or do the When for a reason outside the screen under test (step 1 above, an unsafe environment, no way to sign in, a check the browser cannot see). Note: why, and what would unblock it.
   - The whole app stops answering mid-run → stop, say so; the rows not yet run keep their result.
5. **Write the row now**, before the next one, so a stopped run keeps its results:

   ```
   node <this skill's directory>/../qa-checklist/scripts/checklist.mjs set-result --screen <screen code> --ac-code AC-n --result <Pass|Fail|Blocked> --evidence evidence/<YYYY-MM-DD>/AC-n.png --env <environment name> --by "agent (<model>)" [--note "<note>"]
   ```

   `<model>` is your model's name. `--evidence` is relative to the CL's folder; leave it out when there is no screenshot. The script fills `Date` with today.

**`ui` rows** (Viewpoint `ui`, or Viewpoint empty or missing and the AC is about the look: a design match, or a hover, focus, active, disabled or cursor check). Given, When and writing the row are as above; the check and the evidence differ. The AC are in the project's language, so "matches design" and the baseline marker "(baseline: design does not define this state)" may be translated: recognise them in any language.

- **Design match** ("at width W px, the screen matches design <label>"): set the viewport to W px wide, open the screen in the Given's state, take a full-page screenshot (or scroll and capture each part), saved as step 3 says. The comparison is judged by a subagent (see spec-driver's "Subagents"). Its brief gives it the screenshot paths, the design label and the screen id, and says: load canonspec:spec-driver first; get the design with `get_design_image` (its id from `readScreenSpec`), and for an HTML design exact values from `get_design_html`; do not write or edit anything (no `checklist.mjs set-result`, no CL row, no spec or code), and do not ask the person. Its criteria: a design narrower than the viewport (a modal, a toast) → compare only the region it covers. List every visible difference: a missing or extra field, label text, order, alignment, colour, font size or weight, spacing, an icon. Designs show sample data: data values that come from the Given (names, numbers, dates, how many rows a list has) are not differences; labels, fields, order, layout and styling are. The image is scaled down to at most 1568 px on its long edge, so a tall design can be hard to read: a part it cannot make out is not a match, and it names what it could not compare. Return: none → `Pass`; any → `Fail`, with the reason: the list of differences. You decide the row: a part it could not compare, with no difference found in the rest, makes the row `Blocked` (Note: what could not be compared), never `Pass`; `Fail` → the list goes in the Note. You keep the Note and write the row. A tool that cannot resize → `Blocked`, Note "browser tool cannot set the viewport width"; never compare at another width.
- **A state:** screenshot the element at rest (`AC-n-before.png`), then hover over it, or press Tab until it has focus, or hold the mouse down on it (active), and screenshot again (`AC-n-after.png`), both saved as step 3 says. For active, move the pointer off the element before releasing, so the press is not a click. Tab never reaches it → `Fail`, Note "not reachable with the keyboard"; never focus it with a script. Disabled: the before shot shows it, then click it or type in it. The comparison is judged by a subagent. Its brief gives it both screenshot paths, the design label and screen id, and the row's Then word for word, and says: load canonspec:spec-driver first; do not write or edit anything (no `checklist.mjs set-result`, no CL row), and do not ask the person. To know the look the design gives that state, it reads the design's CSS hover, focus or active rule with `get_design_html`, or the design with `get_design_image` when there is no HTML. Its question: does the after shot show the look the Then expects for that state (what the design or its CSS gives it), compared with the before shot? Disabled: compared with the design's enabled look or the same control in its enabled state, it must look different, and nothing may change. A Then ending "(baseline: design does not define this state)" means the design does not define the state: the baseline is a visible change from the before shot. Return: `Pass` or `Fail`, with the reason, naming which was not met: "design hover: darker background expected, no change seen", or "design does not define hover; baseline not met: no visible change". You put that reason in the Note.
- **Cursor:** a screenshot does not show it, so no subagent: you do this one. Read the element's computed `cursor` style with the tool's script run, while hovering it; `pointer` expected. The Note records the computed value ("cursor: default"). A tool that cannot read it (no script run, such as computer use) → `Blocked`, like other checks the browser cannot see.
- **Evidence:** a `Pass` needs one screenshot (the after one for a state). Screenshots are always saved as evidence, whoever judges them. A `Fail` on a state carries both screenshots, `;`-joined; quote the value, since an unquoted `;` ends the shell command: `--evidence "evidence/<YYYY-MM-DD>/AC-n-before.png;evidence/<YYYY-MM-DD>/AC-n-after.png"`. A design-match Fail has the page screenshot; the Note names the design's label.
- **No subagent:** look at the screenshots yourself, once, at the smallest set that decides the row, and fetch the design (`get_design_image` / `get_design_html`) yourself too.
- **The limit:** whoever compares (the subagent, or you inline) does it by looking, not pixel by pixel. A 1–2 px difference can slip through; anything a person would notice (a colour, a size, a gap, a missing hover) must be reported.

**Checks the browser cannot see** (an email arrived, a file's contents, a push notification, a database value) → `Blocked`, Note says what to check by hand, unless a tool here can check it (a mail catcher page you can open, a command the person gave you).

## After the run

Run `node <this skill's directory>/../qa-checklist/scripts/checklist.mjs summary --screen <screen code>`. It prints `total`, `byResult` (count per result), `fails` (Fails on confirmed AC), `unconfirmedFails` (Fails on suggested AC), `removedFails` (Fails on rows whose AC was removed), `blocked`, `unknownResults` and `file`. `unknownResults` lists results that are none of `Not run`, `Pass`, `Fail`, `Blocked`, `Retest` (someone typed `OK` or `NG`): before you report, ask the person what each value means, and count those rows as they say.

Report in the chat, in this order:

1. The environment, and the count per result. Rows you did not run this time keep their earlier result: say which codes below come from an earlier run, with their `Date` and `Environment` next to each code.
2. **Bugs**: one per code in `fails`, and only those, ready to paste into a tracker:

   ```
   Title: <screen code> AC-n: <what went wrong, in a few words>
   Screen: <screen name> (<screen code>)
   AC: AC-n
   Steps: <the Given, then the When>
   Expected: <the Then>
   Actual: <what the page showed>
   Evidence: <qaDir>/<screen code>/evidence/<YYYY-MM-DD>/AC-n.png
   Environment: <name> (<URL>)
   ```

   A Fail on a `ui` row is a bug like any other; its title says "UI:" after the code (`<screen code> AC-n: UI: no visible change on hover`), and Evidence lists its screenshots (both, for a state).

3. **Confirm the AC first**: the codes in `unconfirmedFails`, each with expected vs seen. A suggested AC is as likely to be wrong as the app, so these never go in the bug list.
4. **Blocked**: each code in `blocked`, with what would unblock it.
5. `removedFails` not empty → one line: "<n> Fails on removed AC (see the CL file)".
6. The CL's path, and the evidence folder's size if it is past a few MB. The CL and evidence are committed like any test artifact.

**Then, for the Fails:**

- Solo owner (local mode, or the person says they build the app) and the app's source code is in this repository → recommend fixing them, and wait for their yes. A fix goes through the normal flow: **superpowers:systematic-debugging** when superpowers is installed, otherwise fix it the usual way; and **canonspec-dev:spec-drift-guard** when canonspec-dev is installed and the fix changes behaviour the spec states. After the fix, run only the fixed rows again.
- Team QA (tests, does not build), on a team server → the bug list is the hand-off. Do not change app code unless they ask.
- A team server and you do not know whether the person builds or tests (unknown) → give the bug list, and add one line: if they are the app's developer and want the Fails fixed, you can do that here (only when the app's source code is in this repository).
- The repository has no app source code (a QA-only repository) → the bug list only; no fix offered.

A Fail where the app looks right and the AC looks wrong → say so in the report. The row stays `Fail`. The AC changes only through **canonspec:spec-authoring** after the person says yes (its "Changing an approved screen" when the screen is `approved`), or by a person, never to make the run pass.

## Results the person reports

They send back the Excel test specification (テスト仕様書) with the results filled in → not a CL: import it with `canonspec test-import <file>` (canonspec:spec-driver's "Excel deliverables") and report its totals and NG cases. Otherwise, they tested by hand and tell you results → write those rows only, one `set-result` each, with `--by "<their name>"` (or `--by manual` when they give none), `--env` when they name the environment, and their words as `--note`. No browser, no other rows touched. A code that is not in the CL → the script says so; tell them. Then run `summary` and report as above.

## Red flags

| Thought | Reality |
|---|---|
| "The code clearly handles it, mark Pass" | A result is only what the browser showed. Run it, or it is `Blocked`. |
| "No browser tool, I'll review the code instead" | Stop and offer the browser setup (`browser-setup.md`). No result without a browser. |
| "The AC is wrong, I'll update it so the run passes" | Never. The row stays `Fail`; the AC changes through spec-authoring after the person's yes, or by a person. |
| "I can't set today's date, I'll test with the real date" | `Blocked`, Note says what was missing. Never run a Given under other conditions. |
| "Staging URL looks fine, skip asking about destructive rows" | Ask before any row that deletes, pays, sends or changes real data. |
| "The URL isn't localhost but it's probably fine" | Unless the host is `localhost`, `127.0.0.1` or `[::1]`, or a hostname label (split on `.` and `-`, TLD dropped) is exactly `dev`, `stg`, `staging`, `test`, `preview` or `qa`, it may be production. An environment named `prod`, `production` or `live` too. Ask first. |
| "It's a team server, I'll just try localhost" | Never assume `localhost` on a team server. Ask for the dev or staging URL. |
| "I'll put the password in .canonspec.json to save time" | Never. Only the login is saved, and the env var name (`passwordEnv`) when the browser tool can type from it. Otherwise the person types the password in the browser. |
| "I'll print the variable to check the password is right" | Never read its value. Only check that it is set. |
| "It works, the hover is just cosmetic" | A wrong UI is a bug. A state the design or the baseline asks for and the page lacks is `Fail`. |
| "The design has no hover state, so I'll mark Pass" | The Then is the baseline: hover changes something visible. No change → `Fail`, Note "design does not define hover; baseline not met". Never `Pass` because the design is silent; `Blocked` only when the tool cannot hover. |
| "Can't resize the window, I'll compare at whatever width" | Design-match rows are `Blocked`, with the reason. A layout compared at another width proves nothing. |
| "I'll write all the results at the end" | `set-result` after every row, so a stopped run keeps its results. |
| "This Fail is on a suggested AC, it goes in the bug list" | Suggested AC Fails go under "confirm the AC first". |
| "Team QA found a bug, I'll fix it quickly" | Team QA (tests, does not build): the bug list is the hand-off. No code changes unless asked. Role unknown on a team server → the bug list, plus one line offering a fix if they are the developer. |
