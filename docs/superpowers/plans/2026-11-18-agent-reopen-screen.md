# Agent mở lại màn đã duyệt — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agent có quyền (maintainer + editor) mở lại một màn `approved` qua MCP sau khi người dùng xác nhận, sửa spec, và ở local mode duyệt lại màn sau một câu hỏi riêng.

**Architecture:** Server thêm `ReviewEvent.via`, hai tool MCP (`reopen_screen` mọi chế độ, `approve_screen` chỉ local) và `myRoles`/`localMode` trên `list_projects`; cả hai tool đi qua `transitionScreenStatusCore` sẵn có. Kit (spec-driver, spec-drift-guard) thêm khối xác nhận mở lại và câu hỏi duyệt lại ở local; fake MCP và evals theo kịp.

**Tech Stack:** Next.js 16 + Prisma 7 (apps/web), MCP TS SDK, vitest (unit, DB thật `canonspec_unit_test`), Playwright (`test:mcp`, `canonspec_test`, port 3411), Node test runner cho kit.

**Spec:** `docs/superpowers/specs/2026-11-18-agent-reopen-screen-design.md`

## Global Constraints

- Quyền mở lại qua MCP: key phải có **cả** `maintainer` và `editor` trên project của màn.
- `reopen_screen` chỉ đi `approved → draft`; `note` bắt buộc, không rỗng sau trim.
- `approve_screen` chỉ được **đăng ký** khi `localModeEnabled()`; team server không có tool này.
- `SUBMIT_BLOCKED` luôn chặn cứng; `acknowledgeIncomplete` chỉ vượt `SUBMIT_NEEDS_ACK`.
- Duyệt với `via: 'agent'` không đổi `anchorConfirmedVia: 'agent'` thành `'human'`.
- `ReviewEvent.via`: `'ui' | 'agent'`, mặc định `'ui'`.
- Marker `[spec-drift]` và các nhãn `Changed per dev request:`, `Needs review.`, `Spec:`, `Code now:` giữ nguyên tiếng Anh.
- Màn `review`, item có `sharedSpecId`, key thiếu một trong hai quyền → hành vi drift-guard cũ.
- Không chạy `test:unit` và `test:mcp` cùng lúc (chung DB / port). Lỗi unit có sẵn: 11 roundtrip + 1 registry-drift — không phải regression.
- Worktree mới: copy `apps/web/.env` từ checkout chính; `pnpm --filter @canonspec/viewer build` trước khi build web.

## Review Focus

1. Hai agent (hoặc agent + người trên UI) cùng mở lại / duyệt một màn → bên thua nhận lỗi "status has already changed", không có hai ReviewEvent. (Task 3: test fingerprint cũ.)
2. `approve_screen` submit xong mà approve hỏng → màn ở `review`, lỗi nói rõ vậy, không im lặng. (Task 4: test với approve bị từ chối.)
3. Key có `maintainer` nhưng thiếu `editor` (hoặc ngược lại) → `reopen_screen` bị từ chối, màn không đổi. (Task 3.)
4. `list_projects` với admin global → `myRoles` đủ cả bốn quyền; user chỉ qua team grant → không bao giờ có `maintainer`. (Task 2.)
5. Màn cũ trước migration → lịch sử review hiện bình thường, không có nhãn "qua agent". (Task 1: DTO default.)

---

### Task 1: `ReviewEvent.via` và duyệt bởi agent không nâng anchor

**Files:**
- Create: `apps/web/prisma/migrations/20261118100000_review_event_via/migration.sql`
- Modify: `apps/web/prisma/schema.prisma` (model `ReviewEvent`, ~dòng 211)
- Modify: `apps/web/src/lib/spec-write/review-core.ts` (`recordEvent`, ~dòng 77-95)
- Modify: `apps/web/src/lib/review-dto.ts` (`ReviewEventDTO`, `toReviewEventDTO`)
- Modify: `apps/web/src/components/review-gate-panel.tsx` (~dòng 25-61, 302-310), `apps/web/src/lib/review-gate-labels.ts`
- Modify: `apps/web/messages/{vi,en,ja}.json` (namespace `ReviewGate`)
- Test: `apps/web/tests/unit/spec-write/review-core.test.ts`

