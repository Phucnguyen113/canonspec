# Quy tắc nghiệp vụ có mã BR-n và tham chiếu dễ đọc

Ngày: 2026-10-16 · Trạng thái: đã duyệt thiết kế, chờ review spec

## Bối cảnh

So với Mormorph V2 (spec SSOT do AI sinh), spec của mình thiếu một bộ mã quy tắc mà BA, dev, QA
và khách cùng nói được ("BR-6 chỗ này sai"). Đây cũng là nền cho AC, bảng câu hỏi và truy nguồn
về sau: AC phải trỏ tới quy tắc.

Nhưng spec kiểu Mormorph khó đọc: `→ BR-27, BR-6, UI-7, C1` là viết cho máy. Người đọc phải bấm
sang xem BR-6 là gì, quay lại, rồi lát sau lại quên. Thiết kế này vừa thêm mã, vừa sửa cách đọc
để **người đọc không bao giờ phải nhớ một mã nghĩa là gì**.

Hiện trạng trong code:

- Khái niệm quy tắc đã có: Node `specScope='screen'` ("Logic nghiệp vụ"), có tên (`itemName`,
  bắt buộc ở ngôn ngữ chính), panel riêng trong viewer (`logic-panel.tsx`), backlinks, revision.
- Mã hiện là `BL-${badgeNumber}`. `badgeNumber` cấp max+1 (`spec-items-core.ts:147`) nên ổn định,
  nhưng **chung dãy với badge trên ảnh** → quy tắc mang số lổn nhổn (BL-3, BL-37, BL-52).
- Chuỗi `` `BL-…` : `#…` `` bị chép ở 6 nơi: `packages/shared/spec-graph.ts:276`,
  `apps/web/src/lib/mcp/search-tools.ts:96`, `apps/web/src/components/authoring-board.tsx` (2 chỗ),
  `apps/web/src/components/shared-spec-panel.tsx:64`, `packages/viewer/src/logic.ts:20`.
- Chip ref hiện **mã trước tên sau, kèm mã màn**: `Ad_JF_004 · BL-37 Hạn thêm…`
  (`formatRefTargetLabel`), kể cả ref cùng màn.
- Bấm ref tới item cùng màn → **nhảy** (`refAction` → `select` → `openItem`). Chỉ ref tới spec
  dùng chung mới có popover (`sharedLogic`).

## Mục tiêu

1. Mỗi quy tắc nghiệp vụ có mã `BR-n` riêng mỗi màn, liền mạch, ổn định.
2. Ở mọi chỗ một tham chiếu xuất hiện, ý nghĩa nằm ngay tại chỗ: chip hiện tên, xem nội dung mà
   không rời vị trí đọc.
3. Mã là trích dẫn: ẩn/hiện được; người đọc theo tên không bị mã làm rối.

## Ngoài phạm vi

- Acceptance criteria (spec riêng, làm sau spec này).
- Loại quy tắc `UI-n` kiểu Mormorph — hành vi UI đã nằm trong logic của từng item trên ảnh.
- Chuyển mã gõ tay trong **Excel import** thành tham chiếu (đợt sau, cần đụng import plan).
- Dải quy tắc trong chế độ Explore; "quay lại" nhiều bước.
- Bắt buộc độ dài tên quy tắc (đợt này chỉ cảnh báo mềm).

## 1. Mã BR-n

### Schema

```prisma
model Node {
  // ...
  // Số của quy tắc nghiệp vụ, hiển thị `BR-${ruleNumber}`. Chỉ cấp cho specScope='screen'.
  // Chuyển quy tắc về item trên ảnh vẫn GIỮ số (ẩn), để chuyển lại thì là BR cũ.
  ruleNumber Int?

  @@unique([screenId, ruleNumber]) // Postgres: NULL khác NULL, item trên ảnh không đụng
}
```

### Cấp số

`max(ruleNumber) của màn + 1` trong cùng transaction; đụng `P2002` thì thử lại — đúng mẫu
`shared-spec-core.ts:108`. Max tính trên mọi Node của màn còn giữ số (kể cả item đã chuyển về
trên ảnh) nên số không bị cấp lại, trừ khi xoá đúng quy tắc mang số cao nhất — giới hạn đã biết,
giống CS-xx.

Ba đường cấp số:

| Đường | Hành vi |
|---|---|
| Tạo item `specScope='screen'` (UI, MCP `create_spec_item`, Excel import) | Cấp số mới |
| Chuyển item trên ảnh → quy tắc (bulk set-scope, `spec-items-core.ts` ~387–490) | Cấp số nếu `ruleNumber` đang null; có rồi thì giữ |
| Chuyển quy tắc → item trên ảnh | Giữ nguyên `ruleNumber`, không hiển thị |

### Migration

Mỗi màn: các Node `specScope='screen'` sắp theo `badgeNumber` tăng dần → `ruleNumber` 1…n.

### Một hàm định dạng mã

`packages/shared/item-code.ts`:

```ts
export function itemCodeLabel(item: { specScope: SpecScope; badge: number; ruleNumber: number | null }): string
// screen → `BR-${ruleNumber}`; node → `#${badge}`
```

Thay cả 6 chỗ đang chép `BL-`/`#`. Viewer dùng cùng hàm qua `@screen-spec/shared`.

### Tìm kiếm

`search_spec` và ô chọn `@` mention khớp được truy vấn `BR-6` (không phân biệt hoa thường,
`BR6`/`br-6` cũng khớp) với quy tắc mang số đó trong phạm vi màn đang tìm.

### Từ vựng

- `CONTEXT.md`: thêm mục **Quy tắc nghiệp vụ** và **Mã BR-n**.
- Chrome viewer: "Logic nghiệp vụ" → "Quy tắc nghiệp vụ" (vi), "Business rules" (en),
  "業務ルール" (ja). Nhãn `logicPanelTitle`, `logicSummaryCount`, `logicPanelHint` đổi theo.
- ADR `docs/adr/0004-quy-tac-nghiep-vu-la-node-pham-vi-man.md`: vì sao không tạo entity riêng.

## 2. Chip tham chiếu và xem tại chỗ

### Bundle

`SpecBundleRefTarget` thêm các field **additive** (giữ `label` làm fallback):

```ts
name?: Loc;        // tên target, không kèm mã
code?: string;     // 'BR-6' | '#12' (node); section code; screen code (screen)
screenName?: string; // chỉ khi target ở màn khác màn của bundle
peek?: Loc;        // logic của target node — CHỈ khi exported=true
```

`peek` theo cùng nguyên tắc với `sharedLogic`: cái gì người đọc bản này không được thấy thì không
vào file. Với `audience='customer'`, `peek` đi qua cùng bước scrub nhãn spec dùng chung như
`logic` (`build-bundle.ts:82`).

Bản xuất cũ không bị ảnh hưởng: mỗi file HTML nhúng viewer của chính nó.

### Định dạng chip

Hàm thuần `refChipParts(target, fallback, lang, showCodes, currentScreenId)` trong
`packages/viewer/src/refs.ts` trả `{ name, tail? }`:

| | Mã ẩn | Mã hiện |
|---|---|---|
| Cùng màn | `Hạn thêm enterprise` | `Hạn thêm enterprise ·BR-6` |
| Khác màn | `Nút xác nhận — Thông tin JF` | `Nút xác nhận ·Ad_JF_003 #5` |

`tail` render chữ nhỏ, mờ (`.sv-ref-code`). Không chip nào bắt đầu bằng mã. Target không có
`name` (bundle cũ, spec dùng chung ở bản cho khách) → giữ cách hiện tại (`refChipLabel`).

`formatRefTargetLabel` phía app (mention picker, backlinks trong editor) đổi cùng thứ tự:
tên trước, `·mã` sau.

### Tương tác

| Thao tác | Hành vi |
|---|---|
| Rê chuột (chỉ `@media (hover: hover)`) | Popover: tên, mã, `peek`. Rời chuột → đóng. |
| Bấm / chạm | Mở khối nội dung **ngay sau chip** (span `display:block` trong đoạn) — đọc như "ngay dưới câu". Bấm lại thu; Esc đóng khối đang focus. Mở nhiều được. |
| Trong khối mở | Link **"Mở đầy đủ ↗"**: cùng màn → `openItem` (hành vi cũ); khác màn → `href`. |
| Chip bên trong khối mở | Chỉ popover khi rê, **không** mở lồng thêm tầng. |
| Sau "Mở đầy đủ" cùng màn | Nút nổi **"← Quay lại chỗ đang đọc"**: về item/quy tắc trước + vị trí cuộn cũ. Một bước; dùng xong hoặc chọn item khác thì ẩn. |
| Target không có `peek` | Như hiện tại (`href` / `select` / text). |

