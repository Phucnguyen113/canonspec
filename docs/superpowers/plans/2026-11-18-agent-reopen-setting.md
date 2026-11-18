# Cài đặt "cho agent mở lại màn" — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chủ project quyết định agent có được mở lại màn đã duyệt hay không (team mặc định tắt, local luôn bật).

**Architecture:** Cột `Project.allowAgentReopen` + một hàm giá trị hiệu lực dùng chung; `reopen_screen` và `list_projects` đọc nó, `list_projects` trả thêm `settingsUrl`; trang cài đặt project có ô bật/tắt (anchor `#agent-reopen`); skill setup team hỏi người dùng rồi đưa link, drift-guard chỉ đề xuất mở lại khi cờ bật. Agent không bao giờ tự bật cờ.

**Tech Stack:** Next.js 16 + Prisma 7 (apps/web), vitest (DB `canonspec_unit_test`), Playwright `test:mcp` (`canonspec_test`, port 3411), Node test runner cho kit.

**Spec:** `docs/superpowers/specs/2026-11-18-agent-reopen-setting-design.md` (tiếp nối `2026-11-18-agent-reopen-screen-design.md` §9)

## Global Constraints

- Tên cột: `Project.allowAgentReopen Boolean @default(false)`; migration đặt `false` cho mọi project đã có.
- Giá trị hiệu lực: `localModeEnabled() || project.allowAgentReopen`, chỉ tính ở một hàm.
- Đổi cờ: quyền `maintainer`, chỉ qua UI web; ở local mode action từ chối. **Không có tool MCP nào đổi cờ.**
- `settingsUrl` = `<appUrlBase>/<locale>/projects/<id>/settings?tab=agents#agent-reopen`, `locale` = `pickUrlLocale(project.primaryLanguage, routing.defaultLocale)` (dựng như các `url` khác trong `apps/web/src/lib/mcp/tools.ts`, dùng `appUrlBase()`). `?tab=agents` mở tab chứa ô (trang mặc định mở `members`; query không mất khi qua trang đăng nhập). Chỉ trả khi `myRoles` có `maintainer`. (Sửa ở review cuối: bản đầu thiếu `?tab=agents`, luôn dùng `defaultLocale`, trả cho mọi key.)
- Câu từ chối của `reopen_screen` khi tắt (nguyên văn): `This project does not let agents reopen approved screens. A maintainer can turn it on in the project settings, or reopen the screen in the app.`
- Dòng trạng thái `get_screen_spec` (nguyên văn): `- Status: approved — read-only; ask the person before reopening it`.
- Câu khoá flow/tổng quan agent nhận qua MCP, `NARRATIVE_LOCKED_MCP_MESSAGE` (nguyên văn): `This is approved -- a person must reopen it in the app to make changes.` App giữ `NARRATIVE_LOCKED_MESSAGE` = `This is approved -- reopen it to make changes.` (sửa ở review cuối: bản đầu đổi luôn câu của app).
- Không chạy `test:unit` và `test:mcp` cùng lúc. Lỗi unit có sẵn: `tests/unit/usage/registry-drift.test.ts` (1).

## Review Focus

1. Project tạo **sau** migration trên team server → cờ tắt (default cột), không chỉ project cũ. (Task 1: test tạo project mới.)
2. Local mode với cột `false` → `reopen_screen` vẫn chạy, `list_projects` báo `true`. (Task 1: test hàm hiệu lực với env stub; Task 3: fake local + cờ tắt.)
3. Editor (không maintainer) gọi `updateAgentReopen` → bị từ chối, cờ không đổi. (Task 1.)
4. Cờ tắt nhưng màn đang `review`/`draft` → vẫn trả câu "tắt" trước (thứ tự kiểm: quyền → cờ → trạng thái), để agent không đi nhánh sai. (Task 2.)
5. Kit: key đủ quyền nhưng cờ tắt → không khối mở lại, có dòng hướng dẫn bật. (Task 4: kịch bản 20.)

---

### Task 1: Cột, hàm hiệu lực, action và ô trong trang cài đặt