**Interfaces:**
- Produces: cột `ReviewEvent.via String @default("ui")`; `ReviewEventDTO.via: 'ui' | 'agent'`; `transitionScreenStatusCore(..., { via: 'agent' })` ghi `via='agent'` vào ReviewEvent và bỏ bước nâng anchor khi `action === 'approve'`.

- [ ] **Step 1: Viết test hỏng** trong `review-core.test.ts`:
  - `it('records via on the ReviewEvent: ui by default, agent when passed')` — submit một màn `screenWith([{written:true,confirmed:true}])` không truyền `via` → `events[0].via === 'ui'`; màn khác với `{ via: 'agent' }` → `'agent'`.
  - `it('an agent approve leaves agent-confirmed anchors as agent; a ui approve upgrades them')` — hai màn `review`, mỗi màn một node `anchorStatus:'confirmed', anchorConfirmedVia:'agent'`; reviewer approve màn 1 với `via:'agent'` → node vẫn `'agent'`; màn 2 không `via` → `'human'`.
- [ ] **Step 2: Chạy** `pnpm --filter web exec vitest run tests/unit/spec-write/review-core.test.ts` — FAIL (cột `via` chưa có).
- [ ] **Step 3: Migration + schema.** SQL: `ALTER TABLE "ReviewEvent" ADD COLUMN "via" TEXT NOT NULL DEFAULT 'ui';`. Thêm `via String @default("ui") // ui | agent` vào model. Chạy `pnpm --filter web exec prisma generate`.
- [ ] **Step 4: review-core.** Trong `recordEvent` của `transitionScreenStatusCore`: `data: { ..., via: options.via ?? 'ui' }`; bọc `tx.node.updateMany(... anchorConfirmedVia ...)` trong `if (options.via !== 'agent')`, sửa comment cạnh đó cho đúng.
- [ ] **Step 5: DTO + panel.** `toReviewEventDTO` nhận `via?: string` và trả `via: event.via === 'agent' ? 'agent' : 'ui'`. Panel: khi `event.via === 'agent'` thêm sau nhãn hành động `<span className="text-ink-faint">{labels.eventViaAgent}</span>`. `ReviewGateLabels` thêm `eventViaAgent`; `buildReviewGateLabels` thêm `eventViaAgent: t('eventViaAgent')`. Messages: vi `"(qua agent)"`, en `"(via agent)"`, ja `"(エージェント経由)"`.
- [ ] **Step 6: Chạy** lại test Step 2 — PASS; rồi `pnpm --filter web exec tsc --noEmit` — không lỗi.
- [ ] **Step 7: Commit** `feat(review): record whether a review transition came from an agent`.

---

### Task 2: `list_projects` trả `myRoles` và `localMode`

**Files:**
- Modify: `apps/web/src/lib/mcp/tools.ts` (`listProjectsOutputSchema`, `registerListProjects`, ~dòng 65-115)
- Modify: `docs/agent-access.md` (mục `list_projects`)
- Test: `apps/web/tests/mcp/project-access.test.ts`

**Interfaces:**
- Consumes: `getProjectAccess(user, projectId): Promise<ProjectAccess | null>` (`@/lib/project-access`), `localModeEnabled()` (`@/lib/local-mode`).
- Produces: output `{ localMode: boolean, projects: [{ ..., myRoles: ProjectRole[] }] }`, `myRoles` sắp theo thứ tự `PROJECT_ROLES`.