Chip tới spec dùng chung (`sharedLogic`) dùng chung component này — hết riêng một kiểu popover
bấm-để-mở.

Quyết định "khi nào mở được, mở ra cái gì" nằm trong hàm thuần (`refAction` mở rộng thêm loại
`peek`); component chỉ là markup — giữ nguyên tắc viewer không có DOM harness.

## 3. Nút gạt mã và dải "Quy tắc trong phần này"

### Nút gạt "Hiện mã"

- Trên thanh công cụ viewer, cạnh nút Khám phá/Bảng.
- Mặc định theo audience: `/view` (team) **bật**, bản xuất cho khách **tắt**. Bundle hiện không
  mang audience (chỉ `buildBundle` biết, `build-bundle.ts:21`), nên thêm field additive
  `SpecBundle.showCodesDefault?: boolean`, quyết lúc build — cùng tư thế "quyết lúc build, viewer
  chỉ hiển thị" như `refs`. Thiếu field (bundle cũ) → `false`.
- Nhớ theo trình duyệt: `localStorage['sv.showCodes']`, mọi đọc/ghi bọc try/catch, lỗi → mặc định.
- Khi tắt, ẩn: `tail` của chip; cột `BR-n` trong panel Quy tắc nghiệp vụ (thay bằng gạch đầu
  dòng); tag màn trên chip khác màn.
- **Không ẩn** badge `#n` trên ảnh và trong hàng chế độ Bảng — đó là số định vị trên ảnh.

### Bundle: ref đi ra

`SpecBundleRefs` thêm `outgoing: Record<string, RefKey[]>`, key `node:<id>` của item được xuất,
value là các ref trong logic của nó (bỏ trùng, giữ thứ tự xuất hiện). Tính lúc build từ cùng graph
đã dựng `incoming` — viewer không tự parse graph.

### Dải quy tắc

- Vị trí: dính ở đáy `.sv-table-pane` (chế độ Bảng). Không có ở Explore và panel Quy tắc.
- Nội dung: IntersectionObserver theo dõi các `.sv-row` đang thấy → gom `outgoing` của chúng →
  chỉ giữ target là quy tắc (`node` có `specScope='screen'`) → bỏ trùng → sắp theo BR-n.
- Mỗi mục là chip như phần 2 (popover khi rê, bấm mở trong dải).
- Rỗng → ẩn dải.
- Tối đa 2 dòng; thừa gộp `+n`, bấm thì bung. Dưới 640px: thu thành nút `📌 n quy tắc`, chạm mở.
- Chỉ tính lại khi tập hàng thấy được thay đổi (observer), không nghe `scroll`.
- Logic chọn và gộp ở hàm thuần `packages/viewer/src/rule-strip.ts`:
  `rulesInView(visibleItemIds, bundle) → RuleRef[]`, `stripOverflow(rules, maxVisible)`.

## 4. Quy ước viết, mã gõ tay, authoring, MCP

### Quy ước viết

> Câu phải tự đọc hiểu khi xoá hết mã. Mã là trích dẫn cuối câu.

```
❌  User → UI-7, BR-2
✅  User không thấy nút (không có quyền thêm) ·@BR-2
```

- Ghi vào `docs/` (hướng dẫn biên soạn) và vào MCP prompts `import_spec`, `audit_spec`.
- `audit_spec` đánh dấu dòng logic chỉ gồm ref, không có nội dung.
- Placeholder ô logic trong editor nhắc quy ước.
- Tên quy tắc > 60 ký tự (ngôn ngữ chính) → **cảnh báo mềm**, không chặn lưu: "Tên nên ngắn 3–6
  chữ — tên là thứ người đọc thấy trên chip."

Chip `@` chèn giữa câu không cần xử lý: chip hiện tên nên câu vẫn đọc được
("Nếu **[Hết hạn thêm enterprise]** thì nút tắt").

### Mã gõ tay

Text `BR-6` gõ tay (không phải chip) không có link, popover, backlink, và nút gạt không ẩn được.
**Không tự chuyển âm thầm** — "BR-6" có thể nói về màn khác hoặc tài liệu ngoài.

Hàm thuần `packages/shared/plain-rule-codes.ts`:

```ts
findPlainRuleCodes(markdown: string, rulesOfScreen: { id; ruleNumber; name: Loc }[])
  → { code: string; at: number; match?: { id; name: Loc } }[]
```

