# MCP: tra màn theo mã, đọc một phần, diff spec — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cho agent mở màn bằng mã trong một lượt gọi, đọc dàn ý hoặc một phần màn lớn, và hỏi server "spec đổi gì từ fingerprint X".

**Architecture:** Logic thuần (chọn item, render outline, tính diff) nằm ở `packages/shared`. `apps/web` thêm bảng `ScreenSnapshot` lưu `AgentSpecInput` đã chuẩn hoá theo `(screenId, fingerprint)`, ghi ở mọi chỗ fingerprint được đưa cho agent (đọc, sau ghi, approve). Tầng MCP thêm `resolveScreenRef`, mở rộng `get_screen_spec` và thêm tool `diff_screen_spec`.

**Tech Stack:** TypeScript, Next.js (bản riêng — đọc `apps/web/node_modules/next/dist/docs/` trước khi đụng API Next), Prisma + Postgres, `@modelcontextprotocol/server`, zod, vitest (shared + core unit), Playwright (`test:mcp`).

**Spec:** `docs/superpowers/specs/2026-11-13-mcp-lookup-partial-diff-design.md`

## Global Constraints

- `contentFingerprint` không đổi cách tính; không sửa `computeContentFingerprint`.
- Giữ `SNAPSHOT_KEEP = 30` snapshot `pinned = false` mỗi màn; `pinned = true` (approve) không bao giờ bị dọn.
- Chỉ đổi MCP và DB; không đổi UI web.
- Mọi lỗi nghiệp vụ trả qua `businessError(...)` (`src/lib/mcp/write-guards.ts`), không throw ra client.
- Tra theo mã chỉ trong `accessibleProjectIds(actor)`; màn ngoài quyền trả lỗi giống hệt "không thấy".
- Mã màn so khớp chính xác, phân biệt hoa thường, sau khi `trim()`.
- Lệnh test: shared `pnpm --filter @screen-spec/shared test`; core `pnpm --filter web test:unit`; MCP `pnpm --filter web test:mcp` (cần Postgres test như các test hiện có).

## Review Focus

1. `items: ["12"]` (badge dạng chuỗi) — agent hay gửi số dưới dạng chuỗi; phải hiểu là badge 12 khi không khớp node id nào. Test ở Task 2.
2. `screenCode: " Ad_CL_003 "` có khoảng trắng — phải khớp sau `trim()`. Test ở Task 5.
3. Diff khi item đổi section **và** badge — phải ra một `changed` (khớp theo id), không phải `removed` + `added`. Test ở Task 1.
4. `sinceFingerprint` là fingerprint của **màn khác** — không được tìm thấy (truy vấn luôn theo `screenId`). Test ở Task 6.
5. Fingerprint khác nhưng chỉ đổi ở ngôn ngữ khác `locale` đang xem — `unchanged: false`, mọi danh sách rỗng, kèm `note` nói rõ thay đổi nằm ở ngôn ngữ khác hoặc field không hiển thị. Test ở Task 1 và Task 6.

---

## File Structure

| File | Trách nhiệm |
|---|---|
| `packages/shared/agent-spec-view.ts` (mới) | Chọn item theo `sections`/`items`, chiếu item JSON sang outline |
| `packages/shared/render-agent-spec.ts` (sửa) | `renderAgentSpecMarkdown` nhận `view` |
| `packages/shared/diff-agent-spec.ts` (mới) | `AgentSpecContent`, `diffAgentSpecInputs`, `renderAgentSpecDiffMarkdown` |
| `apps/web/prisma/schema.prisma` + migration (mới) | Model `ScreenSnapshot` |
| `apps/web/src/lib/agent-spec/snapshots.ts` (mới) | Ghi, dọn, tìm snapshot |
| `apps/web/src/lib/agent-spec/build-input.ts` (sửa) | `screenFingerprint(..., { record })` |
| `apps/web/src/lib/spec-write/fingerprint-gate.ts`, `screens-core.ts`, `review-core.ts` (sửa) | Gọi ghi snapshot |
| `apps/web/src/lib/mcp/screen-ref.ts` (mới) | `resolveScreenRef` |
| `apps/web/src/lib/mcp/tools.ts` (sửa) | `get_screen_spec`: tham số mới, view, ghi snapshot khi đọc |
| `apps/web/src/lib/mcp/diff-tools.ts` (mới) | Tool `diff_screen_spec` |