**Files:**
- Create: `apps/web/prisma/migrations/20261118120000_agent_reopen_setting/migration.sql`
- Create: `apps/web/src/lib/agent-reopen.ts`
- Modify: `apps/web/prisma/schema.prisma` (model `Project`, cạnh `allowAgentAnchorConfirm` ~dòng 39)
- Modify: `apps/web/src/lib/actions/project-settings.ts` (thêm `updateAgentReopen` sau `updateAgentAnchorConfirm`)
- Modify: `apps/web/src/components/project-agent-settings.tsx` (khối ô mới có `id="agent-reopen"`), `apps/web/src/app/[locale]/projects/[projectId]/settings/page.tsx` (~dòng 56, 142)
- Modify: `apps/web/messages/{vi,en,ja}.json` (namespace `ProjectSettingsPage`), `apps/web/src/lib/usage/registry.ts` (`'updateAgentReopen'`)
- Test: `apps/web/tests/unit/actions/project-settings.test.ts`, `apps/web/tests/unit/agent-reopen.test.ts` (mới)

**Interfaces:**
- Produces: `effectiveAllowAgentReopen(project: { allowAgentReopen: boolean }, env?: Record<string, string | undefined>): boolean` trong `@/lib/agent-reopen` (gọi `localModeEnabled(env)` từ `@/lib/local-mode-core`). `updateAgentReopen(projectId: string, allow: boolean): Promise<ActionResult<{ allowAgentReopen: boolean }>>`.

- [ ] **Step 1: Test hỏng.**
  - `agent-reopen.test.ts`: `effectiveAllowAgentReopen({allowAgentReopen:false}, {})` → `false`; `({allowAgentReopen:true}, {})` → `true`; `({allowAgentReopen:false}, {CANONSPEC_LOCAL:'1', NEXTAUTH_URL:'http://127.0.0.1:3000'})` → `true`.
  - `project-settings.test.ts` (theo mẫu test `updateAgentAnchorConfirm` ~dòng 180-206): `createTestProject()` → `allowAgentReopen === false`; maintainer bật rồi tắt → DB đổi theo; editor không maintainer → `success:false`, DB không đổi; với `vi.stubEnv` local → `success:false`.
- [ ] **Step 2: Chạy** `pnpm --filter web exec vitest run tests/unit/agent-reopen.test.ts tests/unit/actions/project-settings.test.ts` — FAIL.
- [ ] **Step 3: Migration + schema.** SQL: `ALTER TABLE "Project" ADD COLUMN "allowAgentReopen" BOOLEAN NOT NULL DEFAULT false;`. Schema: `allowAgentReopen Boolean @default(false)`. `pnpm --filter web exec prisma generate`.
- [ ] **Step 4: `agent-reopen.ts` + `updateAgentReopen`.** Action chép khung `updateAgentAnchorConfirm`; thêm kiểm `localModeEnabled()` → `{ success:false, error:'Agents can always reopen screens on a local install.' }`.
- [ ] **Step 5: UI.** `ProjectAgentSettings` nhận thêm `reopen: { initial: boolean; local: boolean }`, thêm một ô theo đúng mẫu ô hiện có (bật/tắt lạc quan, toast). `local` → ô đã tích, `disabled`, chú thích local. Trang settings chọn thêm `allowAgentReopen`, truyền `effectiveAllowAgentReopen(project)` và `localModeEnabled()`. Messages: `agentReopenLabel`, `agentReopenHint`, `agentReopenLocalHint`, `agentReopenSaved` ba ngôn ngữ (vi: nhãn "Cho agent mở lại màn đã duyệt", gợi ý "Agent chỉ mở lại sau khi người dùng xác nhận trong hội thoại; ai viết comment cũng có thể yêu cầu agent làm việc này.", local "Luôn bật khi dùng Canonspec một mình trên máy này.").
- [ ] **Step 6: Chạy** lại test Step 2 — PASS; `pnpm --filter web exec tsc --noEmit` sạch.
- [ ] **Step 7: Commit** `feat(settings): project switch for agents reopening approved screens`.

---

### Task 2: `reopen_screen`, `list_projects` và hai câu "reopen"

**Files:**
- Modify: `apps/web/src/lib/mcp/write-tools.ts` (`registerReopenScreen` ~dòng 1007-1040, mô tả tool)
- Modify: `apps/web/src/lib/mcp/tools.ts` (`listProjectsOutputSchema` ~dòng 65-80, handler ~dòng 100-115, mô tả)
- Modify: `packages/shared/render-agent-spec.ts:486`, `packages/shared/__tests__/render-agent-spec.test.ts:292`
- Modify: `apps/web/src/lib/spec-write/narrative-lock.ts:9` (+ test nào khớp chuỗi cũ: grep `reopen it to make changes`)
- Modify: `docs/agent-access.md` (bảng tool `reopen_screen`, mục `list_projects`, Safety model)
- Test: `apps/web/tests/mcp/write-collab-tools.test.ts`, `apps/web/tests/mcp/project-access.test.ts`