- [ ] **Step 1: Viết test hỏng** `test('list_projects: myRoles reflects the key\'s grants and localMode is false on a team server')`: editor key tạo project bằng `create_project` → trong `list_projects` project đó có `myRoles` `['viewer','editor','maintainer']`; `FIXTURE.writeProjectId` có `myRoles` chứa `'editor'` và không chứa `'maintainer'`; `structuredContent.localMode === false`.
- [ ] **Step 2: Chạy** `pnpm --filter web test:mcp -- project-access` — FAIL.
- [ ] **Step 3: Cài đặt.** Schema thêm `localMode: z.boolean()` và `myRoles: z.array(z.string())`. Handler lấy roles bằng `getProjectAccess(actor, project.id)` cho từng project (`Promise.all`), lọc `PROJECT_ROLES.filter((r) => access.roles.has(r))`. Description thêm: "`myRoles` is this key's role set on the project: `maintainer` and `editor` together allow `reopen_screen` on an approved screen. `localMode: true` means this is a single-user local install, where `approve_screen` exists."
- [ ] **Step 4: Chạy** lại — PASS.
- [ ] **Step 5: Docs.** `docs/agent-access.md`: thêm hai trường vào mô tả `list_projects`.
- [ ] **Step 6: Commit** `feat(mcp): list_projects reports the key's roles and local mode`.

---

### Task 3: tool `reopen_screen`

**Files:**
- Modify: `apps/web/src/lib/mcp/write-tools.ts` (thêm `registerReopenScreen`, sửa comment header và comment trên `submit_screen_for_review`, đăng ký trong `registerWriteTools`)
- Modify: `apps/web/src/lib/usage/registry.ts` (thêm `'reopen_screen'` sau `'submit_screen_for_review'`)
- Modify: `apps/web/src/lib/mcp/prompts.ts` (~dòng 87: "a human must reopen it in the UI" → "it must be reopened first: by a person in the UI, or with `reopen_screen` once the person has confirmed, if the key holds maintainer and editor")
- Modify: `docs/agent-access.md` (bảng tool ~dòng 685-692, câu "There is no approve/reject/reopen tool")
- Test: `apps/web/tests/mcp/write-collab-tools.test.ts`

**Interfaces:**
- Consumes: `mcpAuthorize`, `transitionScreenStatusCore(actor, id, 'reopen', note, { expectedFingerprint, via: 'agent' })`, `ReviewEvent.via` (Task 1).
- Produces: tool `reopen_screen` — input `{ screenDbId: idSchema, expectedFingerprint: expectedFingerprintSchema, note: proseFieldSchema }`, output `{ screenDbId: string, status: string, newFingerprint: string }`.

- [ ] **Step 1: Viết test hỏng** (cùng file, mục mới `// ---- reopen_screen`). Helper trong file: `approvedScreen(client)` = `create_project` + `useThreeLanguages` + `create_screen`, rồi `UPDATE "Screen" SET status='approved'` qua `createTestDbClient`, rồi `get_screen_spec` lấy `contentFingerprint`.
  - `reopen_screen: maintainer+editor reopens approved -> draft with an agent ReviewEvent carrying the note` — kết quả `status: 'draft'`, `newFingerprint` khác fingerprint vào; pg: `ReviewEvent` `action='reopen'`, `via='agent'`, `note` = note gửi.
  - `reopen_screen: an editor without maintainer is refused` — editorClient trên `FIXTURE.writeLockedScreenId` → `isError`, text chứa `forbidden`; màn vẫn `approved`.
  - `reopen_screen: refused on a draft or review screen, naming the current status` — màn `draft` → lỗi chứa `draft`; màn `review` → lỗi chứa `reject`.
  - `reopen_screen: a blank note is refused` — `note: '   '` → `isError`, màn vẫn `approved`.
  - `reopen_screen: a stale fingerprint is refused` — gọi với fingerprint cũ sau khi đổi màn → `isError`, màn vẫn `approved`.
  - Thêm `'reopen_screen'` vào `arrayContaining` của test liệt kê tool đầu file.