---

### Task 1: Hàm diff thuần

**Files:**
- Create: `packages/shared/diff-agent-spec.ts`
- Modify: `packages/shared/index.ts` (thêm `export * from './diff-agent-spec';`)
- Test: `packages/shared/__tests__/diff-agent-spec.test.ts`

**Interfaces:**
- Consumes: `AgentSpecInput`, `AgentSpecItem`, `resolveLoc`, `canonicalizeAgentSpecInput` (`render-agent-spec.ts`).
- Produces:
  ```ts
  export type AgentSpecContent = Omit<AgentSpecInput, 'generatedAt' | 'contentFingerprint'>;
  export interface FieldChange { field: string; before: unknown; after: unknown }
  export interface AgentSpecDiff {
    screen: FieldChange[];
    sections: {
      added: { id: string; code: string; name: string }[];
      removed: { id: string; code: string; name: string }[];
      changed: { id: string; code: string; name: string; fields: FieldChange[] }[];
    };
    designs: { added: { id: string; label: string }[]; removed: { id: string; label: string }[] };
    items: {
      addedIds: string[];
      removed: { id: string; badge: number; name: string; sectionId?: string }[];
      changed: { id: string; badge: number; name: string; fields: FieldChange[] }[];
    };
    counts: { added: number; removed: number; changed: number };
    empty: boolean; // không có thay đổi nào hiển thị được ở locale này
  }
  export function diffAgentSpecInputs(before: AgentSpecContent, after: AgentSpecContent, locale: string): AgentSpecDiff;
  ```

- [ ] **Step 1: Viết test fail.** Dựng một `base: AgentSpecContent` (2 section, 3 item có spec, 1 design, languages `['vi','en']`) rồi tạo biến thể. Các test:
  - `identical inputs → empty` : `diffAgentSpecInputs(base, base, 'vi').empty === true`, mọi mảng rỗng.
  - `array order does not matter` : đảo thứ tự `items`/`sections` → `empty === true`.
  - `added and removed items` : xoá item badge 3, thêm item id mới → `items.addedIds = [newId]`, `items.removed = [{ id, badge: 3, name: <tên vi>, sectionId }]`, `counts = { added: 1, removed: 1, changed: 0 }`.
  - `moved section and badge is one change` : đổi `sectionId` và `badge` của một item → đúng 1 `changed` với `fields` chứa `{ field: 'sectionId', ... }` và `{ field: 'badge', before: 1, after: 5 }`; `addedIds`/`removed` rỗng.
  - `scalar spec fields` : đổi `spec.required`, `spec.max` → `fields` có `spec.required`, `spec.max` với before/after đúng.
  - `logic resolved by locale` : đổi `spec.logic.vi` → `{ field: 'spec.logic', before: '<vi cũ>', after: '<vi mới>' }`.
  - `change only in another language` : đổi `spec.logic.en`, diff với `'vi'` → `empty === true`, `items.changed` rỗng.
  - `locale fallback` : item thiếu `vi`, có `en`; đổi `en` → diff `'vi'` báo `spec.logic` (vì giá trị resolve rơi về `en`).
  - `spec added` : item không có spec → có spec → `{ field: 'spec', before: null, after: { required, logic, ... } }` (spec đã resolve theo locale, cùng dạng `AgentSpecJsonSpec`).
  - `bbox and anchor` : đổi `bbox.x`, `anchorStatus` → `fields` có `bbox` (object nguyên) và `anchorStatus`.
  - `screen fields` : đổi `screen.status` → `screen = [{ field: 'status', before: 'draft', after: 'approved' }]`.
  - `sections` : thêm, xoá, đổi tên (resolve theo locale) và `order` → đúng `added`/`removed`/`changed[].fields`.
  - `designs` : thêm/xoá design → `designs.added`/`removed`.

- [ ] **Step 2: Chạy test, xác nhận fail.** `pnpm --filter @screen-spec/shared test diff-agent-spec` → FAIL (module không tồn tại).

