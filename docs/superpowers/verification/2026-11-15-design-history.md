# Design history: end-to-end verification (Task 11)

Date: 2026-11-15 · Branch: `phucrr/feat.html-design-enhance` (HEAD a4fb3d5 when run) ·
Spec: `docs/superpowers/specs/2026-11-15-design-history-design.md`

Result: **every flow step passed.** No code defect was found in this branch. One environment problem
(a stale Turbopack dev cache) hid the diff colours until the cache was cleared. Three UX/behaviour
points were found; they were ruled and fixed afterwards in 92fc356 (see "Rulings and follow-up (92fc356)").

## Setup

- Web app from this worktree: `ALLOW_DEV_AUTH_FALLBACK=1 NEXTAUTH_URL=http://localhost:3300 pnpm exec next dev -p 3300`
  in `apps/web`, against the dev DB `screenspec` (36 migrations, `prisma migrate status`: up to date,
  nothing applied). The browser is signed in as the dev-fallback user (admin) through the env flag
  only; no auth code changed. The server was stopped by PID at the end.
- Seed (scripted through the app's MCP, `/api/mcp`): test user `e2e-design-history-user` (admin) and
  an API key, both inserted with SQL for setup only. The key was revoked after the run. Then
  `create_project` "[e2e] Design history 2026-11-15" (`cmwho2ln80000q5xfrsijfqjm`), `create_screen`
  HIST_FORM "Thêm khách hàng" (`cmwho2lnv0002q5xfada4rqoo`), one section, 5 items (3 textboxes
  and 2 buttons, with logic in vi/en/ja), and `create_design_from_html` with `data-spec-id` on all 5
  items. All 5 were auto-anchored and then confirmed with `confirm_anchors`. Design id
  `66eab0a7-ce50-480f-adda-472a9015bd5f`, 1280 CSS px wide. No other project was touched.
- Browser: Playwright chromium (headless) from `apps/web`, 1440×1000 viewport. Each step is a real
  click through the UI. API calls were used only to check results (DB rows, image bytes).

Screenshots are in
`/private/tmp/claude-31508982/-Users-nguyen-trong-phuc-orca-workspaces-Screen-spec-feat-html-design-enhance/0d7d0077-4893-4f41-a9d3-4ee4d951f62f/scratchpad/design-history-e2e/`
(below: `<shots>/`).

## Browser click-through

| # | Step | Result | Screenshots |
|---|------|--------|-------------|
| 1 | View page: "Gửi duyệt", then "Duyệt" | PASS: status Nháp → Đang review → Đã duyệt; revision 1 (`created`) pinned at approval | `<shots>/01a-submitted.png`, `01b-approved.png` |
| 2 | "Mở lại" | PASS: back to Nháp | `<shots>/02-reopened.png` |
| 3 | Design manager → "Thay bằng HTML mới" (part 1's panel, **its first real browser check**). Upload a file where Save reads "Lưu khách hàng" instead of "Lưu" → "Xem trước" → "Áp dụng" | PASS: the dry run lists "Sẽ thay: Thêm khách hàng · 4 mục giữ nguyên vị trí · 1 mục chuyển sang 'Cần xem lại' · Nút Lưu: 'Lưu' → 'Lưu khách hàng'". Apply shows the same as "Đã thay design." and writes revision 2 (`replaced`, via `ui`) | `<shots>/03b-replace-panel-open.png`, `03c-replace-dry-run.png`, `03d-replace-applied.png` |
| 4 | "Lịch sử (2)" | PASS: Bản 2 "Thay HTML" (time · by actor); Bản 1 "Tạo", tag "Đã duyệt 15 thg 11, 2026", "Khôi phục bản này", "So sánh"; "So sánh hai bản" link at the top | `<shots>/04-history.png`, `04-history-list.png` |
| 5a | "So sánh" → compare page, side-by-side (default) | PASS: from=1, to=2. "2 thay đổi": Nút Lưu "đổi chữ, dịch chuyển" ("Lưu" → "Lưu khách hàng"), Nút Hủy "dịch chuyển". Clicking the Nút Lưu row sets `aria-pressed` and draws its frame on **both** images at full opacity, 3 px (the others stay at 60 %, 2 px). Amber = changed, blue = moved, matching the legend | `<shots>/05a-compare-side-by-side.png`, `05b-compare-change-selected.png`, `05b-compare-left-image.png`, `05b-compare-right-image.png` |
| 5b | "Thanh trượt" | PASS: the mode is kept in the URL (`&mode=slider`). The slider starts at 50; a mouse drag moves it to 15 and the clip follows (left of the line is version 1, right is version 2) | `<shots>/05c-compare-slider-default.png`, `05d-compare-slider-dragged.png`, `05d-compare-slider-closeup.png` |
| 6 | Before resubmitting: readiness note; then "Gửi duyệt" | PASS: note "1 design đã đổi so với lần duyệt trước — reviewer sẽ thấy cảnh báo kèm so sánh. Vẫn gửi duyệt được." Submit asked for the incomplete acknowledgement (Nút Lưu was demoted to suggested: "4/5 mục hoàn thành … 1 mục chưa xác nhận vị trí"), which was ticked. In review, the banner reads "Design 'Thêm khách hàng' đã đổi từ lần duyệt 15 thg 11, 2026 (bản 1 → bản 2) · 1 đổi chữ, 2 dịch chuyển, 3 element không so được · Xem so sánh". The link opens `compare?from=1&to=2` | `<shots>/06a-readiness-note-before-submit.png`, `06a2-submit-needs-ack.png`, `06b-review-banner.png`, `06c-banner-compare-link.png` |
| 7 | History → Bản 1 "Khôi phục bản này" (the screen is in review) → dry run → "Khôi phục" | PASS: the dry run opens by itself ("Khôi phục bản 1 · Sẽ thay: Thêm khách hàng · 5 mục giữ nguyên vị trí · Không có mục nào cần xem lại"). Apply writes Bản 3 "Khôi phục từ bản 1" (`reverted`, `revertedFrom` 1). The current design image is **byte-identical** to revision 1's (sha1 `1bfbead8…`, both 70 478 bytes; revision 2 differs) | `<shots>/07a-restore-dry-run.png`, `07b-restore-applied.png`, `07c-history-after-restore.png`, `07c-design-manager-after-restore.png`, `08-view-after-restore.png` |
| 8 | Approve the restored screen, reopen it (to set up the agent turn) | PASS: Bản 3 pinned | `<shots>/09a-approved-again.png`, `09b-reopened-for-agent.png` |
| 9 | After the agent turn: history, resubmit, banner, compare | PASS: Bản 4 "Thay HTML · bởi phucnt-2896 · qua agent" shows the note “Đổi chữ nút Lưu thành "Lưu và đóng"”. The banner reads "bản 3 → bản 4 · 1 đổi chữ, 2 dịch chuyển, 3 element không so được". The compare page (from=3, to=4) shows Nút Lưu "Lưu" → "Lưu và đóng" | `<shots>/11a-history-agent-note.png`, `11b-banner-after-agent-replace.png`, `11c-compare-approved-vs-agent.png` |

## Agent turn (Step 2b)

- Trial dir `~/php/kit-trials/iter-new`. `.screen-spec.json` was repointed from server
  `http://localhost:3200` / project `cmwga3yhb001bvyxfl5b0rfmf` to `http://localhost:3300` / project
  `cmwho2ln80000q5xfrsijfqjm` (the original file is backed up in the scratchpad at `iter-new-backup/`).
  The server's current HTML was written to `design/screens/HIST_FORM.html`, with a hash equal to the
  server's `sourceHash`. `PRODUCT_FORM.html` and the old `.trial/` session were left alone. This turn
  used `TRIAL_DIR_NAME=.trial-history-e2e`.
- Kit built from this branch: `node apps/agent-kit/screen-spec/release/build-dist.mjs <scratchpad>/kit-dist`.
  Its `spec-design` skill carries the "one-line `note`" rule.
- Command: `PLUGIN_DIR=<kit-dist> MCP_URL=http://localhost:3300/api/mcp MODEL=sonnet TRIAL_DIR_NAME=.trial-history-e2e node turn.mjs iter-new '<msg>'`.
  The message asked to change Save's label "Lưu" → "Lưu và đóng" in the HTML and push it, and said
  the change was already approved.
- Result: **PASS, cost $0.22** (10 tool calls: spec-design skill, get_screen_spec, local shasum,
  get_design_html, Edit, preview_design_html, replace_design_html). The replace carried
  `note: Đổi chữ nút Lưu thành "Lưu và đóng"`. That note is on revision 4 (`via: agent`) and shows in
  the history UI (step 9). The agent kept all anchors and told the user it had not committed the
  file. Transcript: `~/php/kit-trials/iter-new/.trial-history-e2e/transcript.md`.

## Findings

### Defects

1. **Stale dev CSS: diff frames and legend drawn in ink, not in colour (environment, not code).** On
   the first compare run the frames and legend swatches were black/grey. The served stylesheet had no
   `--color-diff-*` variables and no `.border-diff-*` / `.border-3` rules
   (`<shots>/05x-stale-dev-css-no-diff-colours.png`). Compiling `src/app/globals.css` alone with
   `@tailwindcss/postcss` produces all of them. The cause was a stale Turbopack cache in
   `apps/web/.next/dev` (written 16:55, before this run). After that cache was moved aside and the
   server restarted, the colours were correct. Nothing to fix in the branch. Any earlier manual check
   that ran on a reused `.next/dev` may have seen colourless frames.

No defect in this branch's code was found, so no fixes were committed in the run itself. The rulings below were fixed afterwards.

### Behaviour found in the browser check (ruled and fixed afterwards)

2. **A restore of the approved version still shows as "changed".** *Resolved in 92fc356: the comparison is by content, so a restore clears it.* After step 7 the current design
   (revision 3) is byte-identical to the pinned revision 1. The review banner still says "đã đổi từ
   lần duyệt … (bản 1 → bản 3) · 3 element không so được · Xem so sánh" (`<shots>/08-view-after-restore.png`).
   This matches the spec's literal rule ("bản hiện tại ≠ bản ghim"), but the reviewer is warned about
   a change that does not exist. The `uncomparable` count is also always non-zero here, so the
   "không đổi element nào (chỉ ảnh)" wording never appears. A possible rule: same `sourceHash` +
   `renderWidth` + `sectionLabel` (or the same image bytes) as the pin counts as unchanged.
3. **The uncomparable line blames an "old design".** *Resolved in 92fc356: the copy now states the real reason.* The seed design uses `data-spec-id` on every spec
   item. The 3 uncomparable elements are the field labels ("Họ tên *", "Email *", "Số điện thoại"),
   which are positional candidates. Yet the line reads "… (design cũ chưa có data-spec-id) — xem bằng
   ảnh", and the banner adds "3 element không so được" each time. Every realistic HTML design has
   unmarked text, so this line will show almost always, and its reason is wrong for new designs. The
   wording comes from spec §4. Suggest "… element không gắn data-spec-id …" or hiding the count when
   no spec item is uncomparable.
4. **A restore does not bring a demoted anchor back.** *Resolved in 92fc356: rule B kept, but the summary now reports `pendingReview` instead of claiming nothing needs review.* Nút Lưu was demoted to `suggested` by the
   replace in step 3 (text "Lưu" → "Lưu khách hàng"). Restoring the version with "Lưu" kept it
   `suggested`, while the dry run says "Không có mục nào cần xem lại". That is consistent with part 1's
   rule B (it never promotes), but a user who restores in order to undo the change still has to
   re-confirm that anchor in curate.

### UX observations (spec §4 points deferred to this check)

- **Is side-by-side with every change at 60 % cluttered?** Not with 2 changes: the frames are thin,
  and the selected one (3 px, 100 %) stands out on both images. A design with dozens of changes was
  not tried. The bigger problem is size: at a 1440 px viewport each image is about 380 px wide (a
  1280 CSS px design at ~30 %), so the text inside the frames cannot be read and there is no zoom or
  enlarge. The change list carries the text (“Lưu” → “Lưu khách hàng”), which makes up for it. The
  slider (one image at ~780 px) is easier to read.
- **Are dates readable?** Yes. History lines: "17:05 15 thg 11, 2026" (vi) and "Nov 15, 2026, 5:05 PM"
  (en, `<shots>/10-history-dates-en.png`). The approved tag is date-only ("Đã duyệt 15 thg 11, 2026",
  not the spec's dd/mm). Two approvals on the same day (versions 1 and 3) carry identical tags; the
  time line under each tells them apart.
- Small things: while a restore panel is open, that row's "So sánh" link jumps from the right edge to
  just after the tag (`ml-auto` sat on the hidden button) (`<shots>/07a-restore-dry-run.png`). After
  a restore, "Khôi phục bản này" is still offered on version 1, which is now identical to the current
  design; a click is refused with `revision_is_current`. This is the known Task 9 minor.
- In Chromium a file input is exposed with role `button`. A script clicking "the first button" in the
  replace panel hits the file chooser, not "Xem trước". This is a test-scripting note, not a UI bug.

## Clean-up

- Server on 3300 stopped by PID. The seed API key was revoked (`revokedAt` set). The test user and the
  "[e2e] Design history 2026-11-15" project were kept for inspection.
- `apps/web/.next/dev` (the stale cache) was removed; the next `next dev` rebuilds it.
- `~/php/kit-trials/iter-new/.screen-spec.json` was left pointing at 3300 and the new project. The
  original is in the scratchpad backup.

## Rulings and follow-up (92fc356)

The controller ruled on findings 2 to 4 and the fixes landed in 92fc356. They were verified by unit and
route tests only (approval, replace-summary, replace and restore routes, i18n), not re-checked in the
browser.

- **Finding 2 (restore of the approved version shows "changed"):** "changed since approval" now compares
  content (imageHash, width, height, pool, the same comparison record.ts uses), not revision ids.
  Restoring the approved version clears the banner and the readiness count. Spec section 2 amended.
- **Finding 3 (uncomparable line blames an old design):** the copy now reads "N element không có
  data-spec-id nên chỉ so được bằng ảnh" (en, ja equivalents). Spec section 4 amended.
- **Finding 4 (restore does not bring a demoted anchor back):** rule B stays (anchors are never
  auto-confirmed). The replace and restore routes, dry runs included, now return `pendingReview`, the
  count of anchors on the touched designs still suggested or stale. The panel says "nothing needs
  review" only when it is 0, else "N mục vẫn chờ xác nhận neo".
