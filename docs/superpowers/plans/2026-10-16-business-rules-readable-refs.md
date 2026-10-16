# Quy tắc nghiệp vụ BR-n và tham chiếu dễ đọc — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quy tắc nghiệp vụ (Node `specScope='screen'`) có mã `BR-n` riêng mỗi màn; mọi tham chiếu hiện tên trước, mã sau, xem được tại chỗ, ẩn/hiện mã được; mã gõ tay được phát hiện và đề xuất chuyển thành tham chiếu.

**Architecture:** Thêm `Node.ruleNumber` (cấp trong transaction đã khoá Screen). Mọi chỗ hiển thị mã đi qua `itemCodeLabel()` ở `packages/shared`. Bundle mang thêm dữ liệu cho chip (`name`, `code`, `screenName`, `peek`), `refs.outgoing` và `showCodesDefault` — viewer chỉ hiển thị, quyết định nằm ở hàm thuần có test.

**Tech Stack:** Prisma/Postgres 17, Next.js 16 (apps/web), Preact (packages/viewer), vitest, Playwright (MCP).

**Spec:** `docs/superpowers/specs/2026-10-16-business-rules-readable-refs-design.md` — đọc trước khi làm bất kỳ task nào. ADR: `docs/adr/0004-quy-tac-nghiep-vu-la-node-pham-vi-man.md`.

## Global Constraints

- Mã quy tắc: `BR-${ruleNumber}`; item trên ảnh: `#${badgeNumber}`. Không còn chuỗi `BL-` ở đâu (trừ fallback bundle cũ trong viewer, Task 3).
- `ruleNumber` cấp "lớn nhất của màn + 1", tính trên mọi Node của màn còn giữ số; chuyển quy tắc → item trên ảnh **giữ** số.
- Chip: tên trước, mã sau, mã chữ nhỏ mờ (`.sv-ref-code`). Không chip nào bắt đầu bằng mã.
- `peek` chỉ khi `exported=true`; với audience `customer` phải qua cùng bước scrub như `logic` (`build-bundle.ts:82`).
- Nút gạt mã: team mặc định bật, customer mặc định tắt; bundle thiếu `showCodesDefault` → `false`. Key `localStorage`: `sv.showCodes`; mọi đọc/ghi bọc try/catch.
- Nút gạt **không** ẩn badge `#n` trên ảnh và trong hàng chế độ Bảng.
- Dải quy tắc: chỉ chế độ Bảng; tối đa 2 dòng rồi `+n`; dưới 640px thu thành nút; rỗng thì ẩn; cập nhật bằng IntersectionObserver, không nghe `scroll`.
- Mã gõ tay: **không bao giờ tự chuyển âm thầm**; viewer không đoán mã lúc render; Excel import ngoài phạm vi.
- Tên quy tắc > 60 ký tự (ngôn ngữ chính): cảnh báo mềm, không chặn lưu.
- Chrome viewer: "Quy tắc nghiệp vụ" / "Business rules" / "業務ルール".
- Viewer không có DOM harness: mọi quyết định nằm trong hàm thuần có test; component chỉ là markup.
- Sau khi sửa `packages/viewer`, chạy `pnpm --filter @screen-spec/viewer build` trước khi chạy test/dev của apps/web.

## Review Focus

1. **Quy tắc đang nháp ở bản cho khách** — quy tắc `status='draft'` không được xuất, nên chip trỏ tới nó không được có `peek`, và không vào dải quy tắc. Test: Task 6.
2. **Mã sát chữ Nhật / tiếng Việt không có khoảng trắng** — `BR-6の`, `(BR-6)`, `BR-6,` phải khớp; `BR-60` không được khớp `BR-6`; `ABR-6` không khớp. Test: Task 1, Task 10.
3. **Tên quy tắc trống ở ngôn ngữ đang xem** — chip phải fallback sang ngôn ngữ khác có chữ (như `locPick`), không ra chip rỗng hay chỉ còn mã. Test: Task 7.
4. **Trình duyệt chặn storage** (private mode, iframe sandbox) — `localStorage` ném lỗi khi đọc hoặc ghi: viewer vẫn chạy với mặc định, bấm nút gạt vẫn đổi được trong phiên. Test: Task 7.
5. **Chuyển scope qua lại nhiều lần** — node → quy tắc → node → quy tắc phải ra đúng BR cũ, không cấp số mới, không đụng unique. Test: Task 2.

---

### Task 1: `itemCodeLabel` và nhận diện mã quy tắc trong truy vấn

**Files:**
- Create: `packages/shared/item-code.ts`
- Modify: `packages/shared/index.ts` (export)
- Test: `packages/shared/__tests__/item-code.test.ts`

**Interfaces:**
- Produces:
  - `itemCodeLabel(item: { specScope: string; badge: number; ruleNumber?: number | null }): string`
  - `parseRuleCodeQuery(query: string): number | null` — nhận `BR-6`, `br-6`, `BR6`, `br 6`, cho phép khoảng trắng hai đầu; mọi thứ khác → `null`.