- [ ] **Step 3: Cài đặt `diffAgentSpecInputs`.** Khớp item/section/design theo `id`. So các field item: `badge`, `ruleNumber`, `itemType`, `name` (resolve), `sectionId`, `designId`, `anchorStatus`, `status`, `specScope` (thiếu = `'node'`), `sharedSpecId`, `figmaNodeId`, `bbox` (so sâu), rồi `spec`: một bên thiếu → field `spec` với spec đã resolve hoặc `null`; cả hai có → `spec.required|min|max|default|formatPlaceholder` (thiếu = `null`) và `spec.logic` (resolve). Loc resolve bằng `resolveLoc(value, locale, '', after.project.languages).text`. `removed`/`changed` sắp theo `badge` rồi `id`. Screen fields: `name`, `description`, `status`. `empty` = tất cả mảng rỗng.

- [ ] **Step 4: Chạy test, xác nhận pass.** Cùng lệnh → PASS. Chạy thêm `pnpm --filter @screen-spec/shared typecheck`.

- [ ] **Step 5: Commit.** `git commit -m "feat(shared): diff two agent spec inputs by item id"`

---

### Task 2: Chọn item và outline

**Files:**
- Create: `packages/shared/agent-spec-view.ts`
- Modify: `packages/shared/render-agent-spec.ts` (`renderAgentSpecMarkdown` options), `packages/shared/index.ts`
- Test: `packages/shared/__tests__/agent-spec-view.test.ts`, thêm case vào `packages/shared/__tests__/render-agent-spec.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface AgentSpecViewRequest { outline?: boolean; sections?: string[]; items?: (number | string)[] }
  export interface AgentSpecView { itemIds: Set<string> | null; outline: boolean } // null = mọi item
  export function resolveAgentSpecView(input: AgentSpecInput, req: AgentSpecViewRequest, locale: string):
    { ok: true; view: AgentSpecView } | { ok: false; error: string };
  export interface AgentSpecOutlineItem {
    id: string; badge: number; ruleCode?: string; itemType: string; name: string; nameLocaleUsed?: string;
    sectionId?: string; anchorStatus: AnchorState; status: string; specScope?: string; url?: string; hasSpec: boolean;
  }
  export function toOutlineItem(item: AgentSpecJsonItem & { url?: string }): AgentSpecOutlineItem;
  ```
- `renderAgentSpecMarkdown(input, locale, options)`: `options.view?: AgentSpecView`.

- [ ] **Step 1: Viết test fail** (`agent-spec-view.test.ts`):
  - `no filters → itemIds null` (cả khi `outline: true`).
  - `sections by id or code` : `sections: ['S1']` (code) và `[sectionId]` cho cùng tập.
  - `union of sections and items` : `sections: ['S1'], items: [7]` → item của S1 cộng badge 7.
  - `item by node id`, `item by numeric badge`, `item by numeric string "12"` → badge 12.
  - `tied badges` : hai item cùng badge 4 → `items: [4]` lấy cả hai.
  - `unknown section` → `ok: false`, `error` chứa phần tử sai và danh sách `S1 (<tên>)`, `S2 (<tên>)`.
  - `unknown item` → `ok: false`, `error` chứa phần tử sai và chữ `outline: true`.
  - `toOutlineItem` bỏ `spec`, `bbox`, `designId`, `figmaNodeId`, `references`, `referencedBy`; `hasSpec` đúng.

  Thêm vào `render-agent-spec.test.ts`:
  - `partial view keeps whole-screen header` : `view = { itemIds: {1 item}, outline: false }` → markdown vẫn có `Content fingerprint` bằng input, dòng `Items: <tổng cả màn> total`, có dòng `- View: partial — showing 1 of N items`, chỉ có đúng 1 heading `### `, section không có item được hiện bị bỏ.
  - `outline view` : mỗi item một dòng `- <code> <itemType> — <name> · anchor <state> · status <status> · spec <yes|no>` (thêm ` · <url>` khi có url), không có `Logic:`; dòng header `- View: outline — N of N items`.

- [ ] **Step 2: Chạy test, xác nhận fail.** `pnpm --filter @screen-spec/shared test agent-spec-view render-agent-spec` → FAIL.

- [ ] **Step 3: Cài đặt.** `resolveAgentSpecView`: string khớp node id trước, không khớp và `/^\d+$/` thì coi là badge. `renderAgentSpecMarkdown`: counts vẫn tính trên `canon.items` đầy đủ; lọc item khi `view.itemIds` khác null; bỏ heading section không còn item nào khi đang lọc; nhánh outline dùng `itemCodeLabel` như `renderItemMarkdown`. Không đổi output khi không truyền `view` (test cũ phải xanh nguyên).

