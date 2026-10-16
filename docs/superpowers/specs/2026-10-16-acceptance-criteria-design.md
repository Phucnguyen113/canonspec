# Tiêu chí nghiệm thu (AC)

Ngày: 2026-10-16 · Trạng thái: đã duyệt thiết kế, chờ review spec · Nối tiếp
`2026-10-16-business-rules-readable-refs-design.md` (mã BR-n, chip tên trước)

## Bối cảnh

Spec hiện nói "phải như thế nào" nhưng không nói "kiểm bằng cách nào". QA viết test case ở Excel
riêng và lệch dần với spec; dev và coding agent không có tiêu chí "xong" để viết test trước. Mormorph
V2 có AC Given/When/Then đánh mã (AC-01…232 một màn), có dữ liệu test dùng chung và có liên kết
AC → quy tắc. Viết AC cũng buộc lộ ra chỗ mơ hồ sớm (23:59 hay 00:00? đơn đã huỷ có tính không?).

## Người dùng và phạm vi đã chốt

- **QA** lấy AC làm test case; **dev và coding agent** đọc AC qua MCP để làm TDD.
- **Không** phục vụ khách: AC không đi vào bản xuất, chỉ cần **ngôn ngữ chính** của project.
- Kết quả test (đạt/không đạt) ghi **ngoài app**; app chỉ lưu AC và cho copy TSV.
- AC **không khoá** theo duyệt màn: QA bổ sung được sau khi BA chốt spec (ADR 0005).
- Đợt đầu nhập AC bằng **agent soạn nháp qua MCP** và **bảng sửa trực tiếp trên UI**.
- Quyền: chỉ role **`editor`** tạo, sửa, xoá, xác nhận AC — như quyền sửa spec. `reviewer` chỉ xem.

## Ngoài phạm vi

- Ghi kết quả test / lượt test trong app.
- Dán AC từ Excel/Sheet.
- AC trong viewer (`/view`) và bản xuất HTML/ZIP.
- Ref kind `@AC-n` trong logic.
- Trạng thái "sẵn sàng cho dev"; AC phụ thuộc màn khác ("chờ spec Ad_JF_006").
- Bản dịch AC sang ngôn ngữ khác.

## 1. Dữ liệu

```prisma
model AcceptanceCriterion {
  id        String   @id @default(cuid())
  screenId  String
  number    Int      // AC-n: lớn nhất của màn + 1, cấp dưới khoá Screen; không đổi khi kéo thả
  sectionId String?  // nhóm theo khu vực màn
  given     String   // ngôn ngữ chính, plain text có thể chứa @ref (markdown inline của spec)
  when      String
  then      String
  verify    String   @default("manual") // 'auto' | 'manual'
  status    String   @default("confirmed") // 'suggested' | 'confirmed'
  order     Int      // thứ tự hiển thị trong màn
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  screen    Screen   @relation(fields: [screenId], references: [id], onDelete: Cascade)
  section   Section? @relation(fields: [sectionId], references: [id], onDelete: SetNull)
  targets   AcceptanceCriterionTarget[]
  revisions AcRevision[]

  @@unique([screenId, number])
  @@index([screenId, order])
}

model AcceptanceCriterionTarget {   // AC kiểm quy tắc / item nào (n–n)
  acId   String
  nodeId String
  ac     AcceptanceCriterion @relation(fields: [acId], references: [id], onDelete: Cascade)
  node   Node                @relation(fields: [nodeId], references: [id], onDelete: Cascade)
  @@id([acId, nodeId])
  @@index([nodeId])
}

model AcRevision {                  // snapshot đầy đủ mỗi lần ghi, mẫu SpecRevision
  id        String   @id @default(cuid())
  acId      String
  actorId   String
  createdAt DateTime @default(now())
  data      Json     // { given, when, then, verify, status, sectionId, targetIds[] }
  ac        AcceptanceCriterion @relation(fields: [acId], references: [id], onDelete: Cascade)
  actor     User     @relation(fields: [actorId], references: [id])
  @@index([acId, createdAt])
}

model ScreenFixture {               // dữ liệu test dùng chung của màn
  screenId  String   @id
  body      String   // markdown, ngôn ngữ chính
  updatedAt DateTime @updatedAt
  screen    Screen   @relation(fields: [screenId], references: [id], onDelete: Cascade)
}
```

Quy tắc:

- **Cấp số:** trong transaction, `SELECT … FOR UPDATE` dòng Screen (không qua `assertScreenEditable`,
  vì AC không khoá theo duyệt) rồi `max(number) + 1`. Cùng giới hạn đã biết với BR-n: xoá AC số
  cao nhất thì số đó được cấp lại.