- [ ] **Step 1: Viết test hỏng**

```ts
expect(itemCodeLabel({ specScope: 'screen', badge: 37, ruleNumber: 6 })).toBe('BR-6');
expect(itemCodeLabel({ specScope: 'node', badge: 12, ruleNumber: 3 })).toBe('#12'); // số ẩn của node đã chuyển về
expect(itemCodeLabel({ specScope: 'screen', badge: 37, ruleNumber: null })).toBe('BR-?'); // chưa migrate — không bao giờ ra BL-
expect(parseRuleCodeQuery('BR-6')).toBe(6);
expect(parseRuleCodeQuery(' br6 ')).toBe(6);
expect(parseRuleCodeQuery('br 6')).toBe(6);
expect(parseRuleCodeQuery('BR-6x')).toBeNull();
expect(parseRuleCodeQuery('ABR-6')).toBeNull();
expect(parseRuleCodeQuery('6')).toBeNull();
```

- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter @screen-spec/shared exec vitest run __tests__/item-code.test.ts` → FAIL (module not found)
- [ ] **Step 3: Cài đặt hai hàm trong `packages/shared/item-code.ts`, export từ `index.ts`**
- [ ] **Step 4: Chạy lại** → PASS
- [ ] **Step 5: Commit** — `feat(shared): itemCodeLabel and rule code query parsing`

---

### Task 2: `Node.ruleNumber` — schema, migration, cấp số

**Files:**
- Modify: `apps/web/prisma/schema.prisma` (model `Node`, quanh :316)
- Create: `apps/web/prisma/migrations/20261016120000_node_rule_number/migration.sql`
- Create: `apps/web/src/lib/spec-write/rule-number.ts`
- Modify: `apps/web/src/lib/spec-write/spec-items-core.ts` (`createSpecItemCore` :145–160, `setSpecScopeCore` :436–465)
- Modify: `apps/web/src/lib/node-dto.ts` (`NodeDTO` :20, `toNodeDTO` :83)
- Modify: `apps/web/tests/unit/support/fixtures.ts` (`createTestNode` :83 nhận `ruleNumber?`)
- Test: `apps/web/tests/unit/spec-write/rule-number.test.ts`, bổ sung `spec-items-core.test.ts`, `spec-scope-core.test.ts`

**Interfaces:**
- Produces:
  - Prisma `Node.ruleNumber Int?`, `@@unique([screenId, ruleNumber])`
  - `nextRuleNumber(tx: Prisma.TransactionClient, screenId: string): Promise<number>` — `aggregate _max ruleNumber` + 1
  - `NodeDTO.ruleNumber: number | null`

Cấp số chạy **bên trong** transaction đã gọi `assertScreenEditable` (khoá `SELECT … FOR UPDATE` trên Screen, `screen-editable.ts`), nên các lần ghi cùng màn tuần tự hoá; unique index là lưới an toàn. Không cần vòng retry như `shared-spec-core` (cái đó chạy ngoài transaction). Excel import chỉ tạo item `specScope='node'` (`excel/import.ts:178`) → không cần cấp số.

- [ ] **Step 1: Viết test hỏng** (`rule-number.test.ts`, dùng `resetUnitTestDb`, fixtures)

```ts
it('cấp BR mới khi tạo quy tắc', ...)          // 2 lần createSpecItemCore scope 'screen' → ruleNumber 1, 2
it('item trên ảnh không có số', ...)          // scope 'node' → ruleNumber null
it('chuyển node → quy tắc cấp số', ...)       // setSpecScopeCore([id], 'screen') → ruleNumber = max+1
it('chuyển qua lại giữ số cũ', ...)           // screen(3) → node → screen: vẫn 3, không đụng P2002
it('không tái dùng số còn bị giữ', ...)       // quy tắc #2 chuyển về node, tạo quy tắc mới → 3, không phải 2
it('tạo đồng thời ra số khác nhau', ...)      // Promise.all 5 lần create scope screen → {1..5}
it('chuyển hàng loạt cấp số theo thứ tự badge', ...) // 3 node badge 5,2,9 → ruleNumber theo badge 2,5,9
```

- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web exec vitest run tests/unit/spec-write/rule-number.test.ts` → FAIL
- [ ] **Step 3: Schema + migration**

Sinh khung bằng `pnpm --filter web exec prisma migrate dev --create-only --name node_rule_number` (tên thư mục theo kết quả lệnh), thêm đoạn backfill vào cuối `migration.sql` giữa hai dòng đánh dấu, rồi mới `pnpm --filter web exec prisma migrate dev`:

```sql
-- backfill:start
UPDATE "Node" n SET "ruleNumber" = r.rn
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY "screenId" ORDER BY "badgeNumber", id) AS rn
  FROM "Node" WHERE "specScope" = 'screen'
) r
WHERE n.id = r.id;
-- backfill:end
```