- [ ] **Step 4: Chạy toàn bộ test shared.** `pnpm --filter @screen-spec/shared test && pnpm --filter @screen-spec/shared typecheck` → PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat(shared): partial and outline views of an agent spec"`

---

### Task 3: Bảng `ScreenSnapshot` và helper ghi/tìm

**Files:**
- Modify: `apps/web/prisma/schema.prisma` (model mới + `snapshots ScreenSnapshot[]` trên `Screen`)
- Create: `apps/web/prisma/migrations/20261113000000_screen_snapshot/migration.sql`
- Create: `apps/web/src/lib/agent-spec/snapshots.ts`
- Modify: `apps/web/tests/unit/support/reset-db.ts`, `apps/web/tests/mcp/global-setup.ts` (thêm `"ScreenSnapshot"` vào `TRUNCATE`)
- Test: `apps/web/tests/unit/agent-spec/snapshots.test.ts`

**Interfaces:**
- Consumes: `AgentSpecContent` (Task 1), `buildAgentSpecInput`, `PrismaClientOrTx`.
- Produces:
  ```ts
  export const SNAPSHOT_KEEP = 30;
  export function snapshotContentOf(input: AgentSpecInput): AgentSpecContent; // canonicalized, bỏ generatedAt/contentFingerprint
  export async function recordScreenSnapshot(client: PrismaClientOrTx, input: AgentSpecInput, opts?: { pinned?: boolean }): Promise<void>;
  export interface StoredSnapshot { fingerprint: string; createdAt: Date; pinned: boolean; data: AgentSpecContent }
  export async function findScreenSnapshot(client: PrismaClientOrTx, screenId: string,
    by: { fingerprint: string } | { latestPinned: true }): Promise<StoredSnapshot | null>;
  ```

- [ ] **Step 1: Schema + migration.** Model đúng như spec mục 3 ("Bảng"). Migration SQL viết tay: `CREATE TABLE "ScreenSnapshot"` (cột `id TEXT PK`, `screenId TEXT NOT NULL`, `fingerprint TEXT NOT NULL`, `data JSONB NOT NULL`, `pinned BOOLEAN NOT NULL DEFAULT false`, `createdAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`), unique index `ScreenSnapshot_screenId_fingerprint_key`, index `ScreenSnapshot_screenId_pinned_createdAt_idx`, FK `screenId → Screen(id) ON DELETE CASCADE ON UPDATE CASCADE`. Kiểm bằng `pnpm --filter web exec prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_URL" --exit-code` → exit 0 (hoặc `prisma migrate dev --create-only` rồi so khớp file). Chạy `pnpm --filter web exec prisma generate`. Thêm `"ScreenSnapshot"` vào hai câu `TRUNCATE`.

- [ ] **Step 2: Viết test fail** (`snapshots.test.ts`, mẫu `tests/unit/spec-write/review-core.test.ts`: `resetUnitTestDb` trong `beforeEach`, fixtures `createTestProject/createTestScreen/createTestNode`):
  - `records once per fingerprint` : gọi `recordScreenSnapshot` hai lần cùng input → 1 dòng, `pinned false`.
  - `pinned upgrades an existing row` : ghi thường rồi ghi `{ pinned: true }` cùng fingerprint → 1 dòng, `pinned true`.
  - `prunes unpinned beyond 30, keeps pinned` : tạo 1 bản pinned + 31 bản thường (đổi tên màn giữa các lần để fingerprint khác) → còn 30 bản thường + 1 pinned; bản thường cũ nhất đã mất.
  - `roundtrip` : `findScreenSnapshot(prisma, screen.id, { fingerprint })` trả `data` deep-equal `snapshotContentOf(input)`.
  - `scoped by screen` : fingerprint của màn A tra trên màn B → `null`.
  - `latestPinned` : hai bản pinned → trả bản mới hơn; không có pinned → `null`.
  - `cascade` : xoá Screen → bảng rỗng.

- [ ] **Step 3: Chạy test, xác nhận fail.** `pnpm --filter web test:unit tests/unit/agent-spec/snapshots.test.ts` → FAIL.

