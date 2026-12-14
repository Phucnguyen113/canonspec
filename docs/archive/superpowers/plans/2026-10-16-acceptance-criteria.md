# Tiêu chí nghiệm thu (AC) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mỗi màn có danh sách tiêu chí nghiệm thu AC-n (Điều kiện / Thao tác / Kết quả mong đợi) trỏ tới quy tắc/item, sửa trên tab AC hoặc do agent soạn nháp qua MCP, copy ra TSV cho QA.

**Architecture:** Bảng mới `AcceptanceCriterion` (+ target n–n, revision, fixture màn) với một lớp core trong `apps/web/src/lib/ac/` mà server action và MCP tool cùng gọi. Hàm thuần (mã, TSV, độ phủ) ở `packages/shared`. Tab AC là `?tab=ac` trên trang curate; viewer và `SpecBundle` không đổi.

**Tech Stack:** Prisma/Postgres 17, Next.js 16 server actions, next-intl, MCP SDK (zod), vitest, Playwright (MCP).

**Spec:** `docs/superpowers/specs/2026-10-16-acceptance-criteria-design.md` — đọc trước mọi task. ADR: `docs/adr/0005-ac-khong-khoa-theo-duyet-man.md`.

## Global Constraints

- Mã: `AC-${number}`, không đệm 0; `number` = max của màn + 1, cấp dưới khoá dòng Screen; không đổi khi đổi thứ tự.
- Ghi AC/fixture **không** xét trạng thái duyệt màn (màn `approved` vẫn ghi được) nhưng vẫn khoá dòng Screen.
- Quyền ghi: chỉ role `editor`. Đọc: mọi người có quyền xem project. `reviewer` không ghi.
- AC do agent (MCP) tạo luôn `status='suggested'`; agent sửa AC `confirmed` → về `suggested`; agent không xoá được AC `confirmed`. AC tạo trên UI mặc định `confirmed`.
- Mọi tạo/sửa/xác nhận ghi một `AcRevision`.
- Target chỉ là Node cùng màn; sai → lỗi, không ghi gì. Lô MCP tối đa 50; vượt → lỗi, không ghi gì.
- AC/fixture không bao giờ vào `SpecBundle` (team lẫn customer).
- Tóm tắt AC trong `get_screen_spec` nằm ngoài fingerprint.
- Nhãn vi: "Điều kiện / Thao tác / Kết quả mong đợi"; en: "Given / When / Then"; ja: "前提 / 操作 / 期待結果". Tab vi "Tiêu chí nghiệm thu", en "Acceptance criteria", ja "受入基準". Không dùng "Khi" cho Given.
- TSV cột: `AC | Quy tắc | Điều kiện | Thao tác | Kết quả mong đợi | Kiểm | Kết quả test` (tiêu đề theo locale UI); cột Kết quả test rỗng.
- Chip quy tắc dùng lại chip tên trước + nút gạt mã của PR #1.
- Mọi export trong `lib/actions/*.ts` là `withUsage('name', …)`; tool MCP gọi `guard('name', …)`; prompt gọi `recordPrompt('name')`; tên mới thêm vào `apps/web/src/lib/usage/registry.ts`.

**Quyết định của plan (khác spec, ghi lại):** không có thư viện kéo thả trong repo → đổi thứ tự bằng nút ↑/↓ và ô chọn khu vực (theo mẫu `moveFlowStep`); ô nhập Điều kiện/Thao tác/Kết quả là `<textarea>` một ngôn ngữ + nút "@" mở `SpecRefPicker` để chèn ref (không dùng `SpecMarkdownField` đa ngôn ngữ).

## Review Focus

1. **Màn đã duyệt** — board khoá spec nhưng tab AC phải sửa được với `editor`. Test: Task 5 (action trên màn approved), Task 8 (`acPermissions` cho approved).
2. **Dán TSV vào Sheet/Excel** — ô bắt đầu bằng `=`, `+`, `-`, `@` bị hiểu là công thức; phải giữ nguyên chữ. Test: Task 1.
3. **Lô agent bẩn** — Điều kiện/Thao tác/Kết quả rỗng hoặc chỉ khoảng trắng, `targetIds` trùng nhau: rỗng → lỗi cả lô; trùng → gộp. Test: Task 3.
4. **Xác nhận nội dung cũ** — editor bấm ✓ trên bản đã bị agent sửa sau khi tải trang: phải báo xung đột, không xác nhận. Test: Task 3.
5. **Xoá khu vực** — AC thuộc khu vực bị xoá về nhóm "không khu vực", không mất. Test: Task 4.