- **Thứ tự:** AC mới vào cuối màn (`max(order) + 1`). Kéo thả chỉ đổi `order`.
- **Không khoá theo màn:** mọi ghi AC/fixture bỏ qua trạng thái duyệt của màn.
- **Quyền:** `editor` của project (qua `tryAuthorize(..., ['editor'])` như `saveSpecDetail`).
- **Target:** chỉ Node cùng màn. Xoá Node → liên kết mất (cascade), AC còn; AC không còn target nào
  được gắn cờ "không gắn quy tắc nào" trên UI (không chặn).
- **Revision:** mỗi tạo/sửa/xác nhận ghi một `AcRevision`. Xoá AC xoá luôn revision (cascade),
  giống Node.
- **Không vào `SpecBundle`:** `buildBundle` không đọc các bảng này. Có test chặn.

## 2. Tab AC trên UI

Trang authoring của màn có thêm tab **"Tiêu chí nghiệm thu"** cạnh board. Viewer không đổi.

Thứ tự trong tab:

1. **Dữ liệu test dùng chung** — khối markdown thu gọn được (mặc định mở khi chưa có AC nào, thu
   khi đã có). `editor` sửa tại chỗ.
2. **Dòng độ phủ** — "**4 quy tắc chưa có AC**" + chip tên (chip tên trước, mã theo nút gạt chung
   của PR #1). Bấm chip → lọc theo quy tắc đó. Quy tắc tính = Node `specScope='screen'` của màn,
   `include=true`.
3. **Bộ lọc** — khu vực, quy tắc, trạng thái, cách kiểm. Lọc qua URL query để link chia sẻ được.
4. **Bảng AC, nhóm theo khu vực** (AC không khu vực ở nhóm cuối). Mỗi dòng:
   ```
   AC-25  [Hết hạn thêm enterprise] +1   ·tay·  ⓢ  ✓
     Điều kiện:  Hôm nay 2026/11/17 23:59 (= ngày kết thúc ứng tuyển)
     Thao tác:   Bấm 企業追加
     Kết quả:    Mở popup thêm enterprise
   ```
   - Nhãn Given/When/Then hiển thị là **Điều kiện / Thao tác / Kết quả mong đợi** (en: Given / When /
     Then; ja: 前提 / 操作 / 期待結果). Không dùng "Khi" cho Given — "khi" nghĩa là *when*.
   - Cột quy tắc: chip tên trước; >1 target → chip đầu + `+n`, rê vào ra danh sách.
   - `ⓢ` = `suggested`; nút ✓ xác nhận dòng; nút "Xác nhận tất cả (n)" ở đầu bảng khi có
     `suggested` trong bộ lọc hiện tại.
   - AC không còn target: nhãn nhỏ "không gắn quy tắc nào".
5. **Sửa tại chỗ** — bấm dòng → 3 ô nhập (gõ `@` mở mention picker sẵn có, giới hạn Node cùng
   màn khi gắn target; trong text thì picker như hiện tại), chọn target, khu vực, cách kiểm. Lưu
   gửi `expectedUpdatedAt`; lệch → thông báo "AC vừa được sửa ở nơi khác, tải lại".
   Kéo thả dòng (trong cùng nhóm khu vực hoặc sang nhóm khác) đổi `order` (và `sectionId` nếu đổi
   nhóm).
6. **"Copy cho QA"** — copy các dòng **đang lọc** ra TSV:
   `AC | Quy tắc | Điều kiện | Thao tác | Kết quả mong đợi | Kiểm | Kết quả test` — cột Quy tắc là **tên** các quy tắc nối bằng
   "; " (kèm mã nếu nút gạt mã đang bật), cột Kết quả test để trống. Tab và xuống dòng trong ô được
   thay bằng khoảng trắng; ref markdown `[@label](spec:…)` được thay bằng `label`.

Hai chiều liên kết:

- Panel spec của một Node (quy tắc hoặc item) có mục **"AC kiểm mục này (n)"**: tối đa 5 dòng
  "AC-25 · Kết quả: …", bấm → sang tab AC lọc theo Node đó.
- Panel không hiện gì khi n = 0, trừ quy tắc (`specScope='screen'`): hiện "Chưa có AC".

## 3. MCP

Tool mới (đều cần quyền `editor` cho thao tác ghi, `viewer` cho đọc; đều tạo revision khi ghi):

| Tool | Hành vi |
|---|---|
| `list_acceptance_criteria(screenId, { nodeId?, status? })` | `{ fixture, items: [{ id, code, section, given, when, then, verify, status, targets: [{ id, code, name }], updatedAt }], uncoveredRules: [{ id, code, name }] }` |
| `create_acceptance_criteria(screenId, items[])` | ≤ 50 mỗi lần (vượt → lỗi, không tạo gì). Mỗi item `{ given, when, then, verify?, sectionId?, targetIds[] }`. Luôn `status='suggested'`. Trả `[{ id, code }]`. |
| `update_acceptance_criterion(id, patch, expectedUpdatedAt)` | Lệch `updatedAt` → lỗi xung đột. AC đang `confirmed` bị agent sửa → về `suggested`. |
| `delete_acceptance_criterion(id)` | Chỉ AC `suggested`; `confirmed` → lỗi "chỉ xoá trên UI". |
| `set_screen_fixture(screenId, body)` | Ghi fixture. |

`targetIds` phải là Node cùng màn; sai → lỗi, không ghi gì.

`get_screen_spec` thêm tóm tắt `acceptanceCriteria: { total, suggested, uncoveredRules: [{ id, code, name }] }`
(không kèm danh sách AC). Phần này **nằm ngoài fingerprint** (AC không khoá theo màn; ghi AC không
được làm hỏng fingerprint của agent đang sửa spec).

Prompt **`draft_acceptance_criteria(screen, rules?)`** — các bước:

1. Đọc `get_screen_spec` và `list_acceptance_criteria`.
2. Chưa có fixture → đề xuất và ghi fixture trước (persona/vai, "hôm nay" cố định, dữ liệu mẫu có
   tên), bằng `set_screen_fixture`.
3. Với từng quy tắc trong `rules` (mặc định: `uncoveredRules`), viết AC **theo biên**: ngay trước
   mốc, đúng mốc, ngay sau mốc; rỗng; vượt giới hạn; sai quyền — chỉ những biên quy tắc thật sự có.
4. Mỗi AC kiểm **một** hành vi. "Điều kiện" dùng dữ liệu cụ thể từ fixture, không viết "dữ liệu hợp lệ".
5. Gắn `targetIds`; trong text tham chiếu bằng ref id `[@Tên ·BR-n](spec:node/<id>)`, không gõ tay mã.
6. Không tạo AC trùng nội dung AC đã có.
7. Viết bằng ngôn ngữ chính của project; tạo theo lô ≤ 50.

`render-agent-spec` (markdown cho agent) thêm một đoạn "Tiêu chí nghiệm thu: n (m chờ xác nhận) —
dùng `list_acceptance_criteria`".

## 4. Hàm thuần (`packages/shared`)

- `acCode(number: number): string` → `AC-${number}` (không đệm số 0, cùng phong cách BR-n).
- `buildAcTsv(rows, { showCodes, ruleLabel }) : string` — dựng TSV như §2.6.
- `uncoveredRules(rules, acTargets)` — quy tắc `include=true`, `specScope='screen'` của màn không xuất
  hiện trong target của AC nào.
- `stripRefMarkdown(text)` — `[@label](spec:…)` → `label` (dùng cho TSV), qua `parseSpecMarkdown`.

## Kiểm thử

**Hàm thuần:** `acCode`; `buildAcTsv` (thứ tự cột, tab/xuống dòng thành khoảng trắng, ref thành
nhãn, cột Kết quả test rỗng, có/không mã); `uncoveredRules` (quy tắc bị loại, đã chuyển về item trên ảnh
không tính, Node trên ảnh không tính); `stripRefMarkdown`.

**Unit có DB:**
- Cấp số AC-n tăng dần; 5 lần tạo đồng thời ra 5 số khác nhau.
- Kéo thả đổi `order` (và `sectionId`), giữ `number`.
- `reviewer` bị từ chối mọi thao tác ghi; `editor` được.
- Màn `approved` vẫn ghi được AC và fixture.
- Mỗi tạo/sửa/xác nhận tạo một `AcRevision`.
- Xoá Node → liên kết mất, AC còn.
- `targetIds` khác màn → lỗi, không ghi gì.
- Agent sửa AC `confirmed` → `suggested`; agent xoá AC `confirmed` → lỗi.
- `expectedUpdatedAt` lệch → lỗi xung đột.
- `buildBundle` (team và customer) không chứa chuỗi nào từ AC/fixture.

**MCP integration:** từng tool; lô 51 bị từ chối toàn bộ; tóm tắt trong `get_screen_spec` và
fingerprint không đổi khi chỉ AC thay đổi; nội dung prompt có các bước 1–7.

## Rủi ro

- **Hàng trăm AC một màn**: bảng có thể chậm. Tab chỉ tải AC của một màn; render nhóm theo khu vực;
  đo với 300 AC khi làm, nếu > 200 ms thì ảo hoá danh sách.
- **AC không khoá theo duyệt**: spec đã duyệt vẫn có AC thay đổi — đúng ý đồ (ADR 0005), nhưng
  người đọc cần biết: tab hiện "Sửa lần cuối …" ở đầu bảng.