Bỏ qua mã nằm trong code span và trong nhãn của ref có sẵn (đi qua `parseSpecMarkdown`, như
`spec-graph.ts`). Biên từ: `BR-6` khớp, `ABR-6`/`BR-60` không khớp `BR-6`.

| Chỗ nhập | Xử lý |
|---|---|
| Editor (ô logic item/quy tắc) | Sau khi lưu, dải gợi ý: *"2 mã viết tay chưa thành tham chiếu: BR-6 (Hết hạn thêm enterprise), BR-9 (Điều kiện xoá) → [Chuyển thành tham chiếu]"*. Bấm → thay bằng `formatSpecRefMarkdown('node', id, name)` cho mọi ngôn ngữ chứa mã đó, lưu như một lần sửa thường (có revision). Mã không khớp quy tắc nào của màn → *"BR-99 không tồn tại ở màn này"*. Không bấm → giữ nguyên text. |
| MCP write (`create_spec_item`, `update_spec_item`) | Không tự chuyển. Response thêm `warnings: [{ code, suggestion?: { id, name } }]` để agent tự sửa bằng ref id. |
| Viewer | Không xử lý — không đoán mã lúc render. |
| Excel import | Đợt sau. |

### Authoring (`apps/web`)

- Board + panel spec dùng chung: `itemCodeLabel()`; quy tắc hiện `BR-n`, sắp theo `ruleNumber`.
- Mention picker: hiển thị định dạng mới, tìm được bằng `BR-6`.

### MCP

- `get_screen_spec` / `render-agent-spec`, `search_spec`: quy tắc mang mã `BR-n`.
- `create_spec_item` với `specScope='screen'`: response có `ruleCode`.
- Fingerprint của `render-agent-spec` đổi một lần sau migration → agent đang giữ fingerprint cũ
  bị từ chối ghi một lần, đọc lại là xong. Chấp nhận.

## Kiểm thử

**`packages/shared`**
- `itemCodeLabel`: screen/node, `ruleNumber` null ở node.
- `findPlainRuleCodes`: khớp/không khớp, biên từ, trong code span, trong nhãn ref, không tồn tại.
- Bundle refs (`spec-bundle-refs.test.ts`): `name`/`code`/`screenName` đúng; `peek` chỉ khi
  `exported`; `peek` qua scrub ở audience customer; `outgoing` đúng thứ tự, bỏ trùng, chỉ item
  được xuất.
- `formatRefTargetLabel`: tên trước, mã sau.
- `search-spec`: truy vấn `BR-6`, `br6`.

**`packages/viewer`** (hàm thuần)
- `refChipParts`: bảng 2×2 cùng/khác màn × hiện/ẩn mã; fallback bundle cũ.
- `refAction`: thêm loại `peek`; không có `peek` → hành vi cũ.
- Mặc định nút gạt theo `showCodesDefault` (thiếu → `false`); giá trị lưu ghi đè mặc định;
  storage lỗi → mặc định. Phía app: `buildBundle` đặt `true` cho team, `false` cho customer.
- `rulesInView`, `stripOverflow`.
- "Quay lại": ghi 1 bước, chọn item khác thì xoá.

**DB / integration (`apps/web`)**
- Cấp số qua 3 đường; chuyển scope qua lại giữ số; hai lần tạo đồng thời → retry P2002 ra hai
  số khác nhau.
- Migration backfill theo thứ tự badge, mỗi màn bắt đầu từ 1.
- "Chuyển thành tham chiếu" trong editor: đổi đúng mọi ngôn ngữ, tạo revision, màn đã duyệt → từ
  chối như mọi lần ghi khác.

**MCP (`pnpm test:mcp`)**
- `create_spec_item` scope screen trả `ruleCode`; `warnings` khi có mã gõ tay.
- `get_screen_spec` có `BR-n`.

## Rủi ro

- **Bundle phình vì `peek`**: mỗi target node mang thêm logic của nó. Target dedupe theo key nên
  mỗi item tối đa một bản. Chấp nhận; đo trên project lớn nhất khi làm.
- **Nghĩa "Mục spec" rộng ra**: ghi rõ trong `CONTEXT.md` và ADR 0004.
- **Người dùng quen `BL-n`**: text gõ tay `BL-n` cũ trong logic không được chuyển tự động;
  `findPlainRuleCodes` chỉ nhận `BR-`. Chấp nhận — ref thật đi theo id nên không gãy.