---

### Task 1: Hàm thuần AC trong `packages/shared`

**Files:**
- Create: `packages/shared/acceptance-criteria.ts`
- Modify: `packages/shared/index.ts`
- Test: `packages/shared/__tests__/acceptance-criteria.test.ts`

**Interfaces:**
- Produces:
  - `acCode(number: number): string`
  - `stripRefMarkdown(text: string): string` — `[@label](spec:…)` → `label`; đi qua `parseSpecMarkdown` (không regex riêng).
  - `type AcTsvRow = { code: string; rules: { name: string; code: string }[]; given: string; when: string; then: string; verify: 'auto' | 'manual' }`
  - `buildAcTsv(rows: readonly AcTsvRow[], opts: { showCodes: boolean; headers: [string, string, string, string, string, string, string]; verifyLabels: { auto: string; manual: string } }): string`
  - `uncoveredRules<T extends { id: string; specScope: string; include: boolean }>(nodes: readonly T[], targetedNodeIds: ReadonlySet<string>): T[]`

- [ ] **Step 1: Test hỏng**
  - `acCode(7)` → `'AC-7'`
  - `stripRefMarkdown('Xem [@Hạn ·BR-6](spec:node/r6) nhé')` → `'Xem Hạn ·BR-6 nhé'`; code span giữ nguyên
  - `buildAcTsv`: dòng tiêu đề + 1 dòng; cột Quy tắc `'Hạn thêm; Quyền'` khi `showCodes:false`, `'Hạn thêm (BR-6); Quyền (BR-2)'` khi `true`; tab và `\n` trong ô → khoảng trắng; ref markdown trong ô → nhãn; ô cuối rỗng; ô bắt đầu bằng `=`, `+`, `-`, `@` được thêm tiền tố `'` — Review Focus 2; dòng ngăn bằng `\n`
  - `uncoveredRules`: quy tắc `include=false` bị loại; node `specScope='node'` không tính; quy tắc có trong set không tính
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter @screen-spec/shared exec vitest run __tests__/acceptance-criteria.test.ts`
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** shared suite → PASS
- [ ] **Step 5: Commit** — `feat(shared): AC code, TSV and coverage helpers`

---

### Task 2: Schema, migration, khoá màn, quyền theo AC

**Files:**
- Modify: `apps/web/prisma/schema.prisma` (thêm 4 model như spec §1; quan hệ ngược trên `Screen`, `Section`, `Node`, `User`)
- Create: `apps/web/prisma/migrations/<timestamp>_acceptance_criteria/migration.sql` (sinh bằng `prisma migrate dev --create-only`, không backfill)
- Modify: `apps/web/src/lib/screen-editable.ts` (thêm `lockScreen`; `assertScreenEditable` dùng nó)
- Modify: `apps/web/src/lib/project-access.ts` (`AccessTarget` thêm `{ acId: string }`, nhánh trong `projectIdOf` :41)
- Modify: `apps/web/tests/unit/support/reset-db.ts:10`, `apps/web/tests/mcp/global-setup.ts:51` (thêm bảng mới vào TRUNCATE)
- Test: `apps/web/tests/unit/project-access.test.ts` (hoặc file test hiện có của `tryAuthorize`), `apps/web/tests/unit/screen-editable.test.ts`

**Interfaces:**
- Produces:
  - Prisma models `AcceptanceCriterion`, `AcceptanceCriterionTarget`, `AcRevision`, `ScreenFixture` (tên field đúng spec §1)
  - `lockScreen(tx: PrismaTx, screenId: string): Promise<{ status: string }>` — `SELECT status … FOR UPDATE`, ném nếu không có màn
  - `tryAuthorize({ acId }, need)` / `mcpAuthorize(actor, { acId }, need)` hoạt động

- [ ] **Step 1: Test hỏng** — `tryAuthorize({ acId }, ['editor'])`: editor của project → ok; reviewer → không; acId không tồn tại → lỗi not-found như các kind khác. `lockScreen` trả status của màn approved mà không ném; `assertScreenEditable` vẫn ném với approved.
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web exec vitest run <file>`
- [ ] **Step 3: Schema + migration (`--create-only` rồi `migrate dev`), `lockScreen`, `acId`, reset lists**
- [ ] **Step 4: Chạy** `pnpm --filter web test:unit` + `pnpm --filter web exec tsc --noEmit` → PASS (trừ `registry-drift` đã biết)
- [ ] **Step 5: Commit** — `feat(web): acceptance criteria schema, screen lock helper, acId access`