- [ ] **Step 4: Cài `nextRuleNumber`; gọi trong `createSpecItemCore` khi `specScope==='screen'`; trong `setSpecScopeCore` khi `scope==='screen'`, cấp cho từng node có `ruleNumber == null` theo thứ tự `badgeNumber` tăng dần (thay `updateMany` bằng update từng node cho các node cần cấp). Thêm `ruleNumber` vào `NodeDTO`, `createTestNode`.**
- [ ] **Step 5: Test backfill** — trong `rule-number.test.ts`, đọc đoạn giữa `-- backfill:start`/`-- backfill:end` của file migration, chạy bằng `prisma.$executeRawUnsafe` trên dữ liệu tạo với `ruleNumber: null`: 2 màn có quy tắc badge 7, 3, 12 → ruleNumber 2, 1, 3; màn thứ hai bắt đầu lại từ 1.
- [ ] **Step 6: Chạy** — `pnpm --filter web exec vitest run tests/unit/spec-write/` → PASS (cả các test cũ)
- [ ] **Step 7: Commit** — `feat(web): Node.ruleNumber with allocation and backfill`

---

### Task 3: Thay mọi chỗ `BL-` bằng `itemCodeLabel`, đổi chrome

**Files:**
- Modify: `packages/shared/spec-graph.ts` (`SpecGraphNode` :114 thêm `ruleNumber: number | null`; `describeIn` :276)
- Modify: `apps/web/src/lib/spec-graph/load-graph.ts` (`nodeSelect` :28–36, map :57)
- Modify: `apps/web/src/lib/mcp/search-tools.ts:96`
- Modify: `apps/web/src/components/authoring-board.tsx` (:1207, :1797; `logicItems` :393 sắp theo `ruleNumber`)
- Modify: `apps/web/src/components/shared-spec-panel.tsx:64` (+ nguồn dữ liệu của `member` thêm `ruleNumber`)
- Modify: `packages/shared/specbundle.schema.ts` (`SpecLogicItem` :161 thêm `ruleNumber?: number`)
- Modify: `apps/web/src/lib/build-bundle.ts` (:123–130 đặt `ruleNumber`)
- Modify: `packages/viewer/src/logic.ts` (`logicBadgeLabel` → `logicCodeLabel(item: SpecLogicItem): string`; sắp theo `ruleNumber` khi có)
- Modify: `packages/viewer/src/logic-panel.tsx:45`
- Modify: `packages/shared/render-agent-spec.ts` (`AgentSpecItem` :77 thêm `ruleNumber?`; heading :356 dùng `itemCodeLabel`), `apps/web/src/lib/agent-spec/build-input.ts` (đưa `ruleNumber` vào input)
- Modify: `packages/viewer/src/i18n.ts` (vi :73, en :114, ja :155: `logicPanelTitle`, `logicSummaryCount`, `logicPanelHint`)
- Test: `packages/shared/__tests__/spec-graph.test.ts`, `render-agent-spec.test.ts`, `packages/viewer/src/__tests__/logic.test.ts`, `apps/web/tests/unit/build-bundle.test.ts`

**Interfaces:**
- Consumes: `itemCodeLabel` (Task 1), `NodeDTO.ruleNumber` (Task 2)
- Produces: `SpecGraphNode.ruleNumber`, `SpecLogicItem.ruleNumber?`, `logicCodeLabel(item)` — `BR-${ruleNumber}`, fallback `BL-${badge}` chỉ khi bundle cũ thiếu `ruleNumber`

- [ ] **Step 1: Sửa/viết test hỏng**
  - `spec-graph.test.ts`: target của quy tắc có `prefix` chứa `BR-6`, không chứa `BL-`.
  - `render-agent-spec.test.ts`: heading quy tắc là `### BR-6 …`; item trên ảnh vẫn `### #12 …`.
  - `logic.test.ts`: `logicCodeLabel({ruleNumber: 6, badge: 37})` → `BR-6`; thiếu `ruleNumber` → `BL-37`; `selectLogicItems` sắp theo `ruleNumber`.
  - `build-bundle.test.ts`: `bundle.logic[0].ruleNumber` đúng.
- [ ] **Step 2: Chạy, thấy hỏng** — các lệnh vitest của từng package (xem Task 1/2)
- [ ] **Step 3: Cài đặt theo danh sách file.** Chrome mới:
  - vi: `logicPanelTitle: n => \`Quy tắc nghiệp vụ (${n})\``, `logicSummaryCount: n => \`Quy tắc nghiệp vụ: ${n}\``
  - en: `Business rules (${n})`, `Business rules: ${n}`
  - ja: `業務ルール（${n}）`, `業務ルール: ${n} 件`
  - `logicPanelHint` giữ nguyên chữ hiện tại ở cả 3 ngôn ngữ.
  - `buildAgentSpecJson` (`render-agent-spec.ts:507`): item quy tắc thêm `ruleCode: 'BR-6'`; test trong `render-agent-spec.test.ts`.
- [ ] **Step 4: Kiểm không sót** — `grep -rn "BL-" apps/web/src packages/shared packages/viewer/src --include='*.ts' --include='*.tsx' | grep -v __tests__` chỉ còn fallback trong `logic.ts`
- [ ] **Step 5: Chạy toàn bộ** — `pnpm --filter @screen-spec/shared test && pnpm --filter @screen-spec/viewer test && pnpm --filter web test:unit` → PASS
- [ ] **Step 6: Commit** — `feat: show business rules as BR-n everywhere`