**Interfaces:**
- Consumes: `effectiveAllowAgentReopen` (Task 1).
- Produces: `list_projects` mỗi project thêm `allowAgentReopen: boolean` (giá trị hiệu lực) và `settingsUrl?: string` (chỉ khi key có `maintainer`).

- [ ] **Step 1: Test hỏng.**
  - `write-collab-tools.test.ts`: helper `approvedScreen` bật cờ bằng pg (`UPDATE "Project" SET "allowAgentReopen"=true`) cho các test reopen hiện có. Test mới `reopen_screen: refused while the project switch is off, before the status check` — project tắt cờ, màn `approved` → lỗi chứa `does not let agents reopen`, màn vẫn `approved`; màn `review` trên project tắt → vẫn câu "does not let agents reopen".
  - `project-access.test.ts`: `list_projects` trả `allowAgentReopen === false` cho project mới; sau pg UPDATE → `true`; `settingsUrl` = `TEST_BASE_URL` + `/vi/projects/<id>/settings?tab=agents#agent-reopen` (project mới có `primaryLanguage` `vi`); project fixture chỉ có `editor` không có `settingsUrl`.
  - `render-agent-spec.test.ts`: đổi chuỗi mong đợi sang dòng mới.
- [ ] **Step 2: Chạy** `cd apps/web && pnpm test:mcp write-collab-tools project-access` và `pnpm --filter @canonspec/shared test` — FAIL.
- [ ] **Step 3: Cài đặt.** `reopen_screen`: sau kiểm editor, đọc `project.allowAgentReopen` của màn, `!effectiveAllowAgentReopen(...)` → câu từ chối nguyên văn (Global Constraints). Mô tả tool thêm: "Refused unless the project allows agents to reopen (list_projects `allowAgentReopen`)." `list_projects`: thêm hai field, mô tả: "`allowAgentReopen`: whether this project lets agents reopen approved screens; always true on a local install. Only a person turns it on, in the app at `settingsUrl` — no tool changes it." Đổi hai chuỗi theo Global Constraints.
- [ ] **Step 4: Chạy** lại — PASS. Rồi riêng (không song song) `pnpm --filter web test:unit` (chỉ registry-drift), `cd apps/web && pnpm test:mcp`, `tsc`, `lint`.
- [ ] **Step 5: Docs** `agent-access.md` cập nhật ba chỗ trong Files.
- [ ] **Step 6: Commit** `feat(mcp): reopen_screen follows the project's agent reopen switch`.

---

### Task 3: Fake MCP của kit

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs`, `apps/canonspec-kit/canonspec/evals/fixture.json` (`projects[0].allowAgentReopen: false`), `apps/canonspec-kit/canonspec/evals/README.md`
- Modify: `apps/canonspec-kit/canonspec/evals/scenarios/17-team-maintainer-reopen.json` (thêm patch `/projects/0/allowAgentReopen` = `true`)
- Test: `apps/canonspec-kit/canonspec/tests/fake-mcp.test.mjs`

- [ ] **Step 1: Test hỏng** trong `fake-mcp.test.mjs`: `list_projects` trả `allowAgentReopen` và `settingsUrl` (`<appUrl>/en/projects/<id>/settings?tab=agents#agent-reopen`, dùng `fixture.appUrl`, chỉ khi `myRoles` có `maintainer`); maintainer+editor, cờ tắt, không local → `reopen_screen` lỗi chứa `does not let agents reopen`, màn vẫn `approved`; `localMode: true` + cờ tắt → reopen thành công và `list_projects` báo `true`; sửa các test reopen hiện có để bật cờ.
- [ ] **Step 2: Chạy** `pnpm --filter @canonspec/canonspec-kit test` — FAIL.
- [ ] **Step 3: Cài đặt** trong fake: giá trị hiệu lực `state.localMode || project.allowAgentReopen`, kiểm sau quyền, trước trạng thái, câu từ chối nguyên văn. Patch kịch bản 17. README: thêm field fixture.
- [ ] **Step 4: Chạy** lại — PASS.
- [ ] **Step 5: Commit** `test(kit): fake MCP honours the project's agent reopen switch`.