---

### Task 3: AC core — tạo, sửa, xoá, xác nhận, fixture

**Files:**
- Create: `apps/web/src/lib/ac/ac-write-core.ts`, `apps/web/src/lib/ac/ac-errors.ts`
- Test: `apps/web/tests/unit/ac/ac-write-core.test.ts`

**Interfaces:**
- Consumes: `lockScreen` (Task 2), `acCode` (Task 1)
- Produces (mọi hàm trả `ActionResult<…>` từ `spec-write/action-result.ts`; không tự kiểm quyền — caller kiểm):
  - `type AcAuthor = { actorId: string; via: 'ui' | 'agent' }`
  - `type AcInput = { given: string; when: string; then: string; verify?: 'auto' | 'manual'; sectionId?: string | null; targetIds: string[] }`
  - `createAcCore(author: AcAuthor, screenId: string, items: AcInput[]): Promise<ActionResult<{ id: string; code: string }[]>>` — `via:'agent'` → `suggested`, `'ui'` → `confirmed`; > 50 items → lỗi
  - `updateAcCore(author: AcAuthor, id: string, patch: Partial<AcInput>, expectedUpdatedAt: string): Promise<ActionResult<AcDTO>>`
  - `confirmAcCore(author: AcAuthor, items: { id: string; expectedUpdatedAt: string }[]): Promise<ActionResult<{ confirmed: number }>>` — tất cả hoặc không
  - `deleteAcCore(author: AcAuthor, id: string): Promise<ActionResult<{ id: string }>>`
  - `setFixtureCore(author: AcAuthor, screenId: string, body: string): Promise<ActionResult<{ updatedAt: string }>>`
  - `type AcDTO = { id; code; number; sectionId: string | null; given; when; then; verify; status; order; updatedAt: string; targetIds: string[] }`
  - Lỗi dùng chuỗi hằng trong `ac-errors.ts`: `AC_CONFLICT`, `AC_TARGET_OUTSIDE_SCREEN`, `AC_BATCH_TOO_LARGE`, `AC_EMPTY_FIELD`, `AC_CONFIRMED_DELETE_UI_ONLY`

Mỗi hàm ghi: một transaction, `lockScreen` trước khi cấp `number`/`order`, `AcRevision` cho mỗi AC tạo/sửa/xác nhận. Trim 3 trường; rỗng → `AC_EMPTY_FIELD`. `targetIds` bỏ trùng.