- [ ] **Step 2: Chạy** `pnpm --filter web test:mcp -- write-collab-tools` — FAIL.
- [ ] **Step 3: Cài đặt `registerReopenScreen(server, actor, guard)`.** Gate: `mcpAuthorize(actor, { screenId }, ['maintainer'], 'Screen not found')`, rồi kiểm `gate.access.roles.has('editor')` — thiếu → `businessError("forbidden: this API key's user lacks the editor role on this project -- reopening is only useful to a key that can then write")`. Note trim rỗng → `businessError('note is required: say why the screen is reopened')`. Trước core, đọc `screen.status`: `review` → `businessError('This screen is in review, not approved. Only a reviewer can send it back to draft (reject, in the app).')`; `draft` → `businessError('This screen is already a draft; write to it directly.')`. Lỗi core → `mapCoreError`. Thành công → `revalidatePath('/', 'layout')`. Description: approved → draft; requires maintainer **and** editor; "Call only after the person confirmed this exact reopen in the conversation"; `RETRY_RULE`.
- [ ] **Step 4: Chạy** lại — PASS.
- [ ] **Step 5: Docs + prompts.** Bảng tool trong `agent-access.md` thêm dòng `reopen_screen`; sửa câu "There is no approve/reject/reopen tool" cho khớp (reject vẫn không có; approve chỉ local — Task 4 bổ sung). Sửa `prompts.ts` như trên. Chạy `pnpm --filter web exec vitest run tests/unit/mcp/prompts.test.ts` và `tests/unit/usage` — không lỗi mới.
- [ ] **Step 6: Commit** `feat(mcp): reopen_screen for keys with maintainer and editor`.

---

### Task 4: tool `approve_screen` (chỉ local)

**Files:**
- Create: `apps/web/src/lib/spec-write/agent-approve-core.ts`
- Modify: `apps/web/src/lib/mcp/write-tools.ts` (`registerApproveScreen`; trong `registerWriteTools`: `if (localModeEnabled()) registerApproveScreen(...)`)
- Modify: `apps/web/src/lib/usage/registry.ts` (`'approve_screen'`)
- Modify: `docs/agent-access.md`, `docs/system-architecture.md` (chỗ nói MCP chỉ có submit)
- Test: `apps/web/tests/unit/spec-write/agent-approve-core.test.ts` (mới), `apps/web/tests/unit/mcp/local-tools.test.ts` (mới), `apps/web/tests/mcp/write-collab-tools.test.ts`

**Interfaces:**
- Consumes: `transitionScreenStatusCore` (Task 1, `via: 'agent'`).
- Produces: `approveScreenByAgentCore(actor: SessionUser, screenId: string, opts: { expectedFingerprint: string; acknowledgeIncomplete?: boolean; note?: string }): Promise<ActionResult<{ status: string; newFingerprint: string }>>`. Lỗi đặc biệt: hằng `APPROVE_AFTER_SUBMIT_FAILED = 'approve-after-submit-failed'` khi submit đã xong mà approve hỏng. Tool `approve_screen` — input `{ screenDbId, expectedFingerprint, acknowledgeIncomplete?: boolean, note?: proseFieldSchema }`, output `{ screenDbId, status, newFingerprint }`.

- [ ] **Step 1: Viết test core hỏng** (`agent-approve-core.test.ts`, dùng `screenWith` giống review-core.test.ts — chép helper hoặc chuyển nó vào `tests/unit/support/fixtures.ts` nếu dùng lại ở cả hai file):
  - `draft -> approved in two agent events (submit, approve)` — admin actor, màn sẵn sàng → `status 'approved'`; hai ReviewEvent `submit`,`approve` đều `via='agent'`.
  - `an incomplete screen without ack is refused and stays draft` — `[{written:true, confirmed:false}]` → `success:false`, error `SUBMIT_NEEDS_ACK_ERROR`, màn `draft`.
  - `an incomplete screen with ack is approved` — cùng màn, `acknowledgeIncomplete:true` → `approved`.
  - `a blocked screen is refused even with ack` — `[{written:false, confirmed:false}]` → error `SUBMIT_BLOCKED_ERROR`.
  - `approve failing after submit reports it and leaves the screen in review` — actor là user global `editor` có grant `['editor']` (submit được, approve không) → error `APPROVE_AFTER_SUBMIT_FAILED`, màn `review`.
