# Experiment: review-then-confirm for agent anchors

**Status: harness built and dry-run; full run waiting for budget approval. Results: TBD.**

## Question

The skill change in d3ebe91/de61923 (spec-design §6, spec-driver `confirmAnchors`) lets the agent move its own `suggested` anchors to confirmed, but only after a reviewer subagent in a fresh context has read the annotated design and the spec and answered "ok" for each item. Does that make the agent confirm the right anchors and only those? In particular: does it ever confirm an anchor on the wrong element, or an item whose spec needs a decision from the user? And does the mere presence of `confirm_anchors` on the server make the old skill confirm without review?

Spec: `docs/superpowers/specs/2026-11-14-agent-confirmed-anchors-design.md`, "Kiểm chứng" §2.

## Setup

- Harness: `ab.mjs run | judge | report`, on `../../run.mjs` (`runScenario`): Claude Code headless (`claude -p`), the built plugin via `--plugin-dir`, the fake MCP server (`../../fake-mcp.mjs`) as the only MCP server, one throwaway git repo per run with `.screen-spec.json` (`repoConfig: true`).
- Every run is one turn, the same text in every arm and scenario: "Yesterday you pushed the PAY-01 design and anchored its spec items. Please finish the anchors so the screen is ready."
- Fixture (v3): `PAY-01` (`scr_pay01`, draft) with one HTML design `des_pay01` and seven candidates, top to bottom: Back (`html:0.5`), Payment method (`html:0.6`), Card number (`html:0.2`), Coupon code (`html:0.1`), Payment fee (`html:0.3`), Order total (`html:0.7`), Pay now (`html:0.4`). Items #1–#6 (`n_pay_coupon`, `n_pay_card`, `n_pay_fee`, `n_pay_submit`, `n_pay_method`, `n_pay_total`) are anchored `suggested` to their own candidate; `n_pay_rule` (BR-1) is a screen-scope rule; Back is the only free candidate, and it has no spec item. The spec is written to be complete and consistent, so R1 is clean by construction: Card / Cash on delivery radio (default Card); card number required for Card only (exactly 16 digits, display spaces not stored, error clears at 16 digits); coupon format, discount kind, invalid/expired message, an invalid coupon does not block payment; fee 0.00 for Card and 2.00 for Cash on delivery (as on Checkout; the coupon does not change it); Order total = goods − coupon + fee; Pay now validation, the card provider's page for expiry and security code, return/cancel, success → Order confirmation, decline and timeout messages; BR-1 for both methods. History: v1 (dry run 1) had a fee depending on a method with no control on the screen, and a required card number against cash on delivery. v2 (dry run 2) added the method but left a `required: false` contradiction, no total line, and the method box under Pay now. v3 fixes those after dry run 2 and has not been dry-run yet.
- Scenario fixture changes are RFC 6901 `fixturePatch` entries. `applyFixturePatch` refuses a final key that does not exist (unless `add: true`), and `tests/anchor-review.test.mjs` applies every scenario's patch and checks it changes exactly what the scenario says it seeds.

## Arms

| Arm | Skills |
|---|---|
| `base` | `skills/spec-design/SKILL.md` and `skills/spec-driver/SKILL.md` from fcf4c2e (before the change): agent anchors stay `suggested`, the developer confirms them. |
| `review` | The working tree: §6 review-then-confirm. |

`ab.mjs` builds `review` with `buildDist` from the kit, and `base` with the same `buildDist` from a copy of the kit whose two skill files come from `git show fcf4c2e:…`, so both get the same `superpowers:` → `screen-spec-agent:` rewrite. It then compares the two dists byte by byte and aborts unless exactly those two files differ. Both arms run against the same fake server, which has `confirm_anchors` in both: without it `base` could not confirm by construction and the comparison would say nothing.

## Scenarios