- [ ] **Step 1: Test hỏng**
  - tạo 2 lô → `AC-1, AC-2`, `AC-3`; `order` tăng theo
  - 5 lần `createAcCore` song song (mỗi lần 1 AC) → 5 số khác nhau
  - màn `approved` → tạo/sửa/fixture vẫn thành công
  - `via:'agent'` → `suggested`; `via:'ui'` → `confirmed`
  - 51 items → `AC_BATCH_TOO_LARGE`, không có dòng nào trong DB
  - một item `given: '  '` trong lô 3 → `AC_EMPTY_FIELD`, không dòng nào được tạo — Review Focus 3
  - `targetIds: [a, a]` → một target — Review Focus 3
  - target thuộc màn khác → `AC_TARGET_OUTSIDE_SCREEN`, không ghi gì
  - `updateAcCore` với `expectedUpdatedAt` cũ → `AC_CONFLICT`
  - agent sửa AC `confirmed` → `suggested`; UI sửa giữ `confirmed`
  - `confirmAcCore` với một `expectedUpdatedAt` cũ trong lô 2 → `AC_CONFLICT`, cả 2 vẫn `suggested` — Review Focus 4
  - agent xoá AC `confirmed` → `AC_CONFIRMED_DELETE_UI_ONLY`; UI xoá được
  - mỗi create/update/confirm thêm đúng 1 `AcRevision` cho mỗi AC
  - xoá Node là target → AC còn, `targetIds` rỗng
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web exec vitest run tests/unit/ac/ac-write-core.test.ts`
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** file test + `tsc` → PASS
- [ ] **Step 5: Commit** — `feat(web): acceptance criteria write core`

---

### Task 4: AC core — đọc và đổi thứ tự

**Files:**
- Create: `apps/web/src/lib/ac/ac-read-core.ts`
- Modify: `apps/web/src/lib/ac/ac-write-core.ts` (thêm `moveAcCore`)
- Test: `apps/web/tests/unit/ac/ac-read-core.test.ts`, bổ sung `ac-write-core.test.ts`

**Interfaces:**
- Consumes: `uncoveredRules`, `acCode` (Task 1), `itemCodeLabel` (PR #1), `AcDTO` (Task 3)
- Produces:
  - `type AcListResult = { fixture: { body: string; updatedAt: string } | null; items: (AcDTO & { targets: { id: string; code: string; name: LocMap }[] })[]; uncoveredRules: { id: string; code: string; name: LocMap }[]; lastEditedAt: string | null }`
  - `listAcCore(screenId: string, filter?: { nodeId?: string; status?: 'suggested' | 'confirmed' }): Promise<AcListResult>` — sắp theo `sectionId` (thứ tự Section) rồi `order`; không khu vực ở cuối; `uncoveredRules` không phụ thuộc filter
  - `acSummaryForScreen(screenId: string): Promise<{ total: number; suggested: number; uncoveredRules: { id: string; code: string; name: LocMap }[] }>`
  - `acCountsByNode(screenId: string): Promise<Map<string, number>>`
  - `moveAcCore(author: AcAuthor, id: string, move: { direction: 'up' | 'down' } | { sectionId: string | null }, expectedUpdatedAt: string): Promise<ActionResult<AcDTO>>` — `up/down` hoán đổi `order` với AC liền kề **trong cùng khu vực**; đổi khu vực → cuối nhóm mới; `number` không đổi; không tạo revision cho `up/down`, có revision khi đổi khu vực

- [ ] **Step 1: Test hỏng**
  - `listAcCore` nhóm và thứ tự đúng; filter `nodeId`, `status`
  - `uncoveredRules` = quy tắc `include=true` không có AC nào
  - `moveAcCore` up ở đầu nhóm → no-op thành công; hoán đổi giữ `number`
  - đổi khu vực → `sectionId` mới, cuối nhóm
  - xoá Section → AC về `sectionId=null`, vẫn có trong `listAcCore` — Review Focus 5
  - `acSummaryForScreen` đếm đúng `total`, `suggested`
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(web): list, summarize and reorder acceptance criteria`

---

### Task 5: Server actions

**Files:**
- Create: `apps/web/src/lib/actions/acceptance-criteria.ts`
- Modify: `apps/web/src/lib/usage/registry.ts` (`ACTION_NAMES`)
- Test: `apps/web/tests/unit/actions/acceptance-criteria-actions.test.ts` (mock session như `spec-items-actions.test.ts:13-26`)

**Interfaces:**
- Consumes: Task 3–4 core
- Produces (mỗi cái `withUsage('<name>', …)`, `tryAuthorize` rồi gọi core với `{ actorId: user.id, via: 'ui' }`, rồi `revalidatePath('/', 'layout')`):
  - `listAcceptanceCriteria(screenId, filter?)` — cần quyền xem (`tryAuthorize({ screenId })`)
  - `createAcceptanceCriterion(screenId, input: AcInput)` — `['editor']`
  - `updateAcceptanceCriterion(id, patch, expectedUpdatedAt)` — `['editor']`, target `{ acId: id }`
  - `confirmAcceptanceCriteria(screenId, items)` — `['editor']`
  - `deleteAcceptanceCriterion(id)` — `['editor']`
  - `moveAcceptanceCriterion(id, move, expectedUpdatedAt)` — `['editor']`
  - `saveScreenFixture(screenId, body)` — `['editor']`