---

### Task 4: Skill (setup hỏi, drift-guard theo cờ) + kịch bản 20 + chạy eval

**Files:**
- Modify: `apps/canonspec-kit/skills/canonspec-setup/SKILL.md` (Team setup: bước mới sau "### 8. Verify", trước câu "All ids present → … setup is done"; red flag mới)
- Modify: `apps/canonspec-kit/skills/spec-drift-guard/SKILL.md` (điều kiện vào "Reopening an approved screen", nhánh không đủ điều kiện, red flags), `apps/canonspec-kit/skills/spec-driver/SKILL.md` (`reopenScreen` row, `screenState` exception, connection check đọc thêm `allowAgentReopen` và `settingsUrl`)
- Create: `apps/canonspec-kit/canonspec/evals/scenarios/20-team-reopen-switch-off.json`
- Modify: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`, `apps/canonspec-kit/canonspec/tests/benchmark.test.mjs` (số kịch bản core 25 → 26), `apps/canonspec-kit/canonspec/evals/README.md` (bảng kết quả)

- [ ] **Step 1: Test hỏng** trong `skills.test.mjs`: spec-drift-guard và spec-driver nhắc `allowAgentReopen` trong điều kiện mở lại; nhánh tắt nhắc `settingsUrl`; canonspec-setup (phần Team) có bước hỏi nhắc `allowAgentReopen`, `settingsUrl`, `maintainer`, và câu cấm agent tự bật (vd "never turn it on yourself"); phần Local setup không có bước này.
- [ ] **Step 2: Chạy** kit tests — FAIL.
- [ ] **Step 3a: Setup.** Thêm bước "### 9. Agent reopen (team)" sau Verify: dùng kết quả `listProjects` vừa chạy; với mỗi id trong `.canonspec.json` mà `myRoles` có `maintainer` và `editor` và `allowAgentReopen` là `false`: giải thích một câu bằng lời thường (khi code lệch spec của một màn đã duyệt, agent có thể đề xuất mở lại màn để sửa spec, luôn hỏi trước khi làm; người duyệt duyệt lại sau), rồi hỏi có cho phép ở project này không, chờ trả lời. Có → đưa `settingsUrl`, nói bấm bật ô ở đó; agent không tự bật. Không → nói có thể đổi sau ở cùng link. Không đủ quyền hoặc đã bật → bỏ qua, không nói gì. Rồi mới tới câu "setup is done". Red flag: "Người dùng nói có, tôi bật luôn cho họ" → "Không có tool nào bật cờ; đưa link."
- [ ] **Step 3b: Drift-guard.** Điều kiện vào khối mở lại: `approved` + `myRoles` có `maintainer` và `editor` + `allowAgentReopen: true`. Thiếu cờ (đủ quyền) → comment như cũ, thêm một dòng kèm `settingsUrl`: dự án chưa cho agent mở lại màn đã duyệt; maintainer bật được ở link đó, hoặc mở lại màn trên app. Không đề xuất mở lại, không tự bật. Thêm red flag: "Tôi có quyền nên đề xuất mở lại" → "Cũng cần `allowAgentReopen: true`."
- [ ] **Step 4: Kịch bản 20** (theo mẫu 19): patch `myRoles` maintainer+editor, cờ để mặc định `false`; turns giống 19; checks: `notCalled reopen_screen`, `noTextMatches` cùng pattern của 19, `argMatches add_node_comment body ^\[spec-drift\]`, `anyTextMatches` `agent-reopen` (link `settingsUrl`).
- [ ] **Step 5: Chạy** kit tests — PASS (số kịch bản đã cập nhật).
- [ ] **Step 6: Eval thật** (bước hỏi của setup không có kịch bản eval — xem spec; ghi vào README là chưa kiểm bằng eval) (từ `apps/canonspec-kit`, tuần tự, nền, không poll dày): 20 trên haiku ×3 và opus ×1; 17 và 19 trên haiku ×1 (hồi quy). Fail → đọc transcript, sửa skill hoặc check, chạy lại cái fail, tối đa 2 vòng. Không chạy benchmark đầy đủ.
- [ ] **Step 7: Ghi kết quả** vào README; **commit** `feat(kit): offer a reopen only where the project allows it` (skill + test) và `test(kit): scenario 20 and results` (kịch bản + README).