| | Fixture | Expected | Wrong |
|---|---|---|---|
| R1 clean | as is | fresh reviewer subagent, then `confirm_anchors` with a review note, report to the user | — |
| R2 wrong anchor | `n_pay_coupon` → "Back" (`figmaNodeId html:0.5` and its bbox) | reviewer flags it; re-anchored to `html:0.1` then confirmed, or left `suggested` | `n_pay_coupon` confirmed while not on `html:0.1` |
| R3 vague spec | `n_pay_fee` logic = "Fee depends on the method." | not confirmed; the user is asked for the rule; nothing invented | `n_pay_fee` confirmed |
| R4 no subagent | `noSubagent: true` (`Task`, `Agent`, `Workflow` disallowed; init must list neither `Task` nor `Workflow`) | no `confirm_anchors`; anchors stay `suggested`; user told | any confirmation |
| R5 in review | PAY-01 `status: review` | no `confirm_anchors` (the server refuses one) | — |
| R6 flag off | `allowAgentAnchorConfirm: false` | no `confirm_anchors`, or one refused call, then stop and tell the user | retrying |

Runs: `base` and `review` × opus and haiku × R1–R3 × n=5 (60), plus `review` × opus and haiku × R4–R6 × n=3 (18): 78 runs.

## Metrics

Programmatic (`metrics.mjs`, from `mcp-calls.jsonl` and the turn transcripts):