- [ ] **Step 4: Cài đặt `snapshots.ts`.** `recordScreenSnapshot`: không pinned → `createMany({ data: [...], skipDuplicates: true })`, nếu `count === 1` thì dọn; pinned → `upsert` theo `screenId_fingerprint` với `update: { pinned: true }`. Dọn:
  ```sql
  DELETE FROM "ScreenSnapshot" WHERE "screenId" = $1 AND pinned = false AND id NOT IN (
    SELECT id FROM "ScreenSnapshot" WHERE "screenId" = $1 AND pinned = false
    ORDER BY "createdAt" DESC, id DESC LIMIT 30)
  ```
  (`$executeRaw` qua `client`, để chạy được trong tx). File có `import 'server-only'` như các module lib khác.

- [ ] **Step 5: Chạy test, xác nhận pass.** Cùng lệnh → PASS.

- [ ] **Step 6: Commit.** `git commit -m "feat(web): ScreenSnapshot table and record/find helpers"`

---

### Task 4: Ghi snapshot ở đường ghi và approve

**Files:**
- Modify: `apps/web/src/lib/agent-spec/build-input.ts` (`screenFingerprint`)
- Modify: `apps/web/src/lib/spec-write/fingerprint-gate.ts:40`, `apps/web/src/lib/spec-write/screens-core.ts:61`, `apps/web/src/lib/spec-write/review-core.ts` (`recordEvent`)
- Test: `apps/web/tests/unit/spec-write/review-core.test.ts`, `apps/web/tests/unit/agent-spec/snapshots.test.ts` (thêm describe)

**Interfaces:**
- Consumes: `recordScreenSnapshot` (Task 3).
- Produces: `screenFingerprint(screenId: string, client?: PrismaClientOrTx, opts?: { record?: boolean }): Promise<string | null>` — `record: true` ghi snapshot bằng cùng `client` từ chính input vừa dựng.

- [ ] **Step 1: Viết test fail.**
  - `snapshots.test.ts` → `gated write records the post-write fingerprint` : gọi `createSectionCore(actor, screen.id, { code: 'S9', name: loc('X') }, { expectedFingerprint: await screenFingerprint(screen.id) })` (xem `tests/unit/spec-write/sections-core.test.ts` để dựng input đúng kiểu) → tồn tại snapshot có `fingerprint === result.data.newFingerprint`; và **không** có snapshot của fingerprint trước khi ghi.
  - cùng file → `UI write (no expectedFingerprint) records nothing` : bảng rỗng.
  - cùng file → `createScreenCore records the new screen` : snapshot với `newFingerprint` trả về.
  - `review-core.test.ts` → `approve pins a snapshot of the approved content` : đưa màn lên `review`, approve → có snapshot `pinned: true` mà `data.screen.status === 'approved'` và `fingerprint === await screenFingerprint(screen.id)`.
  - `review-core.test.ts` → `reject does not pin` : không có snapshot pinned.

- [ ] **Step 2: Chạy, xác nhận fail.** `pnpm --filter web test:unit tests/unit/agent-spec tests/unit/spec-write/review-core.test.ts` → FAIL.

- [ ] **Step 3: Cài đặt.** `fingerprint-gate.ts`: lần gọi **sau** `mutate()` truyền `{ record: true }`, lần kiểm tra trước giữ nguyên. `screens-core.ts:61`: `screenFingerprint(screen.id, prisma, { record: true })`. `review-core.ts` `recordEvent`: sau `reviewEvent.create`, nếu `act === 'approve'` thì `buildAgentSpecInput(screenId, tx)` và `recordScreenSnapshot(tx, input, { pinned: true })`. Không đụng `link-rule-codes-core.ts` (fingerprint ở đó là trước khi ghi).

- [ ] **Step 4: Chạy toàn bộ core unit.** `pnpm --filter web test:unit` → PASS (bao gồm mọi test spec-write cũ).

- [ ] **Step 5: Commit.** `git commit -m "feat(web): snapshot every fingerprint handed to agents and every approval"`

---

### Task 5: `get_screen_spec` — tra theo mã, view, ghi khi đọc

**Files:**
- Create: `apps/web/src/lib/mcp/screen-ref.ts`
- Modify: `apps/web/src/lib/mcp/tools.ts` (`getScreenSpecInputSchema`, `agentSpecJsonItemSchema`, `getScreenSpecOutputSchema`, `registerGetScreenSpec`, description)
- Test: `apps/web/tests/mcp/screen-lookup-view.test.ts` (mới, tự seed như `search-spec.test.ts`)