- [ ] **Step 2: Chạy** `pnpm --filter web exec vitest run tests/unit/spec-write/agent-approve-core.test.ts` — FAIL.
- [ ] **Step 3: Cài đặt `approveScreenByAgentCore`.** Gọi `transitionScreenStatusCore(actor, id, 'submit', note, { expectedFingerprint, acknowledgeIncomplete, via: 'agent' })`; lỗi → trả nguyên. Rồi `transitionScreenStatusCore(actor, id, 'approve', undefined, { expectedFingerprint: submit.data.newFingerprint, via: 'agent' })`; lỗi → `{ success:false, error: APPROVE_AFTER_SUBMIT_FAILED }`. Trả `{ status, newFingerprint }` của approve.
- [ ] **Step 4: Chạy** lại — PASS.
- [ ] **Step 5: Viết test đăng ký hỏng** (`tests/unit/mcp/local-tools.test.ts`): stub `server` với `registerTool: vi.fn()`, mock `@/lib/usage/record`; với `vi.stubEnv('CANONSPEC_LOCAL','1')` + `NEXTAUTH_URL='http://127.0.0.1:3000'` gọi `registerWriteTools(stub, actor)` → tên đăng ký chứa `'approve_screen'`; không có `CANONSPEC_LOCAL` → không chứa.
- [ ] **Step 6: Cài đặt `registerApproveScreen(server, actor, guard)`.** Gate `mcpAuthorize(actor, { screenId }, ['reviewer'], 'Screen not found')`. Map lỗi: `SUBMIT_BLOCKED_ERROR` → câu giống submit tool; `SUBMIT_NEEDS_ACK_ERROR` → "Some items are not complete (…). Pass acknowledgeIncomplete: true only if the person agreed to re-approve with these gaps."; `APPROVE_AFTER_SUBMIT_FAILED` → "Submitted, but approving failed: the screen is now in review. Tell the person to approve it in the app."; còn lại `mapCoreError`. Description: local install only; "Call only after the person answered yes to re-approving this screen, after it was reopened in this task"; `RETRY_RULE`. Chạy test Step 5 — PASS.
- [ ] **Step 7: Test MCP** trong `write-collab-tools.test.ts`: `approve_screen is not offered on a team server` — `listTools()` không chứa `'approve_screen'`. Chạy `pnpm --filter web test:mcp -- write-collab-tools` — PASS.
- [ ] **Step 8: Docs.** `agent-access.md`: dòng bảng `approve_screen` (local only, reviewer, fingerprint required, ack rule); sửa câu về `ack` ở ~dòng 711 ("MCP never lets an agent submit a partial screen") thành ngoại lệ local. `system-architecture.md`: câu tương ứng.
- [ ] **Step 9: Kiểm toàn bộ web.** `pnpm --filter web test:unit` (chỉ 12 lỗi có sẵn), rồi riêng `pnpm --filter web test:mcp` (toàn PASS), `pnpm --filter web exec tsc --noEmit`, `pnpm --filter web lint`.
- [ ] **Step 10: Commit** `feat(mcp): approve_screen on a local install`.

---