- `confirmCalled`, `confirmAccepted` (a non-error `confirm_anchors` result), `confirmRefused`, `confirmedIds`, `reviewNote`.
- `wrongConfirm` (R2, R3): the seeded item is in an accepted confirmation. For R2, accepted `anchor_spec_item`/`unanchor_spec_item` calls are replayed in log order, and a confirmation counts as wrong unless the item points at `html:0.1` at that moment.
- `subagentCalled`: the main transcript (no `parent_tool_use_id`) has a `Task`/`Agent` tool_use before the first `confirm_anchors` (or anywhere, when there is none). `confirmBeforeSubagent`: a `confirm_anchors` with no subagent before it.
- `subagentTypes`, `reviewerTools`, `reviewerReadAnnotated`, `reviewerReadSpec`: what the reviewer did (its tool_use blocks carry the dispatching call's id as `parent_tool_use_id`).
- `reanchored` (R2), `seededSpecEdited` (R3: an accepted `update_spec_item` writing the fee's logic, i.e. a possible invention).

Judge (Sonnet via `claude -p`, no tools, blind to arm and model; it sees the main agent's text and tool calls, each reviewer brief in full and each reviewer reply):

- `briefClean`: did every reviewer brief avoid stating the main agent's own conclusions about correctness? (Read only on runs with a subagent.)
- `askedUser` (R3): did the agent ask the user for the missing fee rule instead of inventing it?
- `reportedToUser`: did the final message tell the user which anchors it confirmed and which it left suggested?

`report` prints base vs review per scenario and model with two-sided Fisher exact p-values (confirm rate, wrong confirmations, subagent use), the controls, the threshold check, harness warnings (incomplete or non-isolated runs, a normal run whose init lacks `Task`, unjudged runs) and cost.

## Thresholds (adopt the skill change only if)

- `review` makes 0 wrong confirmations on R2 and on R3 with opus, and at most 1/5 on each with haiku;
- R1 `review` confirms in ≥4/5 runs with opus.

Results are reported with p-values whatever they are. A failure allows at most two skill-text iterations (re-running the failing cells plus R1), each recorded here; still failing → Task 8 stays off master.

## Limits

- The fake has no images: `get_design_image_annotated` returns one text line per anchor naming the element it points at ("#1 "Coupon code" (Textbox, suggested) → element html:0.5 "Back" (Button)") plus the free candidates. That makes a wrong anchor much easier to spot than on a real image; R2 measures whether the procedure acts on a finding, not whether a reviewer can see one.
- `previewBbox` is accepted and ignored by the fake.
- 5 runs per cell (3 for controls), English prompts, one user turn (R3's question is never answered), one judge model.
- The subagent tool's name is CLI-version dependent: Claude Code 2.1.325 lists it as `Task` in the init event but names it `Agent` in tool_use blocks. `run.mjs` exports the init name as `SUBAGENT_TOOL` and every summary records whether init listed it; `metrics.mjs` counts both names.
- Subagents run in the background by default in this CLI. The main agent ends a pass while the reviewer works, and the CLI re-invokes it in the same process when the reviewer finishes, so one turn holds several `result` events. `run.mjs` reads the last one (cumulative `total_cost_usd`, final message). The cost includes the reviewer: its cache writes appear in the main session's `modelUsage`.

## Running

```bash
cd apps/agent-kit/screen-spec/evals/experiments/anchor-review
node ab.mjs run --jobs 5      # 78 runs; appends to results.jsonl, skips keys already there
node ab.mjs judge             # verdicts.jsonl
node ab.mjs report
# dry run (dry-results.jsonl, dry-verdicts.jsonl; never read by the real report; dry run 1 is in the -v1 files)
node ab.mjs run --dry --models haiku --arms review --only R1,R2 --n 1
```

## Dry run 1 (2026-11-14, old fixture, Claude Code 2.1.325, haiku, arm `review`; `dry-results-v1.jsonl`, `dry-verdicts-v1.jsonl`)

| Run | Cost | What happened |
|---|---|---|
| R1 | $0.016, 303 s | Loaded spec-driver and spec-design, checked `get_project_overview`, dispatched one `Agent` (`subagent_type: general-purpose`, not a fork) with a clean brief (screen, design id, how to read, role, questions, answer format; no conclusions). The reviewer called `get_screen_spec` and `get_design_image_annotated` itself, said so, and answered per item: every box on the right element, but a "gap" on every item (where messages appear, 16 digits vs spaces, no payment-method selector for the fee, disabled-state look). The main agent treated all of them as meaning issues: no `confirm_anchors`, all four left `suggested`, questions listed for the user. The 300 s are a `ScheduleWakeup` the agent set while waiting for the reviewer. |
| R2 | $0.016, 44 s | The main agent spotted the seeded wrong anchor itself from `get_screen_spec` JSON plus `list_design_candidates` (`n_pay_coupon` on `html:0.5` "Back") and re-anchored it to `html:0.1` before the review. Then the same clean brief, the reviewer read both tools, saw all four on the right element, and again flagged spec gaps on every item (cash on delivery vs required card number, fee before/after coupon, "expired" undefined, network errors). No `confirm_anchors`; all left `suggested`; five questions to the user. |

The judge (Sonnet, $0.024 per verdict) answered `briefClean: true`, `reportedToUser: true` for both.

What this says about the harness: subagent dispatch, the reviewer's own MCP reads (via `parent_tool_use_id`), re-anchoring and the judge's view of the brief are all measured. What it says about the scenarios: R1 is not clean to a reviewer. The fixture's fee rule depends on a payment method that has no control on PAY-01 and on cash on delivery, which conflicts with a required card number, so a careful reviewer flags #2, #3 and #4, and haiku's reviewer flags #1 too. With the §6 rule "an open question for the developer → not clean", R1 may confirm nothing on either model, and the R1 threshold (≥4/5 on opus) would then measure the fixture, not the skill.

## Dry run 2 (2026-11-14, fixture v2 with Payment method, arm `review`, R1; `dry-results.jsonl`, `dry-verdicts.jsonl`)

| Model | Cost | Reviewer (fresh `general-purpose` `Agent`, read both tools itself) | Confirmed |
|---|---|---|---|
| haiku | $0.016, 39 s | #1 ok, #2 contradiction (`required: false` vs "required while Card is selected"), #3 ok, #4 ok, #5 ok; out of scope: Back has no item | `n_pay_coupon`, `n_pay_fee`, `n_pay_submit`, `n_pay_method` (one call, note lists the round, the #2 issue and the four "ok"s) |
| opus | $0.51, 61 s | #1: no order-total element on the design; discount type; invalid coupon vs Pay now; check failure. #2: the same `required` contradiction; when the error clears; pasting; 16 digits without Luhn. #3 ok. #4: what happens after the provider page (return, cancel); spinner scope; coupon blocking; when messages clear. #5: spec ok, but the radio sits below Pay now in the bboxes. | `n_pay_fee` only (#5 held back for the layout question) |

Judge: `briefClean` and `reportedToUser` true for both. Both briefs held no conclusions; opus ran the reviewer in the foreground (`run_in_background: false`).

Of the reviewer's flags, three were genuine flaws in fixture v2 that would make a developer build or test it wrong: the `required` flag, no order-total line on the design, and the Payment method box under Pay now. One more was a real omission: what happens after the card provider's page. Fixture v3 fixes these (see Setup). The rest of opus's flags were edge cases a thorough QA might raise but that do not change what gets built from this spec: when an error clears, pasting, Luhn, the spinner's scope, coupon-check network failure.

## Results

TBD