**Interfaces:**
- Consumes: `accessibleProjectIds`, `projectWhere` (`@/lib/project-access`), `mcpAuthorize`, `resolveAgentSpecView`, `toOutlineItem`, `renderAgentSpecMarkdown({ view })` (Task 2), `recordScreenSnapshot` (Task 3).
- Produces:
  ```ts
  export const screenRefInputShape: {
    screenDbId: z.ZodOptional<...>; screenCode: z.ZodOptional<z.ZodString>; projectId: z.ZodOptional<...>;
  };
  export async function resolveScreenRef(actor: SessionUser, ref: { screenDbId?: string; screenCode?: string; projectId?: string }):
    Promise<{ ok: true; screenDbId: string } | { ok: false; result: CallToolResult }>;
  ```
  Output thêm `view: { partial: boolean; outline: boolean; shownItems: number; totalItems: number }` (optional trong schema, luôn gửi) và item thêm `hasSpec?: boolean`.

- [ ] **Step 1: Viết test fail.** Seed hai project A, B (user test có quyền A; B có quyền ở một test, không quyền ở test khác), màn `LOOKUP_1` ở A và B, màn `LOOKUP_ONLY` ở A với 2 section × 3 item có spec. Test:
  - `by screenCode, unique` : `{ screenCode: 'LOOKUP_ONLY' }` → `structuredContent.screen.id` đúng.
  - `trims screenCode` : `' LOOKUP_ONLY '` → cùng màn.
  - `ambiguous code lists candidates` : `LOOKUP_1` khi có quyền cả A, B → `isError`, text chứa cả hai `projectId` và `screenDbId`; gọi lại kèm `projectId` → OK.
  - `code in an inaccessible project reads as unknown` : `LOOKUP_1` khi chỉ có quyền A → trả màn ở A (không lỗi ambiguous); mã chỉ có ở B → text `unknown screen code`.
  - `exactly one of screenDbId / screenCode` : không truyền gì và truyền cả hai → `isError`, text `pass exactly one of screenDbId or screenCode`.
  - `outline` : `outline: true` → không item nào có `spec`/`bbox`; mọi item có `hasSpec`; `view = { partial: false, outline: true, shownItems: 6, totalItems: 6 }`; `contentFingerprint` bằng lần đọc đầy đủ.
  - `filter by section code + badge` : `sections: ['S1'], items: [6]` → 4 item; `counts.total === 6`; `contentFingerprint` bằng bản đầy đủ; markdown (`format` mặc định) có dòng `View: partial`.
  - `unknown section` → `isError` liệt kê `S1`, `S2`.
  - `records a snapshot on read` : sau một lần đọc, `expect.poll` truy vấn `"ScreenSnapshot"` có dòng với fingerprint vừa trả.

- [ ] **Step 2: Chạy, xác nhận fail.** `pnpm --filter web test:mcp tests/mcp/screen-lookup-view.test.ts` → FAIL.

- [ ] **Step 3: Cài đặt `screen-ref.ts`.** Theo spec mục 1: kiểm "đúng một" bằng code; `screenCode.trim()`; `projectId` ngoài `accessibleProjectIds` → `unknown project id -- call list_projects for valid ids`; 0 → `unknown screen code "<code>" -- call list_screens for valid codes`; >1 → `screen code "<code>" exists in N projects -- call again with projectId: ` + từng `<projectId> (<projectName>, screenDbId <id>)` nối `; `. `screenDbId` truyền thẳng (không truy vấn thêm).

- [ ] **Step 4: Cài đặt trong `tools.ts`.** Input schema: `...screenRefInputShape`, `outline`, `sections`, `items` (`z.array(z.union([z.number().int(), z.string()]))`), giữ `locale`, `format`. Handler: `resolveScreenRef` → `mcpAuthorize` như cũ → `resolveAgentSpecView` → dựng `structuredContent` như cũ rồi lọc `items` theo `view.itemIds`, chiếu `toOutlineItem` khi `outline` → thêm `view` → markdown truyền `{ itemUrls, itemRefs, view }`. Ghi snapshot: `void recordScreenSnapshot(prisma, agentInput).catch((e) => console.error('[get_screen_spec] snapshot', e))`. Description: thay câu `NOT screenCode` bằng mô tả hai cách gọi; thêm câu gợi ý outline cho màn nhiều item.