---

### Task 4: Tìm bằng mã `BR-6`

**Files:**
- Modify: `packages/shared/spec-graph.ts` (`searchRefTargets` :507; `SpecRefTarget` :164 thêm `ruleNumber?: number | null`, đặt trong `describeIn`)
- Modify: `packages/shared/search-spec.ts` (`SearchSpecRow` :81 thêm `ruleNumber?: number | null`; `searchSpecItems` :190)
- Modify: `apps/web/src/lib/mcp/search-tools.ts` (đổ `ruleNumber` vào row)
- Test: `packages/shared/__tests__/spec-graph.test.ts`, `search-spec.test.ts`

**Interfaces:**
- Consumes: `parseRuleCodeQuery` (Task 1)

Khi `parseRuleCodeQuery(term)` ra số `n`: target/row là quy tắc có `ruleNumber === n` được coi là khớp (điểm cao nhất), ngoài cách khớp chữ hiện có. Không đổi cách khớp cho truy vấn khác.

- [ ] **Step 1: Test hỏng** — `searchRefTargets(targets, 'br6')` trả quy tắc BR-6 đứng đầu; không trả BR-60; truy vấn `BR-6` trong `searchSpecItems` trả đúng row; truy vấn `hạn thêm` vẫn như cũ.
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(shared): find rules by BR code`

---

### Task 5: Nhãn ref phía app — tên trước, mã sau

**Files:**
- Modify: `packages/shared/spec-graph.ts` (`formatRefTargetLabel` :226)
- Test: `packages/shared/__tests__/spec-graph.test.ts`

**Interfaces:**
- Produces: `formatRefTargetLabel(target, language, languages): string` → `` `${name} ·${prefix}` `` (prefix rỗng → chỉ tên). Signature giữ nguyên; mọi caller (`spec-editor-toolbar.tsx:163`, `spec-ref-node.tsx:28`, `spec-markdown-field.tsx:77`, `spec-bundle-refs.ts:38`) tự đổi theo.

- [ ] **Step 1: Test hỏng** — node quy tắc: `Hạn thêm enterprise ·Ad_JF_004 · BR-6`; screen: `Thông tin JF ·Ad_JF_003`; tên trống ở `language` → fallback ngôn ngữ khác (hành vi `resolveName` hiện có).
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt; sửa các test cũ đang khẳng định thứ tự mã-trước**
- [ ] **Step 4: Chạy** `pnpm --filter @screen-spec/shared test` → PASS
- [ ] **Step 5: Commit** — `feat(shared): name-first ref labels`

---

### Task 6: Bundle — `name`/`code`/`screenName`/`peek`, `outgoing`, `showCodesDefault`

**Files:**
- Modify: `packages/shared/specbundle.schema.ts` (`SpecBundleRefTarget` :174, `SpecBundleRefs` :198, `SpecBundle` :203)
- Modify: `packages/shared/spec-bundle-refs.ts` (`buildSpecBundleRefs` :32)
- Modify: `apps/web/src/lib/build-bundle.ts` (:48, :150–157)
- Test: `packages/shared/__tests__/spec-bundle-refs.test.ts`, `apps/web/tests/unit/build-bundle.test.ts`

**Interfaces:**
- Consumes: `itemCodeLabel`, `SpecRefTarget.ruleNumber`
- Produces (tất cả optional, additive):
  - `SpecBundleRefTarget.name?: Loc`, `.code?: string` (node cùng màn: `itemCodeLabel`, VD `BR-6`; node khác màn: `` `${screenCode} ${itemCodeLabel}` ``, VD `Ad_JF_003 #5`; section: section code; screen: screen code), `.screenName?: string` (chỉ khi `screenId !== input.screenId`), `.peek?: Loc` (node, chỉ khi `exported`; customer → scrub như `sharedLogic`), `.isRule?: boolean` (node `specScope==='screen'`)
  - `SpecBundleRefs.outgoing: Record<string, RefKey[]>` — key `node:<id>` cho mọi id trong `bundleNodeIds` **và** id quy tắc được xuất; value bỏ trùng, giữ thứ tự xuất hiện trong logic ngôn ngữ chính rồi các ngôn ngữ còn lại
  - `SpecBundle.showCodesDefault?: boolean` — `buildBundle` đặt `refs?.audience === 'team'`

`buildSpecBundleRefs` hiện nhận `texts: readonly LocMap[]`; để tính `outgoing` theo item cần biết text thuộc item nào → đổi thành `texts: readonly { key: string; logic: LocMap }[]` và cập nhật caller ở `build-bundle.ts`.

