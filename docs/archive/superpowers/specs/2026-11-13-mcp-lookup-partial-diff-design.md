# MCP: tra màn theo mã, đọc một phần, diff spec

Ngày: 2026-11-13 · Trạng thái: đã duyệt thiết kế, chờ review spec

## Bối cảnh

Một agent dùng MCP spec-tool để implement màn đã góp ý ba điểm:

1. **Không tra được màn bằng mã.** Phiên nào cũng phải `list_projects` → `list_screens` →
   `get_screen_spec`, hai lượt gọi thừa. Description của `get_screen_spec` phải dặn riêng
   "NOT `screenCode`", tức agent đã thử dùng mã trước.
2. **Không đọc được một phần màn.** Màn lớn như `Ad_CL_003-edit` (183 item) trả về một khối rất
   lớn, tốn context. Không có cách lấy một section, một item, hay xem dàn ý.
3. **Không có diff.** `contentFingerprint` chỉ báo spec đã đổi, không báo đổi chỗ nào. Snapshot
   Convention hiện tại (`docs/agent-access.md`) bắt agent nhận lại cả màn vào context, ghi ra
   file rồi tự so — đắt đúng chỗ agent phàn nàn. `SpecRevision` có snapshot từng node nhưng bị
   cascade-delete theo node (mất item đã xoá) và không ghi thay đổi cấp màn (section, include,
   anchor, status).

## Đã chốt

- Làm cả ba, chỉ trong MCP và DB; không đổi UI web.
- Diff so với mốc **fingerprint** agent đang giữ; dự phòng **lần approve gần nhất**.
- Snapshot lưu trong Postgres, bảng mới. Giữ **30 bản gần nhất mỗi màn**; bản lúc approve giữ
  vĩnh viễn. Dọn ngay lúc ghi, không cron.
- `contentFingerprint` **không đổi** cách tính.

## Ngoài phạm vi

- Tra theo mã cho các tool khác (`get_design_image`, `list_node_comments`…): vẫn dùng id.
- Phân trang theo số item.
- Diff theo dòng cho `logic` (trả nguyên văn trước/sau; thêm sau nếu cần).
- Diff cho AC, fixture, flow, comment, `referencedBy` — đều nằm ngoài fingerprint.
- Giao diện xem lịch sử snapshot trên web.

## 1. Tra màn theo mã (`get_screen_spec`, `diff_screen_spec`)

Input:

- `screenDbId?: string` — như hiện tại.
- `screenCode?: string` — `Screen.screenId`, so khớp chính xác (phân biệt hoa thường).
- `projectId?: string` — thu hẹp phạm vi tìm theo mã.

Đúng một trong `screenDbId` / `screenCode`. Thiếu cả hai hoặc có cả hai → business error
`pass exactly one of screenDbId or screenCode`. Kiểm tra lúc chạy, không dùng zod `refine`
(inputSchema MCP phải là object phẳng).

Tra theo mã (helper `resolveScreenRef` trong `src/lib/mcp/`):

- Phạm vi = `accessibleProjectIds(actor)` (+ `projectId` nếu có). Không bao giờ tìm ngoài
  phạm vi, để lỗi không lộ màn ở project user không có quyền. `projectId` ngoài phạm vi trả đúng
  thông báo của project không tồn tại.
- 0 kết quả → `unknown screen code "<code>" -- call list_screens for valid codes`.
- 1 kết quả → lấy `screen.id`, đi tiếp như `screenDbId` (vẫn qua `mcpAuthorize`).
- Nhiều kết quả → business error liệt kê `{ projectId, projectName, screenDbId }` từng màn,
  dặn gọi lại kèm `projectId`.

Sửa description: bỏ câu "NOT `screenCode`", nói rõ hai cách gọi.

## 2. Đọc một phần màn (`get_screen_spec`)

Input thêm:

- `outline?: boolean` — chỉ dàn ý.
- `sections?: string[]` — section id hoặc `code`.
- `items?: (number | string)[]` — badge hoặc node id.

Ngữ nghĩa:

- `sections` và `items` lấy **hợp**: item thuộc một section được chọn hoặc nằm trong `items`.
  Phần tử không khớp → business error nêu phần tử sai; với `sections` liệt kê section hợp lệ
  (`code`, tên), với `items` gợi ý gọi `outline: true` (danh sách badge có thể rất dài).
  Chuỗi toàn chữ số trong `items` không khớp id nào thì được hiểu là badge.