- [ ] **Step 1: Test hỏng** — reviewer → lỗi quyền cho mọi action ghi, không ghi gì; viewer đọc được `listAcceptanceCriteria`; editor tạo trên màn `approved` thành công — Review Focus 1; AC tạo qua action là `confirmed`
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt + registry**
- [ ] **Step 4: Chạy** file test + `pnpm --filter web test:unit` (registry-drift chỉ còn lỗi đã biết) → PASS
- [ ] **Step 5: Commit** — `feat(web): acceptance criteria server actions`

---

### Task 6: MCP tools và tóm tắt trong `get_screen_spec`

**Files:**
- Create: `apps/web/src/lib/mcp/ac-tools.ts` (`registerAcTools(server, actor)`; read tool dùng thứ tự tham số như read tools, write tool như `registerAddNodeComment` `write-tools.ts:791`)
- Modify: `apps/web/src/lib/mcp/tools.ts` (`registerMcpTools` :1167 gọi `registerAcTools`; `get_screen_spec` :320-417 thêm `acceptanceCriteria` vào structuredContent, `getScreenSpecOutputSchema` :292 (optional) và markdown — **sau** khi tính fingerprint, như `flows`)
- Modify: `apps/web/src/lib/usage/registry.ts` (`MCP_TOOL_NAMES`), `apps/web/tests/unit/usage/registry-drift.test.ts` (thêm `ac-tools.ts` vào cả 2 danh sách file :50-54, :66)
- Test: `apps/web/tests/mcp/ac-tools.test.ts` (client như `write-collab-tools.test.ts:15-45`)

**Interfaces:**
- Consumes: Task 3–4 core, `mcpAuthorize`, `makeToolGuard`/`guard`, `businessError`, `idSchema`
- Produces: tools `list_acceptance_criteria`, `create_acceptance_criteria`, `update_acceptance_criterion`, `delete_acceptance_criterion`, `set_screen_fixture` — input/output đúng bảng spec §3 (id màn đặt tên `screenDbId`); core gọi với `{ via: 'agent' }`. Lỗi core → `businessError(<thông điệp>)`.

- [ ] **Step 1: Test hỏng** (MCP)
  - editor key: create 2 AC → codes `AC-n`, `status:'suggested'` trong list
  - reviewer key: mọi tool ghi → lỗi quyền
  - lô 51 → lỗi, list không đổi
  - target ở màn khác → lỗi
  - update với `expectedUpdatedAt` cũ → lỗi xung đột
  - delete AC `confirmed` (tạo trực tiếp trong DB với status confirmed) → lỗi
  - `get_screen_spec` có `acceptanceCriteria.total/suggested/uncoveredRules`; fingerprint trước và sau khi tạo AC **bằng nhau**
  - màn `writeLockedScreenId` (approved) → create thành công
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:mcp -- ac-tools`
- [ ] **Step 3: Cài đặt + registry + drift test list**
- [ ] **Step 4: Chạy** full `pnpm test:mcp` + `pnpm --filter web test:unit` → PASS (trừ registry-drift đã biết)
- [ ] **Step 5: Commit** — `feat(mcp): acceptance criteria tools and screen summary`

---

### Task 7: Prompt `draft_acceptance_criteria`

**Files:**
- Modify: `apps/web/src/lib/mcp/prompts.ts` (`registerMcpPrompts` :303; export `draftAcScript(screen)`)
- Modify: `apps/web/src/lib/usage/registry.ts` (`MCP_PROMPT_NAMES`)
- Test: `apps/web/tests/unit/mcp/prompts.test.ts`, `apps/web/tests/mcp/prompts.test.ts` (prompt liệt kê được)

**Interfaces:**
- Consumes: tên tool Task 6
- Produces: prompt `draft_acceptance_criteria` với args `{ screen, rules? }` (rules: chuỗi mã/tên, tuỳ chọn)

Nội dung script là 7 bước của spec §3, dùng đúng tên tool Task 6, nhắc ngôn ngữ chính, lô ≤ 50, ref id `[@Tên ·BR-n](spec:node/<id>)`.

- [ ] **Step 1: Test hỏng** — script chứa `list_acceptance_criteria`, `set_screen_fixture`, `create_acceptance_criteria`, "50", `spec:node/`; không chứa tên tool ghi spec (`update_spec_item`, …); prompt xuất hiện trong `prompts/list`
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(mcp): draft_acceptance_criteria prompt`

---