- [ ] **Step 1: Test hỏng** (`spec-bundle-refs.test.ts`)
  - target quy tắc cùng màn: `name`, `code: 'BR-6'`, không `screenName`, có `peek`, `isRule: true`
  - target item màn khác: `screenName` = tên màn đó
  - **quy tắc `status='draft'`** (không exported): không có `peek` — Review Focus 1
  - audience customer: `peek` chứa ref tới spec dùng chung đã bị scrub nhãn (so với cách `sharedLogic` đang được scrub)
  - `outgoing['node:A']` = `['node:R6', 'node:R2']` khi logic A nhắc R6 rồi R2 rồi R6
- [ ] **Step 2: Test hỏng** (`build-bundle.test.ts`) — team → `showCodesDefault: true`; customer → `false`
- [ ] **Step 3: Chạy, thấy hỏng**
- [ ] **Step 4: Cài đặt**
- [ ] **Step 5: Chạy** shared + `web test:unit` → PASS
- [ ] **Step 6: Commit** — `feat: bundle carries ref names, peek text, outgoing refs, code default`

---

### Task 7: Viewer — chip tên trước, nút gạt "Hiện mã"

**Files:**
- Modify: `packages/viewer/src/refs.ts` (thêm `refChipParts`), `packages/viewer/src/ref-chip.tsx`
- Create: `packages/viewer/src/show-codes.ts`
- Modify: `packages/viewer/src/refs-context.ts` (thêm `showCodes: boolean`)
- Modify: `packages/viewer/src/App.tsx` (state + nút trong `.sv-toolbar` cạnh `.sv-mode-switch` :128–147; truyền vào context :97)
- Modify: `packages/viewer/src/logic-panel.tsx` (ẩn mã → gạch đầu dòng)
- Modify: `packages/viewer/src/i18n.ts` (`showCodes`: vi "Hiện mã", en "Show codes", ja "コード表示")
- Modify: `packages/viewer/src/styles.ts` (`.sv-ref-code`: nhỏ hơn, mờ; `.sv-codes-toggle`)
- Test: `packages/viewer/src/__tests__/refs.test.ts`, `show-codes.test.ts`

**Interfaces:**
- Consumes: bundle fields Task 6
- Produces:
  - `refChipParts(target: SpecBundleRefTarget | undefined, fallback: string, lang: string, showCodes: boolean, sharedRuleLabel: string): { name: string; tail?: string }`
  - `initialShowCodes(bundle: SpecBundle, storage: Pick<Storage, 'getItem'> | null): boolean`
  - `persistShowCodes(value: boolean, storage: Pick<Storage, 'setItem'> | null): void` — nuốt mọi lỗi

`refChipParts`: không có `target.name` → `{ name: refChipLabel(...) }` (hành vi cũ). Có → `name = locPick(target.name, lang)`; mã hiện → `tail = target.code` (Task 6 đã gồm mã màn cho target khác màn); mã ẩn và có `screenName` → `name = \`${name} — ${screenName}\``.

- [ ] **Step 1: Test hỏng** (`refs.test.ts`) — bảng 2×2:
  - cùng màn, ẩn → `{ name: 'Hạn thêm enterprise' }`; hiện → `{ name, tail: 'BR-6' }`
  - khác màn, ẩn → `{ name: 'Nút xác nhận — Thông tin JF' }`; hiện → `{ name: 'Nút xác nhận', tail: 'Ad_JF_003 #5' }`
  - `name` trống ở `lang` → lấy ngôn ngữ khác có chữ — Review Focus 3
  - target không có `name` (bundle cũ) → nhãn cũ
- [ ] **Step 2: Test hỏng** (`show-codes.test.ts`)
  - `showCodesDefault: true`, storage rỗng → `true`; bundle thiếu field → `false`
  - storage `'0'` ghi đè default `true` → `false`
  - `getItem` ném lỗi → default; `persistShowCodes` với `setItem` ném lỗi → không ném — Review Focus 4
- [ ] **Step 3: Chạy, thấy hỏng** — `pnpm --filter @screen-spec/viewer exec vitest run src/__tests__/refs.test.ts src/__tests__/show-codes.test.ts`
- [ ] **Step 4: Cài đặt** (App truyền `window.localStorage` bọc try/catch khi lấy, `null` nếu ném)
- [ ] **Step 5: Chạy viewer test + build** — `pnpm --filter @screen-spec/viewer test && pnpm --filter @screen-spec/viewer build` → PASS
- [ ] **Step 6: Kiểm bằng mắt** — `pnpm dev`, mở `/vi/.../view` một màn có quy tắc: chip hiện tên, gạt tắt/bật đổi đúng, badge `#n` không đổi; reload giữ lựa chọn
- [ ] **Step 7: Commit** — `feat(viewer): name-first ref chips with code toggle`

---

### Task 8: Viewer — xem tại chỗ (popover, mở dưới câu, "Mở đầy đủ", "Quay lại")