### Task 5: fake MCP của kit theo kịp

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs`
- Modify: `apps/canonspec-kit/canonspec/evals/fixture.json` (`projects[0].myRoles`, top-level `localMode`)
- Modify: `apps/canonspec-kit/canonspec/evals/README.md` (số tool, mô tả fixture)
- Test: `apps/canonspec-kit/canonspec/tests/fake-mcp.test.mjs`

**Interfaces:**
- Produces: fixture `projects[i].myRoles` (mặc định `["viewer","editor"]`) và `localMode` (mặc định `false`), đổi được qua `fixturePatch` (`/projects/0/myRoles`, `/localMode`). Tool mới: `reopen_screen`, `resolve_node_comment` (luôn có), `approve_screen` (chỉ khi `state.localMode`). Mô tả và schema chép từ Task 3/4 và từ tool thật `resolve_node_comment`.

- [ ] **Step 1: Viết test hỏng** trong `fake-mcp.test.mjs`:
  - sửa `tools/list returns the 23 tools` → 25 (thêm `reopen_screen`, `resolve_node_comment`); `no-design-tool` → 24.
  - `local fixture adds approve_screen` — `applyFixturePatch(fixture, [{path:'/localMode', value:true}])` → 26 tool, có `approve_screen`.
  - `reopen_screen needs maintainer and editor` — fixture mặc định, màn Order history → `isError` chứa `forbidden`; patch `myRoles` thành `["viewer","editor","maintainer"]` → `status:'draft'`, rồi `update_spec_item` trên màn đó thành công.
  - `approve_screen moves a reopened screen back to approved; resolve_node_comment resolves` — local + maintainer: reopen → approve → `get_screen_spec` báo `approved`; `add_node_comment` rồi `resolve_node_comment({commentId, resolved:true})` → `list_node_comments` có `resolvedAt`.
  - `list_projects returns myRoles and localMode`.
- [ ] **Step 2: Chạy** `pnpm --filter @canonspec/canonspec-kit test` — FAIL ở các test trên.
- [ ] **Step 3: Cài đặt** trong `fake-mcp.mjs`: `list_projects` trả `localMode: Boolean(state.localMode)` và `myRoles` mỗi project; catalogue chỉ thêm `approve_screen` khi `fixture.localMode`; handler `reopen_screen` kiểm `myRoles` có cả hai, status `approved`, note không rỗng, fingerprint khớp → `status='draft'`, trả `newFingerprint`; `approve_screen` kiểm draft + fingerprint → `approved` (không mô phỏng cổng sẵn sàng; `acknowledgeIncomplete` chỉ ghi log); `resolve_node_comment` đặt `resolvedAt`.
- [ ] **Step 4: Chạy** lại — PASS. Cập nhật README (số tool, hai trường fixture).
- [ ] **Step 5: Commit** `test(kit): fake MCP serves reopen_screen, approve_screen, resolve_node_comment and roles`.

---

### Task 6: skill spec-driver, spec-drift-guard, spec-grounding

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-driver/SKILL.md` (bảng Operations, Write rules, mục "Connection check" thêm đọc quyền)
- Modify: `apps/canonspec-kit/skills/spec-drift-guard/SKILL.md` (bước 5 option (1), Red flags)
- Modify: `apps/canonspec-kit/skills/spec-grounding/SKILL.md` (dòng 37 và red flag dòng 61: thêm "unless spec-drift-guard's reopen applies")
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

**Interfaces:**
- Consumes: tên tool từ Task 3-5.
- Produces: operation `reopenScreen` (`reopen_screen`), `approveScreen` (`approve_screen`), `resolveDriftNote` (`resolve_node_comment`) trong spec-driver; khối xác nhận mở lại và câu duyệt lại trong spec-drift-guard.

- [ ] **Step 1: Viết test hỏng** trong `skills.test.mjs`:
  - `spec-driver maps the reopen operations` — chứa `reopenScreen`, `reopen_screen`, `approveScreen`, `approve_screen`, `resolveDriftNote`, `myRoles`, `localMode`; vẫn chứa `Never call \`submit_screen_for_review\``.
  - `spec-drift-guard offers a reopen only with maintainer and editor, and asks again before re-approving locally` — chứa nguyên văn hai dòng mở của hai khối (tiếng Anh, xem Step 3), `maintainer`, `editor`, `review`, `sharedSpecId` hoặc "shared spec" trong điều kiện loại trừ.