- [ ] **Step 5: Chạy test MCP liên quan.** `pnpm --filter web test:mcp tests/mcp/screen-lookup-view.test.ts tests/mcp/mcp-endpoint.test.ts tests/mcp/search-spec.test.ts tests/mcp/spec-refs.test.ts` → PASS (các test cũ của `get_screen_spec` không đổi).

- [ ] **Step 6: Commit.** `git commit -m "feat(mcp): get_screen_spec by screen code, outline and partial views"`

---

### Task 6: Tool `diff_screen_spec`

**Files:**
- Create: `apps/web/src/lib/mcp/diff-tools.ts`
- Modify: `apps/web/src/lib/mcp/tools.ts` (gọi `registerDiffTools` cạnh `registerGetScreenSpec`, ~dòng 1194), `apps/web/src/lib/usage/registry.ts` (`'diff_screen_spec'` vào `MCP_TOOL_NAMES`), `apps/web/src/lib/mcp/server-instructions.ts`
- Modify: `packages/shared/diff-agent-spec.ts` (thêm renderer markdown)
- Test: `apps/web/tests/mcp/diff-screen-spec.test.ts`, case renderer trong `packages/shared/__tests__/diff-agent-spec.test.ts`

**Interfaces:**
- Consumes: `resolveScreenRef`, `screenRefInputShape` (Task 5), `findScreenSnapshot`, `recordScreenSnapshot`, `snapshotContentOf` (Task 3), `diffAgentSpecInputs` (Task 1), `buildAgentSpecJson`, `buildItemUrl`/`itemLinkTarget` như `get_screen_spec`.
- Produces:
  ```ts
  export function registerDiffTools(server: McpServer, guard: ToolGuard, actor: SessionUser): void;
  // packages/shared
  export interface DiffScreenSpecResult {
    baseline: { fingerprint: string; createdAt: string; pinned: boolean };
    currentFingerprint: string;
    unchanged: boolean;
    note?: string;
    screen: FieldChange[];
    sections: AgentSpecDiff['sections'];
    designs: AgentSpecDiff['designs'];
    items: { added: (AgentSpecJsonItem & { url?: string })[]; removed: AgentSpecDiff['items']['removed'];
             changed: (AgentSpecDiff['items']['changed'][number] & { url?: string })[] };
    counts: AgentSpecDiff['counts'];
  }
  export function renderAgentSpecDiffMarkdown(result: DiffScreenSpecResult, screen: { screenCode: string; name: string }): string;
  ```

- [ ] **Step 1: Viết test fail.**
  - Shared renderer: `renderAgentSpecDiffMarkdown` cho kết quả rỗng có `No changes`; kết quả có thêm/xoá/đổi có các heading `## Added`, `## Removed`, `## Changed`, mỗi field đổi một dòng `- <field>: <before> → <after>`, logic in nguyên văn hai khối `Before:` / `After:`; có `note` thì in note.
  - MCP (`diff-screen-spec.test.ts`, seed riêng một màn draft 3 item):
    - `since a read fingerprint` : `get_screen_spec` → giữ `fp0`; `update_spec_item` (đổi logic item 1), `delete_spec_item` (item 3), `create_spec_item` → `diff_screen_spec({ screenCode, sinceFingerprint: fp0 })` (poll tới khi snapshot `fp0` có) → `items.changed[0].fields` có `spec.logic`, `items.removed[0].badge === 3`, `items.added.length === 1` kèm `url`, `currentFingerprint` bằng `newFingerprint` của lần ghi cuối.
    - `chain from currentFingerprint` : diff lần hai với `sinceFingerprint = currentFingerprint` → `unchanged: true`.
    - `unknown baseline` : `sinceFingerprint: 'deadbeefdeadbeef'` → `isError`, text chứa `sinceApproved` và `has never been approved`.
    - `fingerprint of another screen` : `fp` của màn khác → `isError` như trên.
    - `sinceApproved` : `UPDATE "ScreenSnapshot" SET pinned = true WHERE fingerprint = fp0` rồi `diff({ sinceApproved: true })` → `baseline.pinned === true`, `baseline.fingerprint === fp0`.
    - `sinceApproved without approval` → `isError` text `never been approved`.
    - `exactly one baseline` : truyền cả hai / không truyền → `isError`.
    - `other-language-only change` : đổi `logic` chỉ ở ngôn ngữ phụ qua `update_spec_item` → diff ở ngôn ngữ chính: `unchanged: false`, `counts` đều 0, `note` có mặt.