**Files:**
- Modify: `packages/viewer/src/refs.ts` (`refAction` thêm `{ type: 'peek'; follow: RefAction }`)
- Modify: `packages/viewer/src/ref-chip.tsx`
- Create: `packages/viewer/src/return-point.ts`
- Modify: `packages/viewer/src/refs-context.ts` (thêm `nested: boolean`, `followFromPeek(nodeId)`)
- Modify: `packages/viewer/src/App.tsx` (điểm quay lại 1 bước + nút nổi)
- Modify: `packages/viewer/src/i18n.ts` (`openFull`: "Mở đầy đủ ↗" / "Open full ↗" / "全文を開く ↗"; `backToReading`: "← Quay lại chỗ đang đọc" / "← Back to where you were" / "← 読んでいた位置に戻る")
- Modify: `packages/viewer/src/styles.ts` (`.sv-ref-peek` popover, `.sv-ref-expand` `display:block`, `.sv-return-pill`; popover chỉ trong `@media (hover: hover)`)
- Test: `packages/viewer/src/__tests__/refs.test.ts`, `return-point.test.ts`

**Interfaces:**
- Consumes: `target.peek`, `target.sharedLogic`, `refChipParts` (Task 7)
- Produces:
  - `refAction(target, id, currentScreenId): RefAction` — có `peek` (node) hoặc `sharedLogic` (shared) → `{ type: 'peek', follow }` với `follow` là hành vi cũ (`select`/`href`/`none`); không có → như cũ. Bỏ loại `popover` cũ.
  - `type ReturnPoint = { mode: 'explore' | 'table'; designId: string | null; nodeId: string | null; scrollTop: number }`
  - `recordReturn(current: ReturnPoint): ReturnPoint`, `shouldClearReturn(point: ReturnPoint | null, selectedNodeId: string | null, followedNodeId: string): boolean` — xoá khi người đọc chọn item khác item vừa mở đầy đủ

Chip trong khối mở (`ctx.nested === true`) chỉ có popover khi rê, bấm không mở thêm khối. Esc đóng khối đang chứa focus.

- [ ] **Step 1: Test hỏng** (`refs.test.ts`)
  - node có `peek` cùng màn → `{ type: 'peek', follow: { type: 'select', nodeId } }`
  - node có `peek` khác màn → `follow.type === 'href'`
  - shared có `sharedLogic` → `peek` với `follow: { type: 'none' }`
  - node không có `peek` → `select` như cũ; broken → `none`
- [ ] **Step 2: Test hỏng** (`return-point.test.ts`) — `recordReturn` giữ đúng 4 field; chọn item khác → `shouldClearReturn` true; chọn lại đúng item vừa mở → false
- [ ] **Step 3: Chạy, thấy hỏng**
- [ ] **Step 4: Cài đặt**
- [ ] **Step 5: Chạy test + build viewer** → PASS
- [ ] **Step 6: Kiểm bằng mắt** — chế độ Bảng: rê chip ra popover; bấm mở khối ngay dưới câu, bấm lại thu; trong khối bấm "Mở đầy đủ" → nhảy tới quy tắc, hiện nút "Quay lại", bấm → về đúng hàng và vị trí cuộn; chip trong khối không mở lồng; thiết bị cảm ứng (DevTools mobile) không có popover, chạm là mở khối
- [ ] **Step 7: Commit** — `feat(viewer): peek refs in place with one-step return`

---

### Task 9: Viewer — dải "Quy tắc trong phần này"

**Files:**
- Create: `packages/viewer/src/rule-strip.ts`, `packages/viewer/src/rule-strip-view.tsx`
- Modify: `packages/viewer/src/modes/table.tsx` (observer trên `rowRefs.current` :216–226; render dải cuối `.sv-table-pane` :194)
- Modify: `packages/viewer/src/i18n.ts` (`ruleStripTitle`: "Quy tắc trong phần này" / "Rules in view" / "この部分のルール"; `ruleStripCompact: n => \`📌 ${n} quy tắc\`` / `` `📌 ${n} rules` `` / `` `📌 ルール ${n} 件` ``; `ruleStripMore: n => \`+${n}\``)
- Modify: `packages/viewer/src/styles.ts` (`.sv-rule-strip` sticky bottom, giới hạn 2 dòng; `@media (max-width: 639px)` dạng nút)
- Test: `packages/viewer/src/__tests__/rule-strip.test.ts`

**Interfaces:**
- Consumes: `refs.outgoing`, `target.isRule`, chip Task 7–8
- Produces:
  - `rulesInView(visibleNodeIds: readonly string[], bundle: SpecBundle): string[]` — RefKey của quy tắc, bỏ trùng, sắp theo `ruleNumber` (lấy từ `bundle.logic`)
  - `stripOverflow<T>(items: readonly T[], maxVisible: number): { shown: T[]; hidden: number }`

`maxVisible` do component đo (số chip vừa 2 dòng); hàm thuần chỉ cắt. Observer: một `IntersectionObserver` cho mọi hàng, root là `.sv-table-pane`; tạo lại khi danh sách hàng đổi; `disconnect` khi unmount.