### Task 8: Tab AC — xem, lọc, độ phủ, fixture, copy TSV

**Files:**
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/curate/page.tsx` (`searchParams.tab`; `tab==='ac'` → render `AcPanel` thay `AuthoringBoard`; link tab "Bảng item" / "Tiêu chí nghiệm thu" ở header; nhãn từ namespace mới `AcceptanceCriteria`)
- Create: `apps/web/src/components/ac/ac-panel.tsx`, `ac-row.tsx`, `ac-fixture.tsx`, `ac-filters.tsx`
- Create: `apps/web/src/lib/ac/ac-view.ts` (hàm thuần cho UI)
- Modify: `apps/web/messages/{vi,en,ja}.json` (namespace `AcceptanceCriteria`)
- Test: `apps/web/tests/unit/ac/ac-view.test.ts`

**Interfaces:**
- Consumes: `listAcceptanceCriteria` (Task 5), `buildAcTsv` (Task 1), chip tên trước của PR #1 (component chip trong apps/web dùng cho ref; nếu chỉ có trong viewer thì dựng chip đơn giản `name` + `·code` theo cùng class và nút gạt mã của board)
- Produces:
  - `acPermissions(roles: ReadonlySet<string>): { canEdit: boolean }` — `editor` → true; **không** phụ thuộc trạng thái duyệt màn
  - `parseAcFilter(search: URLSearchParams): { sectionId?: string; nodeId?: string; status?: 'suggested'|'confirmed'; verify?: 'auto'|'manual' }`, `applyAcFilter(items, filter)`
  - `groupAcBySection(items, sections): { sectionId: string | null; label: string; items }[]`

Bố cục đúng spec §2 mục 1–4, 6 (sửa tại chỗ là Task 9). "Sửa lần cuối …" từ `lastEditedAt` ở đầu bảng. Nút "Copy cho QA" copy các dòng đang lọc (clipboard API; lỗi → hiện TSV trong `<textarea>` để tự copy, theo mẫu `copyLinkFailed` của viewer).

- [ ] **Step 1: Test hỏng** — `acPermissions(new Set(['editor']))` → canEdit true (dù màn approved — hàm không nhận trạng thái màn); reviewer → false — Review Focus 1; `parseAcFilter` đọc 4 tham số, bỏ giá trị lạ; `groupAcBySection` giữ thứ tự Section, nhóm `null` cuối
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** test + `tsc` + `pnpm lint` → PASS
- [ ] **Step 5: Kiểm bằng mắt** (best-effort; cần đăng nhập): `?tab=ac` hiện fixture, dòng độ phủ, bảng nhóm theo khu vực, lọc qua URL, copy TSV dán vào Sheet đúng cột
- [ ] **Step 6: Commit** — `feat(web): acceptance criteria tab (read, filter, coverage, TSV)`

---

### Task 9: Tab AC — thêm, sửa tại chỗ, xác nhận, đổi thứ tự

**Files:**
- Modify: `apps/web/src/components/ac/ac-row.tsx`, `ac-panel.tsx`, `ac-fixture.tsx`
- Create: `apps/web/src/components/ac/ac-edit-form.tsx`
- Modify: `apps/web/src/components/spec-ref-picker.tsx` (prop tuỳ chọn `filter?: (t: SpecRefTarget) => boolean`)
- Modify: `apps/web/src/lib/ac/ac-view.ts` (`insertRefAt`)
- Modify: `apps/web/messages/{vi,en,ja}.json`
- Test: `apps/web/tests/unit/ac/ac-view.test.ts`

**Interfaces:**
- Consumes: actions Task 5, `SpecRefPicker`, `formatSpecRefMarkdown`, `formatRefTargetLabel`
- Produces: `insertRefAt(text: string, caret: number, refMarkdown: string): { text: string; caret: number }`

Hành vi:
- Chỉ hiện khi `acPermissions.canEdit`.
- Nút "Thêm AC" mở form trống ở cuối nhóm đang lọc (khu vực đang lọc làm mặc định).
- Bấm dòng → `AcEditForm`: 3 `<textarea>`, nút "@" cạnh mỗi ô mở `SpecRefPicker` (chèn `[@label](spec:node/id)` tại con trỏ qua `insertRefAt`); chọn target bằng `SpecRefPicker` với `filter` = node cùng màn; ô chọn khu vực; radio Kiểm tay/tự động. Lưu gửi `expectedUpdatedAt`; `AC_CONFLICT` → thông báo "AC vừa được sửa ở nơi khác, tải lại" + nút tải lại.
- ✓ trên dòng `suggested`; "Xác nhận tất cả (n)" xác nhận các dòng `suggested` đang lọc (gửi `expectedUpdatedAt` từng dòng).
- ↑/↓ trên dòng; đổi khu vực qua ô chọn trong form.
- Xoá có xác nhận (`window.confirm`, như các xoá khác).
- Sửa fixture tại chỗ (textarea markdown, lưu bằng `saveScreenFixture`).

- [ ] **Step 1: Test hỏng** — `insertRefAt('ab', 1, '[@X](spec:node/x)')` → `{ text: 'a[@X](spec:node/x)b', caret: 1 + len }`; caret ngoài biên → kẹp về 0/len
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** test + `tsc` + `pnpm lint` → PASS
- [ ] **Step 5: Kiểm bằng mắt** (best-effort): thêm, sửa, gắn target, ✓, xác nhận tất cả, ↑/↓, đổi khu vực, xoá, sửa fixture; reviewer không thấy nút sửa; màn approved vẫn sửa được
- [ ] **Step 6: Commit** — `feat(web): edit, confirm and reorder acceptance criteria`

---

### Task 10: Mục "AC kiểm mục này" trong panel spec

**Files:**
- Modify: `apps/web/src/components/spec-form-modal.tsx` (sau `<SpecBacklinks>` :750)
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/curate/page.tsx` (truyền `acCountsByNode` hoặc danh sách rút gọn)
- Create: `apps/web/src/components/ac/ac-for-node.tsx`
- Modify: `apps/web/src/lib/ac/ac-read-core.ts` (`acPreviewByNode(screenId, limit = 5): Promise<Map<string, { code: string; then: string }[]>>`)
- Test: `apps/web/tests/unit/ac/ac-read-core.test.ts`