- `outline: true` có thể đi cùng bộ lọc. Mỗi item chỉ còn `id`, `badge`, `ruleCode`,
  `itemType`, `name`, `sectionId`, `anchorStatus`, `status`, `specScope`, `url`, cộng
  `hasSpec: boolean`; bỏ `spec`, `bbox`, `designId`, `figmaNodeId`, `references`, `referencedBy`.
- `sections`, `designs`, `flows`, `acceptanceCriteria`, `counts` luôn trả đầy đủ (counts tính
  trên cả màn).
- `contentFingerprint` luôn của **cả màn** — nó là cổng ghi đè cho write tool, không được tính
  trên phần đã lọc.
- Thêm `view: { partial: boolean, outline: boolean, shownItems: number, totalItems: number }`
  vào output (cả JSON lẫn markdown). Markdown có dòng đầu nói rõ đây là bản một phần.
- outputSchema: các field item bị bỏ ở outline vốn đã optional hoặc được nới thành optional;
  thêm `hasSpec` optional. Xác minh schema strict vẫn qua với cả ba chế độ.

Description gợi ý: màn nhiều item thì gọi `outline: true` trước, rồi lấy section/item cần.

## 3. Diff

### Bảng

```prisma
model ScreenSnapshot {
  id          String   @id @default(cuid())
  screenId    String
  fingerprint String
  data        Json     // AgentSpecInput chuẩn hoá, bỏ generatedAt/contentFingerprint
  pinned      Boolean  @default(false) // true = chụp lúc approve, không bị dọn
  createdAt   DateTime @default(now())
  screen      Screen   @relation(fields: [screenId], references: [id], onDelete: Cascade)

  @@unique([screenId, fingerprint])
  @@index([screenId, pinned, createdAt])
}
```

Lưu `AgentSpecInput` (đủ mọi ngôn ngữ) thay vì JSON đã render: đúng dữ liệu được hash ra
fingerprint, và diff render được theo `locale` bất kỳ.

### Ghi snapshot

Một helper `recordScreenSnapshot(client, input, { pinned })` trong `src/lib/agent-spec/`:

1. `INSERT ... ON CONFLICT (screenId, fingerprint) DO NOTHING`; nếu `pinned` thì
   `DO UPDATE SET pinned = true`.
2. Nếu vừa chèn dòng mới: xoá các dòng `pinned = false` của màn đó ngoài 30 bản mới nhất.

Điểm gọi:

| Nơi | Client | pinned | Ghi chú |
|---|---|---|---|
| `get_screen_spec` | prisma | false | Không `await` trước khi trả; lỗi chỉ log. Dùng chính `agentInput` đã dựng. |
| Tính `newFingerprint` sau ghi (`screenFingerprint` lần gọi sau mutate) | tx | false | Cùng transaction, nên snapshot khớp đúng dữ liệu commit. Lần gọi kiểm tra trước mutate không ghi. |
| Approve (`review-core` / `review-subject-core`, cả UI lẫn MCP) | tx | true | Dựng input bằng tx sau khi đổi status. |

`screenFingerprint` thêm tham số `{ record?: boolean }` (mặc định false); các chỗ tính
`newFingerprint` truyền `true`.

### Tool `diff_screen_spec`

Input: `screenDbId | screenCode` (+ `projectId?`), đúng một trong `sinceFingerprint` /
`sinceApproved: true`, `locale?`, `format?: "markdown" | "json"`. Quyền: như `get_screen_spec`.

Xử lý:

- `sinceFingerprint` không có snapshot → business error: baseline không còn (đã bị dọn hoặc chưa
  từng được ghi), gợi ý `sinceApproved: true`, nói rõ màn có bản approve hay không.
- `sinceApproved` mà chưa có bản pinned → business error: màn chưa từng được approve.
- Mốc trùng fingerprint hiện tại → kết quả rỗng, `unchanged: true`.
- Hiện tại = `buildAgentSpecInput(screenId)`; cũng ghi snapshot hiện tại (như một lần đọc) để
  `currentFingerprint` trả về dùng được làm mốc lần sau.