- [ ] **Step 1: Test hỏng**
  - hàng A nhắc BR-6, BR-2; hàng B nhắc BR-2 và item #5 → `['node:R2', 'node:R6']` (bỏ trùng, bỏ ref không phải quy tắc, sắp theo số)
  - không hàng nào nhắc quy tắc → `[]`
  - ref tới quy tắc không có trong `bundle.logic` (không được xuất) → bỏ
  - `stripOverflow([a,b,c,d,e], 3)` → `{ shown: [a,b,c], hidden: 2 }`; `maxVisible >= length` → `hidden: 0`
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy test + build viewer** → PASS
- [ ] **Step 5: Kiểm bằng mắt** — cuộn danh sách: dải đổi theo hàng đang thấy; màn không có quy tắc: không có dải; >2 dòng: hiện `+n`, bấm bung; thu cửa sổ < 640px: thành nút `📌 n quy tắc`
- [ ] **Step 6: Commit** — `feat(viewer): sticky rules-in-view strip in table mode`

---

### Task 10: Phát hiện mã gõ tay

**Files:**
- Create: `packages/shared/plain-rule-codes.ts`
- Modify: `packages/shared/index.ts`
- Test: `packages/shared/__tests__/plain-rule-codes.test.ts`

**Interfaces:**
- Produces:
  - `type PlainRuleCodeHit = { code: string; ruleNumber: number; match?: { id: string; name: LocMap } }`
  - `findPlainRuleCodes(markdown: string, rules: readonly { id: string; ruleNumber: number; name: LocMap }[]): PlainRuleCodeHit[]` — mỗi mã một lần, theo thứ tự xuất hiện
  - `linkPlainRuleCodes(markdown: string, hits: readonly PlainRuleCodeHit[], labelFor: (hit) => string): string` — chỉ thay hit có `match`, bằng `formatSpecRefMarkdown('node', match.id, labelFor(hit))`

Duyệt qua `parseSpecMarkdown` (như `spec-graph.ts`) để chỉ xét node text: bỏ code span và nhãn của ref có sẵn. Biên: trước `B` không phải chữ/số Latin, sau số không phải chữ số; ký tự CJK/dấu câu được coi là biên. Phân biệt hoa thường: chỉ nhận `BR-` (hoa) để không bắt nhầm chữ thường trong văn xuôi.