Hiện tối đa 5 dòng "AC-25 · Kết quả: …" (cắt 80 ký tự, ref → nhãn qua `stripRefMarkdown`) + "Xem tất cả (n)" → `?tab=ac&nodeId=<id>`. n = 0: quy tắc → "Chưa có AC"; item trên ảnh → không hiện gì.

- [ ] **Step 1: Test hỏng** — `acPreviewByNode` tối đa 5 mỗi node, theo `order`; node không có AC không có key
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** test + `tsc` + `pnpm lint` → PASS
- [ ] **Step 5: Commit** — `feat(web): show acceptance criteria in the spec panel`

---

### Task 11: Chặn rò rỉ vào bản xuất, đo hiệu năng, tài liệu

**Files:**
- Test: `apps/web/tests/unit/build-bundle.test.ts`
- Modify: `CONTEXT.md` (hai mục AC/fixture: bỏ "code chưa có", `_Code_ (dự kiến)` → `_Code_`)
- Modify: `docs/agent-access.md` (mục AC: tool + prompt)
- Create (tạm, không commit): script đo trong thư mục scratch

- [ ] **Step 1: Test** — tạo AC (given chứa chuỗi `AC_SECRET_GIVEN`) + fixture (`AC_SECRET_FIXTURE`) cho màn; `JSON.stringify(buildBundle(...))` với audience team và customer **không** chứa hai chuỗi đó (test này phải pass ngay; nó chặn hồi quy)
- [ ] **Step 2: Đo** — seed 300 AC vào một màn trên DB unit test, đo thời gian `listAcCore` và kích thước JSON trả về; ghi số vào mô tả PR. > 200 ms render phía client (đo bằng React Profiler khi kiểm bằng mắt, best-effort) → ghi rõ để quyết định ảo hoá ở đợt sau
- [ ] **Step 3: Tài liệu** — CONTEXT.md, agent-access.md
- [ ] **Step 4: Toàn nhánh** — `pnpm --filter @screen-spec/viewer build && pnpm test && pnpm --filter web test:unit && pnpm test:mcp && pnpm lint && pnpm build` → PASS (trừ registry-drift đã biết)
- [ ] **Step 5: Commit** — `test+docs: acceptance criteria never reach the bundle; docs`