Output (JSON; markdown là bản đọc được của cùng nội dung):

```ts
{
  baseline: { fingerprint, createdAt, pinned },
  currentFingerprint,
  unchanged: boolean,
  screen: FieldChange[],                       // name, description, status
  sections: { added, removed, changed },       // changed: name / order
  designs: { added, removed },
  items: {
    added:   AgentSpecJsonItem[],              // đầy đủ như get_screen_spec, kèm url
    removed: { id, badge, name, sectionId }[], // lấy từ baseline
    changed: { id, badge, name, url, fields: FieldChange[] }[],
  },
  counts: { added, removed, changed },
}
type FieldChange = { field: string; before: unknown; after: unknown };
```

- So item theo `id`. Field Loc (`name`, `spec.logic`) được resolve theo `locale` (fallback như
  `get_screen_spec`); chỉ báo thay đổi nếu chuỗi đã resolve khác nhau.
- `field` dùng đường dẫn như `loc-diff.ts`: `itemType`, `sectionId`, `status`, `specScope`,
  `anchorStatus`, `designId`, `bbox`, `figmaNodeId`, `sharedSpecId`, `badge`, `ruleNumber`,
  `spec.required`, `spec.min`, `spec.max`, `spec.default`, `spec.formatPlaceholder`, `spec.logic`,
  `spec` (item có/không có spec).
- Logic tính diff là hàm thuần `diffAgentSpecInputs(before, after, locale)` trong
  `packages/shared/diff-agent-spec.ts`, không biết đến DB.

## 4. Phần phụ

- Đăng ký `diff_screen_spec` ở `src/lib/usage/registry.ts` và tool guard.
- `MCP_SERVER_INSTRUCTIONS`: thêm dòng "Khi cập nhật code theo spec đã đổi: `diff_screen_spec`
  với fingerprint bạn đang giữ, thay vì đọc lại cả màn." (viết tiếng Anh như các dòng khác).
- `docs/agent-access.md`: upgrade note (reconnect để lấy tool list mới; fingerprint **không**
  đổi), mục tool `diff_screen_spec`, tham số mới của `get_screen_spec`, và sửa Snapshot
  Convention: chỉ cần lưu `contentFingerprint` là diff được; file markdown là tuỳ chọn.

## Kiểm thử

- Unit `diffAgentSpecInputs`: item thêm/xoá/đổi từng field; Loc theo locale và fallback; section
  thêm/xoá/đổi tên/đổi thứ tự; design thêm/xoá; đổi thứ tự mảng không sinh diff; hai input giống
  nhau → rỗng.
- MCP `get_screen_spec`:
  - Theo mã: 1 kết quả, nhiều kết quả (kèm danh sách), không thấy, màn ở project không có quyền
    (thông báo như không thấy), thiếu/cả hai tham số.
  - Outline, lọc theo section/badge/id, hợp hai bộ lọc, phần tử không khớp; fingerprint luôn bằng
    bản đầy đủ; schema strict qua cả ba chế độ.
- Snapshot: đọc ghi một dòng, đọc lại không thêm; write tool ghi snapshot khớp `newFingerprint`;
  approve bật `pinned`; dọn còn 30 bản không pinned, bản pinned giữ nguyên; xoá màn xoá snapshot.
- MCP `diff_screen_spec`: có item bị xoá, mất baseline, `sinceApproved` có/không có bản approve,
  mốc trùng hiện tại, theo `screenCode`, `currentFingerprint` dùng lại được làm mốc.

## Rủi ro

- **Ghi trong transaction ghi.** Thêm một insert + một delete vào transaction đang giữ lock màn.
  Cả hai đi theo index `(screenId, …)`, nên nhỏ; đo lại bằng test có sẵn của write tool.
- **Kích thước.** Ước lượng màn 183 item khoảng 100–200KB JSON, TOAST nén còn vài chục KB; tối đa
  30 bản thường + số lần approve, mỗi màn. Đo trên dữ liệu thật sau khi deploy.
- **Spec còn trong snapshot sau khi xoá item.** Cố ý, để diff thấy item đã xoá. Xoá cả màn thì
  snapshot mất theo.
- **outputSchema strict.** Nới field thành optional cho outline có thể làm client giữ tool list
  cũ báo lỗi — đã nằm trong upgrade note (reconnect).