- [ ] **Step 1: Test hỏng**
  - `'Xem BR-6 và BR-9.'` với rules {6, 9} → 2 hit có `match`
  - `'BR-6の期限'`, `'(BR-6)'`, `'BR-6,'` → khớp — Review Focus 2
  - `'BR-60'` với rule 6 → hit `ruleNumber: 60`, không `match`; `'ABR-6'` → không hit — Review Focus 2
  - `` '`BR-6`' `` → không hit; `'[@Hạn ·BR-6](spec:node/r6)'` → không hit
  - `'BR-99'` không tồn tại → hit không `match`
  - `linkPlainRuleCodes` thay đúng chỗ, giữ nguyên `BR-99`, chạy lại `findPlainRuleCodes` trên kết quả → chỉ còn `BR-99`
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(shared): detect and link hand-typed BR codes`

---

### Task 11: Mã gõ tay trong editor và MCP; trả `ruleCode`

**Files:**
- Modify: `apps/web/src/lib/spec-write/spec-detail-core.ts` (`SaveSpecDetailCoreData` thêm `plainRuleCodes: PlainRuleCodeHit[]`, tính sau khi lưu trên logic ngôn ngữ chính + mọi ngôn ngữ, gộp theo mã)
- Create: `apps/web/src/lib/spec-write/link-rule-codes-core.ts`
- Modify: `apps/web/src/lib/actions/spec-detail.ts` (action `linkPlainRuleCodes(nodeId)`)
- Modify: `apps/web/src/components/spec-form-modal.tsx` (dải gợi ý sau khi lưu)
- Modify: `apps/web/src/lib/mcp/write-tools.ts` (`registerUpdateSpecItem` :157 → `warnings`; `registerCreateSpecItem` :235 → `ruleCode`; cập nhật `writeResultSchema` :132 cho field optional)
- Modify: `apps/web/messages/{vi,en,ja}.json`
- Test: `apps/web/tests/unit/spec-write/link-rule-codes-core.test.ts`, `apps/web/tests/mcp/write-content-tools.test.ts`

**Interfaces:**
- Consumes: `findPlainRuleCodes`, `linkPlainRuleCodes` (Task 10), `itemCodeLabel`, `formatRefTargetLabel` (Task 5)
- Produces:
  - `linkPlainRuleCodesCore(actor: SessionUser, nodeId: string): Promise<ActionResult<SaveSpecDetailCoreData>>` — đọc logic mọi ngôn ngữ, link các hit có `match` (nhãn = `formatRefTargetLabel` theo từng ngôn ngữ), lưu **qua `saveSpecDetailCore`** (để có revision + khoá màn đã duyệt). Không có gì để link → `{ success: false, error }`.
  - MCP update response: `warnings?: { code: string; suggestion?: { id: string; name: string } }[]` (tên theo ngôn ngữ chính)
  - MCP create response: `ruleCode?: string` khi `specScope==='screen'`

Dải gợi ý (copy chốt trong spec): "{n} mã viết tay chưa thành tham chiếu: BR-6 (Hết hạn thêm enterprise), … → [Chuyển thành tham chiếu]"; mã không khớp: "BR-99 không tồn tại ở màn này". Thêm en/ja tương đương trong messages.

- [ ] **Step 1: Test hỏng** (`link-rule-codes-core.test.ts`)
  - logic vi `'User không thấy nút BR-2'`, en `'User cannot see BR-2'` → cả hai thành ref tới quy tắc BR-2; tạo 1 `SpecRevision`
  - `BR-99` giữ nguyên
  - màn `approved` → từ chối như `saveSpecDetailCore`
  - `saveSpecDetailCore` trả `plainRuleCodes` khi logic có `BR-2` gõ tay
- [ ] **Step 2: Test hỏng** (`write-content-tools.test.ts`) — `create_spec_item` scope screen → `ruleCode` dạng `/^BR-\d+$/`; `update_spec_item` với logic chứa `BR-1` gõ tay → `warnings[0].code === 'BR-1'` và logic **không** bị đổi
- [ ] **Step 3: Chạy, thấy hỏng** — `pnpm --filter web exec vitest run tests/unit/spec-write/link-rule-codes-core.test.ts`; `pnpm --filter web test:mcp -- write-content-tools`
- [ ] **Step 4: Cài đặt**
- [ ] **Step 5: Chạy lại cả hai** → PASS
- [ ] **Step 6: Kiểm bằng mắt** — sửa logic một item, gõ `BR-1`, lưu → dải gợi ý hiện; bấm chuyển → chip hiện tên; lịch sử có revision mới
- [ ] **Step 7: Commit** — `feat(web): suggest linking hand-typed BR codes; MCP ruleCode and warnings`

---

### Task 12: Quy ước viết — prompts, editor, cảnh báo tên dài, tài liệu

**Files:**
- Modify: `apps/web/src/lib/mcp/prompts.ts` (`WRITE_GROUND_RULES` :68 thêm quy ước; `auditSpecScript` :195 thêm bước đánh dấu dòng logic chỉ gồm ref)
- Modify: `apps/web/src/components/spec-markdown-field.tsx` (placeholder) hoặc nơi `SpecFormModal` truyền placeholder (`spec-form-modal.tsx:690`)
- Modify: `apps/web/src/components/spec-form-modal.tsx` (cảnh báo khi item `specScope==='screen'` và tên ngôn ngữ chính > 60 ký tự)
- Modify: `apps/web/messages/{vi,en,ja}.json`
- Create: `docs/quy-uoc-viet-spec.md`
- Modify: `CONTEXT.md` (bỏ câu "mã BR-n chưa có trong code"; `_Code_ (dự kiến)` → `_Code_`)
- Test: `apps/web/tests/unit/mcp/prompts.test.ts` (tạo nếu chưa có)

**Interfaces:**
- Produces: `isRuleNameTooLong(name: LocMap, primaryLanguage: string): boolean` trong `packages/shared/item-code.ts` (ngưỡng 60, đếm bằng `[...str].length` để chữ Nhật/emoji đếm đúng) + test trong `item-code.test.ts`

Nội dung quy ước (chép nguyên vào `WRITE_GROUND_RULES` và `docs/quy-uoc-viet-spec.md`):

> Câu phải tự đọc hiểu khi xoá hết mã. Mã là trích dẫn cuối câu.
> ❌ `User → UI-7, BR-2` ✅ `User không thấy nút (không có quyền thêm) ·@BR-2`
> Tham chiếu quy tắc bằng `@` (theo id), không gõ tay `BR-n`.

Cảnh báo tên: "Tên nên ngắn 3–6 chữ — tên là thứ người đọc thấy trên chip." (vi; en/ja tương đương). Không chặn lưu.

- [ ] **Step 1: Test hỏng** — `isRuleNameTooLong` với 60 ký tự → false, 61 → true, 61 ký tự Nhật → true; prompt `import_spec`/`audit_spec` text chứa câu "Mã là trích dẫn cuối câu"
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt + viết docs + sửa CONTEXT.md**
- [ ] **Step 4: Chạy** shared + `web test:unit` → PASS
- [ ] **Step 5: Commit** — `docs+feat: writing convention for rule references`

---

### Task 13: Kiểm toàn nhánh

- [ ] **Step 1:** `pnpm --filter @screen-spec/viewer build && pnpm test && pnpm --filter web test:unit && pnpm test:mcp && pnpm lint && pnpm build` → tất cả PASS
- [ ] **Step 2: Đo kích thước bundle** — xuất ZIP project lớn nhất trong DB dev trước/sau nhánh (checkout `master` để đo "trước"); ghi chênh lệch (KB, %) vào mô tả PR. Tăng > 20% → báo lại trước khi merge (spec: rủi ro `peek`).
- [ ] **Step 3: Kiểm bản xuất cho khách** — mở một file HTML xuất: mã mặc định ẩn; bật lên thấy `BR-n`; không có mã `CS-xx` nào; quy tắc nháp không xuất hiện trong popover.
- [ ] **Step 4: Commit nếu có sửa**
