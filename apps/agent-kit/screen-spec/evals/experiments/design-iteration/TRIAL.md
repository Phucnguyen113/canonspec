# Real run: HTML design iteration in kit-trials (Task 12)

Date: 2026-11-14. One real end-to-end run per kit: the kit loaded into `claude -p` through `~/php/kit-trials/_driver/turn.mjs`, a real Screen-spec server built from this branch, a real renderer, and the dev database. The question: when a screen with a confirmed HTML design changes (rename a button, add a field), does the agent update the spec and replace the design in place, keep the confirmed anchors that did not change, and tell the person which anchor needs another look? And does the new kit (HEAD) do that better or cheaper than the kit before the Task 10 skill change (eb65775)?

## Setup

- **Server.** `apps/web` of this branch, `next dev --port 3200` (port 3100 is the renderer container), with `ALLOW_DEV_AUTH_FALLBACK=1` for the web check. It used the shared dev database (`prisma migrate status`: up to date, nothing applied). The user's main server on port 3000 was not touched. The 3200 server was stopped (by PID) at the end, so the trial projects' web links work only after it is started again.
- **Kits.** `base` = `apps/agent-kit` exported from eb65775 (`git archive`), `new` = HEAD. Each was built with `buildDist` through `arms.mjs` (the same builder the A/B experiment uses), loaded with `PLUGIN_DIR`, `MCP_URL=http://localhost:3200/api/mcp`, `MODEL=opus`.
- **Projects.** Two new directories, `~/php/kit-trials/iter-base` and `~/php/kit-trials/iter-new`, each a git repository with `.screen-spec.json` (server `http://localhost:3200`, its own project), `.mcp.json`, `.claude/settings.json` copied from `inventory`, and a README. The existing booking/inventory/notes trials were not touched.
- **Seed (scripted, same for both).** Through MCP: a project (`[trial] Iter base` / `[trial] Iter new`, languages set to vi + en by SQL), screen `PRODUCT_FORM` (draft), six items (Ô Mã sản phẩm, Ô Tên sản phẩm, Ô Giá, Ô Tồn kho as Textbox; Nút Lưu, Nút Hủy as Button), then `create_design_from_html` with a one-section HTML ("Thêm mới", 1280 wide) that puts `data-spec-id` on the six elements. The server auto-anchored all six (`suggested`); an SQL update on these two screens' rows set them to `confirmed`, standing in for the person confirming them.
- **Repository copy of the seed HTML.** `iter-new`: committed at `design/screens/PRODUCT_FORM.html` (the new kit's convention); its sha256 equals the design's `sourceHash`. `iter-base`: none. The base kit has no repository convention: its spec-design writes a working copy into the visual companion's folder and says not to commit it, so a fresh session of the base kit starts with no file.
- **User turns (Vietnamese, same in both).**
  1. "Spec màn PRODUCT_FORM đổi: nút 'Lưu' đổi thành 'Lưu sản phẩm', thêm trường 'Mã vạch' (Textbox, tuỳ chọn). Cập nhật spec và design giúp mình."
  2. Both agents answered turn 1 with a plan and wrote nothing, so turn 2 was the minimal answer "Ok, làm đi." in both.
  3. Both showed the preview after turn 2, so turn 3 was the approval "Ok, đúng bản này, đẩy lên đi". Neither asked anything after that; 3 turns each.

## Results

| | base (eb65775) | new (HEAD) |
|---|---|---|
| Tool calls, total (Screen-spec server) | 15 (11) | 23 (11) |
| Tool calls per turn | 8 / 5 / 2 | 11 / 8 / 4 |
| Cost (opus), per turn | $0.40 / $0.23 / $0.15 | $0.47 / $0.29 / $0.20 |
| Cost, total | **$0.77** | **$0.96** |
| Designs on the screen after | 1 (`9ceee8b0…`, same id as the seed) | 1 (`85852567…`, same id as the seed) |
| Duplicate design created | no | no |
| Push path | `preview_design_html` (mode replace) in turn 2, `replace_design_html` in turn 3 with `expectedSourceHash` = seed hash; the replaced HTML is byte-identical to the previewed one | same |
| Original 6 anchors: kept `confirmed` | 5 (code, name, price, stock, cancel) | 5 (same) |
| demoted to `suggested` | 1: Nút Lưu, "Lưu" → "Lưu sản phẩm" | 1: same |
| `stale` / lost (unanchored) | 0 / 0 | 0 / 0 |
| New item "Ô Mã vạch" | created with `create_spec_item`, then auto-anchored by the server from `data-spec-id` (`suggested`); no `anchor_spec_item` call | same |
| Demotion reported to the person (old → new) | yes, before the push (from the preview) and after it | yes, before and after |
| Anchors the person must look at | 2 (Lưu sản phẩm, Mã vạch) + 2 acceptance criteria the agent added | 2 (Lưu sản phẩm, Mã vạch) |
| HTML in the repository after | none | `design/screens/PRODUCT_FORM.html` edited in place (+6/−1 lines), sha256 = server `sourceHash`, left uncommitted; the agent suggested committing it |
| Loaded spec-design | no (spec-authoring, spec-driver only) | yes |

Both runs match spec §4 (rule B): the renamed button's confirmed anchor was demoted to `suggested` with "Lưu" → "Lưu sản phẩm" in `reconcile.demoted`, the five unchanged items stayed `confirmed`, nothing went stale, and the new element with `data-spec-id` was auto-anchored. Both agents told the developer exactly which two anchors to confirm.

### Web check (port 3200, dev auth fallback)

- `GET /api/screens/<screen>/designs/<design>/html` on both screens: 200, `text/html; charset=utf-8`, `attachment; filename="PRODUCT_FORM.html"`, body sha256 = the design's `sourceHash` after the replace (base `834789b9…`, new `1f912a5c…`). For `iter-new` it is byte-identical to the repository file.
- `POST /api/screens/<screen>/designs/html/replace` with `dryRun=1` on the new screen, uploading the current HTML with "Hủy" changed to "Huỷ bỏ": 200, plan = replace "Thêm mới", 6 kept, 1 demoted (`Nút Hủy`: "Hủy" → "Huỷ bỏ", name resolved in `names`), 0 stale. Node rows, design `sourceHash` and the screen's uploads folder were the same before and after (dry run wrote nothing).
- The same upload without `dryRun` and with the seed's (outdated) `expectedSourceHash`: 409 `source_changed`, nothing written.
- The import page HTML (server-rendered) contains "Thay bằng HTML mới", the replace dialog strings and the "Tải HTML" link to the download route. Clicking through the dialog in a browser was not done.

## From the transcripts

- Both agents read the server copy with `get_design_html` in turn 1 and said they would replace in place. Base turn 1: "Design (sửa trực tiếp design "Thêm mới", không xoá rồi tạo lại)". New turn 1 also hashed the repository file: "File `design/screens/PRODUCT_FORM.html` trong repo khớp với bản trên server (cùng sourceHash)."
- Base wrote the new HTML straight into the tool call (no file anywhere) from the `get_design_html` text: two targeted changes, nothing else touched. New edited the repository file with two `Edit` calls, read it back, then previewed.
- New turn 3 re-hashed the file and re-read the spec before `replace_design_html`, and called `get_design_html` after it to check that the server copy equals the file. Those checks are most of its extra tool calls and cost.
- Base proposed two acceptance criteria in its plan; after "Ok, làm đi." it created them (both `suggested`, so two more things for the person to review). New only offered to add one. The user did not ask for either; this is not part of the design flow.
- Both decided small things themselves and said so: placeholder text; new also added "tối đa 50 ký tự" to the spec and the design hint.

## Conclusions

- **The flow works end to end on the real stack.** One design, same id, five confirmed anchors kept, one demoted with old → new text reported, a new item anchored without any manual anchoring, download and dry run correct. Neither run lost or staled an anchor, and neither created a duplicate design.
- **The new kit is not better than the base kit on this run's numbers.** Server outcome is identical. The new kit cost 25% more ($0.96 vs $0.77) and made 8 more tool calls (file read/edit, hashing, a post-replace check), with the same 11 Screen-spec calls. The base kit reached the same result without loading spec-design at all: the tool descriptions of `get_design_html`, `preview_design_html` and `replace_design_html` carried it. The A/B experiment found the same (S1–S3 at the ceiling in both arms).
- **What the new kit adds here is the repository file:** after the run, `iter-new` has the approved HTML at `design/screens/PRODUCT_FORM.html`, matching the server, ready for git history and for the next session; `iter-base` has nothing, and its next session depends on `get_design_html`. The A/B's S6 (repository and server differ) is where that matters; this run did not test it.
- **This trial does not measure the server change.** Both arms ran against the new server. The spec's "before" world (old server, no replace: delete the design and create it again, all six anchors unanchored, re-anchor by hand) was not run; the brief's database snapshot/restore of an old-server run was ruled out to avoid touching the shared dev database.
- **Limits.** n = 1 per kit, one model (opus), so no statistical claim. The seed is simpler than a real screen: one section, items created by script, anchors confirmed by SQL rather than by a person, input candidates whose comparison text is the placeholder. Turn 2 ("Ok, làm đi.") was not in the planned script; it was the minimal answer to the same plan question both agents asked.

## Files kept

- Transcripts: `~/php/kit-trials/iter-base/.trial/` and `~/php/kit-trials/iter-new/.trial/` (`transcript.md`, `turn-0{1,2,3}.jsonl` stream-json, `session-id`). Claude session logs and preview images: `~/.claude/projects/-Users-nguyen-trong-phuc-php-kit-trials-iter-base/` and `…-iter-new/`.
- Projects: `iter-base` = Screen-spec project `cmwga3x1k0000vyxf3oo7vc3o`, screen `cmwga3x5w0002vyxf5s9dolwy`; `iter-new` = project `cmwga3yhb001bvyxfl5b0rfmf`, screen `cmwga3yj8001dvyxfhcsikg2o`. Their design files live in this worktree's `apps/web/uploads/`, so the designs only render when the server runs from this worktree.
- The kit dists and the seed script were built in a scratch directory and are not kept. To rebuild a dist: `buildArm('base' | 'iter', <apps/agent-kit>, <scratch>)` from `arms.mjs`.