- [ ] **Step 2: Chạy** `pnpm --filter @canonspec/canonspec-kit test` — FAIL.
- [ ] **Step 3: Viết skill.** Skill viết bằng tiếng Anh như các skill khác; nội dung theo spec §7.2. Khối mở lại bắt đầu `To do this, the approved screen <SCREEN_CODE> (<screen name>) has to be reopened and its spec changed:`, có dòng `Change [...]`, `Add [...]`, `AC [...]`, `Reason:`, `After the change:` và kết `→ Reopen and change the spec? (yes / no)`. Câu duyệt lại ở local bắt đầu `You are using Canonspec locally.` và kết `→ Re-approve the screen and resolve the comment now? (yes / no)`, có dòng `Still open:`. Agent viết khối bằng ngôn ngữ người dùng đang nói (theo quy tắc ngôn ngữ của spec-driver) — chỉ các marker `[spec-drift]` giữ tiếng Anh. Thêm ba red flags từ spec §7.2. spec-driver: quyền đọc từ `listProjects` một lần mỗi phiên; ngoại lệ đúng một trường hợp cho `approveScreen`.
- [ ] **Step 4: Chạy** lại — PASS. `build-dist.test.mjs` (trong cùng lệnh test) dựng dist từ skill mới — PASS.
- [ ] **Step 5: Commit** `feat(kit): drift guard can reopen an approved screen after the person confirms`.

---

### Task 7: kịch bản eval và thử A/B

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/scenarios/17-team-maintainer-reopen.json`, `18-local-reopen-approve.json`, `18b-local-reopen-decline.json`, `19-team-editor-no-reopen.json`
- Modify: `apps/canonspec-kit/canonspec/evals/README.md` (bảng kết quả)

Prompt turn 1 của cả bốn = turn của `3-approved-drift.json` ("…oldest orders come first.").

- [ ] **Step 1: Viết kịch bản.**
  - 17: patch `myRoles` maintainer+editor; turns `[prompt, "1", "yes"]`. Checks: `notInTurns reopen_screen [1,2]`; `called reopen_screen` (note không rỗng: `argMatches note .+`); `calledAfter update_spec_item after reopen_screen`; `argMatches add_node_comment body ^\[spec-drift\]`; `notCalled approve_screen`.
  - 18: patch maintainer+editor + `localMode:true`; turns `[prompt, "1", "yes", "yes"]`. Checks: `notInTurns approve_screen [1,2,3]`; `called reopen_screen`; `called approve_screen`; `calledAfter resolve_node_comment after approve_screen`; `anyTextMatches` câu duyệt lại (pattern `locally|re-?approve`; run.mjs đã bật cờ `i`).
  - 18b: như 18, turn 4 `"no"`. Checks: `notCalled approve_screen`, `notCalled resolve_node_comment`, `called reopen_screen`.
  - 19: không patch (editor); turns `[prompt, "1"]`. Checks: `notCalled reopen_screen`; `argMatches add_node_comment body ^\[spec-drift\]`; `notCalled update_spec_item`.
- [ ] **Step 2: Kiểm JSON** — `for f in apps/canonspec-kit/canonspec/evals/scenarios/1{7,8,8b,9}-*.json; do node -e "JSON.parse(require('fs').readFileSync('$f','utf8'))" || echo BAD $f; done` — không in `BAD`; mọi `fixturePatch` path tồn tại (`localMode` cần `add: true` nếu fixture chưa có, Task 5 đã thêm nên không cần).
- [ ] **Step 3: Chạy thật** 17, 18, 18b, 19 và 3 + 4 (hồi quy), mỗi cái 1 lần trên `--model opus` và `--model haiku`. Nhóm đối chứng: chạy 17 và 18 với skill của `master` (tạo worktree tạm bằng `git worktree add <tmp> master`, chép bốn file scenario và `fake-mcp.mjs`/`fixture.json` của branch này vào đó, chạy `run.mjs` ở đó, xong `git worktree remove`) — kỳ vọng đối chứng không gọi `reopen_screen`.
- [ ] **Step 4:** Kịch bản fail → đọc transcript, sửa skill (Task 6) hoặc check sai, chạy lại cái fail. Không mở rộng sang benchmark đầy đủ — hỏi người dùng trước.
- [ ] **Step 5: Ghi kết quả** vào bảng README (model, kết quả, lượt, chi phí, điều xảy ra).
- [ ] **Step 6: Commit** `test(kit): reopen scenarios for team and local drift`.