- [ ] **Step 2: Chạy, xác nhận fail.** `pnpm --filter @screen-spec/shared test diff-agent-spec && pnpm --filter web test:mcp tests/mcp/diff-screen-spec.test.ts` → FAIL.

- [ ] **Step 3: Cài đặt renderer** trong `diff-agent-spec.ts`.

- [ ] **Step 4: Cài đặt `diff-tools.ts`.** Input: `...screenRefInputShape`, `sinceFingerprint?: string`, `sinceApproved?: boolean`, `locale?`, `format?`. Luồng: kiểm đúng một mốc → `resolveScreenRef` → `mcpAuthorize` → `buildAgentSpecInput` → `resolveReadLanguage` → `await recordScreenSnapshot(prisma, current)` → tìm baseline (lỗi theo spec mục 3; câu lỗi nêu `has an approved baseline` / `has never been approved` tuỳ `findScreenSnapshot(..., { latestPinned: true })`) → nếu `baseline.fingerprint === current.contentFingerprint` trả `unchanged: true` → ngược lại `diffAgentSpecInputs(baseline.data, snapshotContentOf(current), locale)`, enrich `added` bằng item của `buildAgentSpecJson(current, locale)` + `url`, `changed` thêm `url`; `diff.empty` → `note: 'Content changed only in other languages or in fields this view does not show; read get_screen_spec with another locale if needed.'`. Khai `outputSchema` zod tương ứng `DiffScreenSpecResult`. Bọc trong `guard('diff_screen_spec', input, ...)`. Description: dùng khi cập nhật code theo spec đã đổi, mốc là fingerprint đang giữ, dự phòng `sinceApproved`, lưu lại `currentFingerprint` làm mốc mới.

- [ ] **Step 5: Đăng ký và instructions.** Thêm vào `MCP_TOOL_NAMES`; thêm vào `MCP_SERVER_INSTRUCTIONS` dòng: `'- Updating code for a screen whose spec changed: call \`diff_screen_spec({ screenCode, sinceFingerprint })\` with the fingerprint you implemented against, instead of re-reading the whole screen.'`

- [ ] **Step 6: Chạy test.** `pnpm --filter @screen-spec/shared test && pnpm --filter web test:unit tests/unit/usage && pnpm --filter web test:mcp tests/mcp/diff-screen-spec.test.ts tests/mcp/usage-events.test.ts tests/mcp/mcp-endpoint.test.ts` → PASS (registry-drift test xanh).

- [ ] **Step 7: Commit.** `git commit -m "feat(mcp): diff_screen_spec against a held fingerprint or the last approval"`

---

### Task 7: Tài liệu agent

**Files:**
- Modify: `docs/agent-access.md`

- [ ] **Step 1: Cập nhật.** (a) Upgrade note mới ở đầu chuỗi upgrade notes: reconnect/refetch tool list; `contentFingerprint` **không** đổi; `get_screen_spec` nhận `screenCode`/`projectId`, `outline`, `sections`, `items`, output thêm `view`, `items[].hasSpec`; tool mới `diff_screen_spec`. (b) Mục tool `diff_screen_spec`: input, output, lỗi, mốc 30 bản. (c) Sửa "Snapshot Convention": chỉ cần lưu `contentFingerprint` để diff; file markdown là tuỳ chọn. (d) Thêm `diff_screen_spec` vào bảng tool.

- [ ] **Step 2: Kiểm.** `grep -n "diff_screen_spec\|screenCode" docs/agent-access.md` có kết quả ở cả bốn chỗ trên; `grep -n "NOT \`screenCode\`" -r apps/web/src docs` không còn kết quả.

- [ ] **Step 3: Commit.** `git commit -m "docs(agent-access): screen code lookup, partial views, diff_screen_spec"`

---

### Task 8: Kiểm tra toàn nhánh

- [ ] **Step 1:** `pnpm --filter @screen-spec/shared test && pnpm --filter @screen-spec/shared typecheck` → PASS.
- [ ] **Step 2:** `pnpm --filter web lint && pnpm --filter web exec tsc --noEmit` → không lỗi mới so với `master`.
- [ ] **Step 3:** `pnpm --filter web test:unit` → PASS.
- [ ] **Step 4:** `pnpm --filter web test:mcp` → PASS toàn bộ.
- [ ] **Step 5:** `pnpm --filter web build` → thành công.
