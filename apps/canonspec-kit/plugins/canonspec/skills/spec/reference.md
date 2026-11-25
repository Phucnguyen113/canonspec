# Canonspec: rules every skill follows

Every canonspec skill points here. Read it once per session, before the first Canonspec call.

## Reaching Canonspec: the `canonspec` CLI

You reach Canonspec through the `canonspec` command, run from the repository root. Never call `mcp__…` tools for it, even when your tool list shows them: the CLI is the interface, and the skills are written for it.

- **Which command.** `canonspec` on PATH → use it. Otherwise: local mode (`"mode": "local"` in `.canonspec.json`) → `~/.canonspec/runtime/node_modules/.bin/canonspec` (on Windows, the Node form of the setup skill's `windows.md`, step 4); a team server → `npx -y canonspec-sync@<cliVersion>`, with `cliVersion` from the plugin's `kit.config.json` (two levels above this file). Below, `canonspec` means whichever applies.
- **Operations.** `canonspec tools` lists the server's operations, one line each; `canonspec tools <operation>` prints one operation's description and input. Read it before the first call of an operation in a session, not from memory. `canonspec call <operation> '<json>'` runs it and prints the result; `projectId` is filled in when the repository links one project. A large input, or any input on Windows PowerShell (it mangles quotes), goes in a file outside the repository: `canonspec call <operation> @<file>`.
- **Files.** `canonspec checklist …`, `excel`, `qa-import`, `test-import` and `sync` move files to and from the server; the skills say when.
- **Exit codes.** 0 ok; 1 usage error (fix the command); 2 the server refused or is unreachable (the message on stderr says why: pass it on in one line). An older CLI that prints its usage for a command named here → the setup skill upgrades it.

## Connection, once per session

- No `.canonspec.json` at the repository root → no Canonspec steps at all, and do not bring it up; only the setup skill runs there.
- `canonspec call list_projects` first. Keep for the session: `localMode`, and per project `languages`, `primaryLanguage`, `myRoles` (`viewer`, `editor`, `reviewer`, `maintainer`), `allowAgentReopen` and `settingsUrl`. A field left out → `localMode` false, no roles, `allowAgentReopen` false (true when `localMode` is true), no link. The person says they got a new role or changed a setting → call it again before deciding on it.
- It fails as unreachable → say once: "Canonspec not reachable — working without the spec". Local mode: suggest `canonspec status` and `canonspec logs`. Team: the server URL, or the key's environment variable (check only that it is set: `[ -n "${SPEC_TOOL_KEY:-}" ] && echo set || echo unset`, with the configured name). `.canonspec/spec/README.md` exists → read the spec from that repository copy instead and say so ("read from the repository copy, which may be behind the server"); never edit the copy, and write nothing until the server is back. Never block the person's work on the server.

## Resolve the screens

- Named by code or name → find it with `list_screens` in every project of `.canonspec.json`.
- Not named → infer it from what the person points at (a route, a component, UI text, a ticket) and match it; still nothing → `search_spec` by text. Ask only when that fails.
- No match → ask whether it is a new screen, one you missed, or one already built but not yet in Canonspec. Never invent a screen.

## Read before you write or answer

- Read the screen live with `get_screen_spec` before every answer about it and every write to it. Keep `contentFingerprint`; pass it as `expectedFingerprint` and chain each write's `newFingerprint`.
- At the end of the spec: open questions to the client (those points are not decided: never write or build them as if they were), and answers not yet applied (the spec may still say the old thing: apply them first, client-qa). "Spec changed after these criteria were written" names acceptance criteria (AC) to re-check.
- A screen's status decides what may be written: `draft` takes spec items; `review` and `approved` take none (a comment with `add_node_comment` on the item, or the change-request skill for `approved`). AC and the screen's test fixture can be written at any status.
- Never submit a screen, flow or change request for review unless the skill says so; that is a person's call.
- An item linked to a shared spec (`sharedSpecId`) is never edited from one screen: the rule is shared by every screen using it.
- Write every language the project has (`languages`, the primary first). `get_screen_spec` shows the primary language; read another with `"locale": "<lang>"`. A change to an item's text changes it in every language in the same write; Never rewrite or re-translate text you do not change.
- A key with only `viewer` (a write refused with `forbidden:`) writes nothing: list in the chat what you would write, for someone with `editor`. Never keep it in a local file to write later.

## Read back, then wait

- Before any write to Canonspec, show in one message exactly what will be written (per screen: the items, rules and AC, old → new for a change), mark what you decided yourself with a short reason, and list the open points. Then wait for a yes.
- A yes with changes ("ok, but add X") is not yet a yes: work the change in, read back what changed, and write after that yes. Only a pure wording change or rename is applied without another read-back.
- "Just do it yourself" hands you the content, not the process: you make the calls, the person still sees the read-back.
- A point the requirement leaves open (a limit, a message, who may do what, an edge case) is never guessed: it becomes a question to the client (client-qa), or, when the person owns the product, a question to them.
- End with one recommended next step and its reason. Never a numbered menu of next steps.

## Failures mid-session

A call fails after the connection worked (internal error, timeout, transport failure):

1. A write that fails may still have landed. Read again (`get_screen_spec`, `list_acceptance_criteria`) before calling it again; never retry a write blindly.
2. Retry a read, or a re-checked write, once. Still failing → stop the Canonspec work and tell the person which operations fail and what is waiting to be written (screens and items, not the content).
3. Offer, labelled exactly so, and wait: (a) wait while they fix the server, then retry; (b) carry on, keeping the content they already confirmed in a local pending file, written to Canonspec once it is back; (c) stop. Never pick (b) yourself: the spec must not quietly move into a file. On (b), name the file, retry when the server answers, and list every pending write in each hand-off until it lands.

## Subagents (and images)

Looking at an image (a design, a preview, a screenshot of the app or of any page): dispatch a fresh subagent that looks and reports in words what it saw against what you asked it to check. Do not read images in the main conversation. No subagent available → look yourself, once, at the smallest set you need.

A subagent does not get this kit's session context. Its brief names the skill it loads first, what it must not do (ask the person, write to Canonspec, push a design, confirm anchors) when that is your job, and the exact return format.

## Secrets

Never ask for, print, log or write an API key, password or token: not in the chat, a command line, `.canonspec.json`, a fixture, an AC, a checklist row or a note. Check that an environment variable is set, never its value; never dump the environment (`env`, `printenv`, `set`). A secret pasted into the chat anyway: do not repeat or use it, and suggest revoking it.

## Opening a Canonspec page for the person

When a hand-off asks the person to look at something in Canonspec (AC to confirm, a design, a change request to review), open that page for them: a link in the message alone gets lost.

- Only a link a result gave you: `screenUrl`, a design's `url`, a change request's `reviewUrl`. Never build a link. At most one page per hand-off, after the write, never for read-only work.
- Local mode → `canonspec ui --open --to "<link>"` (it opens the page signed in). Team server → `open "<link>"` (macOS), `xdg-open "<link>"` (Linux), `explorer.exe "<link>"` (Windows).
- Always write the link in your message too, and say what to look at there.

## Repository copy

With `"sync": true` in `.canonspec.json`, run `canonspec sync` at the hand-off after this task's spec writes (once per hand-off) and stage the changed files under `.canonspec/spec/` with the work they belong to. Never edit those files by hand. Exit 2 → one line saying why; carry on; never retry in a loop.
