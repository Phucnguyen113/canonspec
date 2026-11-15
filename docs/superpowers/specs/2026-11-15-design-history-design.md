# Lịch sử design: lưu bản, so sánh, ghim bản đã duyệt

Ngày: 2026-11-15 · Trạng thái: nháp, chờ duyệt · Cỡ: project

Việc 2 trong 4 việc quản lý design HTML (việc 1: `2026-11-14-html-design-iteration-design.md`,
đã merge). Việc 3: design system cấp project; việc 4: skill visual-craft.

## Bối cảnh và lý do

Sau việc 1, design HTML sửa được tại chỗ mà giữ neo, nhưng **server chỉ giữ một bản**: replace /
resync ghi đè ảnh và pool, file HTML cũ bị xoá khi không còn ai dùng. Lịch sử chỉ có trong git của
dev (file `design/screens/<mã>.html`), nên:

- PM / BrSE / QA (không dùng git) không xem được design đã đổi gì.
- Không trả lời được "spec này được duyệt trên bản design nào".
- Muốn thay Figma (có version history) thì Screen-spec phải tự giữ lịch sử.

**Người dùng chính (người dùng chọn B):** PM / QA xem "design đổi gì so với bản đã duyệt", chủ yếu
khi màn bị **reopen** rồi gửi duyệt lại (màn `approved` bị khoá, không replace được; chỉ sau
`reopen` → `draft` design mới đổi). Revert là phụ.

**Mẫu có sẵn để theo:** spec đã có `ScreenSnapshot` (giữ `SNAPSHOT_KEEP = 30` bản không ghim mỗi màn,
bản chụp lúc `approve` được ghim, không bao giờ bị xoá — `apps/web/src/lib/agent-spec/snapshots.ts`,
`review-core.ts:74-80`) và `diff_screen_spec`. Lịch sử design làm theo đúng mẫu đó.

## Mục tiêu

- Mỗi lần design đổi (tạo, replace HTML, resync Figma) server lưu một **bản** (revision): ảnh, HTML
  (nếu có), kích thước, danh sách element (pool) lúc đó.
- Lúc **approve** màn: ghim bản hiện tại của mọi design trên màn; bản ghim không bị dọn.
- **So sánh hai bản bất kỳ** của một design (người dùng chọn), mặc định *bản đã duyệt gần nhất ↔
  bản hiện tại*: hai ảnh cạnh nhau (mặc định) + chế độ thanh trượt chồng ảnh (phụ); danh sách thay
  đổi theo element gắn với spec item.
- Khi màn được gửi duyệt lại mà design khác bản đã duyệt: reviewer thấy ngay cảnh báo + link so sánh.
- Revert design HTML về một bản cũ (phụ).
- Agent đọc được lịch sử và diff qua MCP (để reviewer agent / drift guard dùng).

## Không làm

- Không đổi cấu trúc `Design` / `FigmaSnapshot` / `FigmaCandidate` (bảng revision chỉ ghi thêm).
- Không revert design Figma hay design ảnh (Figma: resync từ Figma là đường đúng; ảnh: không có
  replace).
- Không đặt tên / gắn tag / nhánh cho bản; không comment trên bản.
- Không so sánh giữa hai design khác nhau, hay giữa các màn.
- Không so pixel tự động (heatmap): so ảnh là việc của mắt người qua giao diện; máy chỉ so element.
- Không đổi luồng duyệt (không chặn gửi duyệt hay duyệt vì design đổi — chỉ cảnh báo).

## Anti-goals

- Reviewer duyệt lại màn mà không biết design đã đổi từ lần duyệt trước.
- Lịch sử làm chậm hoặc làm gãy luồng replace / resync / anchor hiện có (việc 1).
- Ổ đĩa phình không giới hạn (nhất là chế độ CLI local, dữ liệu nằm trên máy người dùng).
- Diff nói "không đổi gì" khi thật ra không so được (element dùng id vị trí).

## Các cách đã cân nhắc

**Ai dùng chính** (người dùng chọn B): A — dev quay lại bản trước (dev đã có git); **B — PM/QA xem
đổi gì so với bản đã duyệt**.

**So sánh** (người dùng chọn): chỉ "hiện tại ↔ đã duyệt", hoặc **hai bản bất kỳ, mặc định hiện tại
↔ đã duyệt** (chọn). Lõi so sánh là một, thêm ô chọn bản.

**Bố cục so sánh** (người dùng chọn, xem mockup visual companion): **A hai ảnh cạnh nhau + danh sách
thay đổi (mặc định)**, **B chồng ảnh kéo thanh trượt (chế độ phụ)**; C một ảnh gắn số — bỏ.

**Lưu ở đâu** (người dùng chọn 1):
1. **Bảng `DesignRevision` chỉ ghi thêm; design hiện tại giữ nguyên (chọn).** Mọi luồng hiện có
   không đổi; diff tính từ JSON hai bản. Giá: trùng dữ liệu (bản mới nhất = design hiện tại).
2. Design trỏ tới bản hiện hành, candidate thuộc bản — sạch nhất nhưng phải sửa mọi chỗ đọc pool và
   migration rủi ro. Bỏ.
3. Chỉ lưu file, DB tối thiểu — ghim / dọn / phân quyền / truy vấn "bản đã duyệt" khó. Bỏ.

## Thiết kế

### 1. Dữ liệu

```prisma
model DesignRevision {
  id         String   @id @default(cuid())
  designId   String?  // null khi design đã bị xoá mà bản này được ghim (xem §2)
  screenId   String   // để bản ghim còn tìm được sau khi design bị xoá
  label      String   // label của design lúc ghi bản
  sectionLabel String? // HTML: label section trong file lúc render (để khôi phục đúng 1 design)
  renderWidth  Int?    // HTML: viewport width CSS px đã dùng để render; null cho figma/image/backfill
  number     Int      // 1, 2, 3… theo design, không tái dùng
  kind       String   // 'created' | 'replaced' | 'resynced' | 'reverted'
  revertedFrom Int?   // số bản gốc khi kind = 'reverted'
  note       String?  // ghi chú tuỳ chọn khi replace (≤ 500 ký tự)
  actorId    String?  // người hoặc chủ key agent; null cho bản tạo bởi backfill
  via        String   // 'ui' | 'agent' | 'plugin' | 'backfill'
  width      Int
  height     Int
  sourceHash String?  // HTML; null cho figma/image
  pool       Json     // [{figmaNodeId, figmaName, itemType, textContent, contentSig, bbox}]
  pinned     Boolean  @default(false)
  pinnedAt   DateTime?
  createdAt  DateTime @default(now())
  design     Design?  @relation(fields: [designId], references: [id], onDelete: SetNull)
  screen     Screen   @relation(fields: [screenId], references: [id], onDelete: Cascade)
  @@unique([designId, number])
  @@index([designId, pinned, createdAt])
  @@index([screenId, pinned])
}
```

- Chỉ ghi bản mới khi có thay đổi thật (resync / plugin sync không đổi ảnh, kích thước và pool →
  không ghi; quyết định của người viết doc).

- Ảnh mỗi bản: `uploads/<screenId>/rev/<revisionId>.png` (bản sao của ảnh design lúc đó).
- HTML của bản: dùng chung file `uploads/<screenId>/html/<sha256>.html` như hiện nay; việc dọn file
  HTML (`removeUnusedHtml`, `deleteDesign`) phải coi hash còn được **bản nào** tham chiếu là còn dùng.
- Ghi bản **trong cùng transaction** với thao tác gây ra nó (tạo design — create HTML, ảnh, Figma
  import, plugin; replace HTML; resync Figma REST và plugin). Ảnh bản ghi theo kiểu tmp → rename sau
  commit như ảnh design.
- **Backfill lười** (quyết định của người viết doc, sau builder check: script một lần không chạy
  được trên máy người dùng CLI — `apps/cli/lib/migrate.mjs` chỉ chạy SQL): migration chỉ tạo bảng.
  Design chưa có bản nào được tạo bản số 1 (`via: 'backfill'`) từ ảnh + pool hiện tại **ngay trước**
  thao tác đầu tiên ghi đè nó (replace / resync / plugin sync), lúc approve, và lúc reopen (trong
  transaction, trước khi ghi event reopen: màn bị khoá từ lần approve nên design hiện tại chính là
  bản đã duyệt — nhờ vậy màn đã duyệt trước khi có tính năng này vẫn so sánh được ở lần duyệt lại).
  Bản backfill được ghim nếu `ReviewEvent` gần nhất của màn là `approve` (`pinnedAt` = thời điểm đó). Trang lịch sử /
  so sánh và MCP coi design chưa có bản nào là "1 bản = hiện tại" mà không ghi gì.

### 2. Ghim và dọn

- `approve` (trong transaction của `review-core.ts`, cạnh chỗ ghim `ScreenSnapshot`): ghim bản mới
  nhất của **mọi** design trên màn.
- Giữ tối đa **20 bản không ghim mỗi design** (`DESIGN_REVISION_KEEP = 20`, quyết định của người
  viết doc); dọn bản cũ nhất khi ghi bản mới, xoá cả file ảnh của nó (sau commit, lỗi xoá file chỉ
  log). Bản ghim không bao giờ bị dọn. Bản mới nhất không bao giờ bị dọn.
- Xoá design → xoá mọi bản **không ghim** + file ảnh của chúng; bản ghim ở lại với `designId = null`
  (vẫn có `screenId`, `label`) để lần duyệt lại còn thấy "design X đã bị xoá từ lần duyệt trước".
  Xoá màn → xoá hết (cascade theo `screenId`) + file.
- **Design đã đổi từ lần duyệt** được tính theo màn, so tập bản ghim của lần approve gần nhất với
  design hiện tại: design còn đó mà bản hiện tại ≠ bản ghim → "đã đổi" (so sánh theo nội dung (imageHash, kích thước, pool) — khôi phục đúng nội dung bản đã duyệt thì không còn báo đổi; đổi sau lần kiểm tra trên trình duyệt); bản ghim mà design đã bị xoá
  → "đã xoá"; design hiện tại không có bản ghim của lần approve đó → "mới". Cùng cách này áp cho
  banner, readiness và MCP.
- Backup instance (`apps/web/src/lib/instance-backup/`) phải mang theo ảnh của bản (kiểm tra
  `listImageFiles` đã đi vào thư mục con `rev/` chưa; manifest khớp).

### 3. So sánh hai bản

Hàm thuần `diffDesignRevisions(a, b)` trong `packages/shared` trên hai `pool`:

- Ghép element theo `figmaNodeId` **chỉ khi id ổn định**: `html:node:*` và id Figma. Element HTML có
  id vị trí (`html:<path>`) **không ghép** → đếm riêng thành `uncomparable` (anti-goal thứ tư).
- Loại thay đổi: `added`, `removed`, `textChanged` (so `contentSig` nếu cả hai có, không thì
  `textContent` đã chuẩn hoá — cùng hàm `normHtmlText` của việc 1), `typeChanged`, `moved` (bbox
  lệch quá ngưỡng: bbox đổi về CSS px theo kích thước của từng bản, lệch > 4 px ở bất kỳ cạnh nào —
  quyết định của người viết doc; người làm có thể chỉnh nếu test thực tế cho thấy nhiễu).
  Một element có thể vừa `textChanged` vừa `moved`.
- Gắn spec item: `html:node:<id>` → item `<id>`; id Figma → item đang neo với id đó trên design này
  (`Node.figmaNodeId`). Trả `nodeId` + tên item (theo locale) nếu có.
- Kết quả: danh sách thay đổi (có `bbox` của cả hai bản để tô khung), số đếm theo loại,
  `uncomparable`, kích thước hai bản.

### 4. Web

- **Design manager** (`design-manager.tsx`): mỗi design có "Lịch sử (n)" → danh sách bản: số bản,
  kind, người, thời điểm, ghi chú, nhãn "Đã duyệt dd/mm" cho bản ghim; nút "So sánh" và (design
  HTML, editor, màn không approved) "Khôi phục bản này".
- **Trang so sánh** (route mới dưới màn, viewer trở lên): ô chọn hai bản (mặc định: bản ghim mới
  nhất ↔ bản hiện tại; chưa có bản ghim → bản trước ↔ bản hiện tại).
  - Chế độ **cạnh nhau** (mặc định): hai ảnh + danh sách thay đổi; bấm một dòng → tô khung trên cả
    hai ảnh (thêm: xanh lá, bỏ: đỏ nét đứt, đổi chữ/loại: vàng, dịch chuyển: xanh dương).
  - Chế độ **thanh trượt**: chồng hai ảnh, kéo để lộ bản cũ/mới. Hai bản khác kích thước: căn trái
    trên, nền trong suốt phần dư (quyết định của người viết doc).
  - Có `uncomparable` → dòng "N element không có data-spec-id nên chỉ so được bằng ảnh" (đổi sau lần
    kiểm tra trên trình duyệt: lý do cũ "design cũ chưa có data-spec-id" không đúng).
- **Gửi duyệt / duyệt lại**: trên màn đang `review` mà có thay đổi so với lần approve gần nhất (§2:
  đã đổi / đã xoá / mới) → banner, mỗi design một dòng: "Design "<label>" đã đổi từ lần duyệt <ngày>
  (bản a → bản b) · <tóm tắt số đếm> · [Xem so sánh]" / "đã bị xoá" (link xem ảnh bản ghim) / "mới".
  Readiness lúc gửi duyệt (`submit-readiness.ts`) cũng nói các design đó (không chặn).
- **Khôi phục một design** (chỉ HTML, chỉ bản có `renderWidth` và `sectionLabel` — bản backfill thì
  chỉ so sánh được): render lại file HTML của bản đó, **chỉ section `sectionLabel`**, với
  `renderWidth`, ghép vào **design này** bằng `map` (`{ sectionLabel: designId }`), qua đúng core
  replace của việc 1 (`expectedSourceHash` = hash hiện tại, reconcile quy tắc B). Design anh em sinh
  từ cùng file không bị đụng. Ghi bản mới `kind: 'reverted'`, `revertedFrom`. Có bước chạy thử (dry
  run sẵn có) hiện tóm tắt neo trước khi áp dụng. Lưu ý cho người làm: core replace cần nhận một
  section duy nhất + `map` mà không đòi các design html khác trên màn khớp label.
- Chuỗi mới đủ vi/en/ja.

### 5. MCP

- `list_design_revisions({ designId })` — viewer: các bản (number, kind, actor, via, createdAt,
  note, pinned, pinnedAt, width, height, sourceHash).
- `diff_design_revisions({ designId, from?, to? })` — viewer: mặc định bản ghim mới nhất ↔ hiện tại;
  trả kết quả mục 3 (không trả ảnh).
- `get_design_image` / `get_design_image_annotated` nhận thêm `revision?` (số bản) để xem ảnh bản cũ.
- `get_design_html` nhận thêm `revision?`.
- `replace_design_html` nhận thêm `note?`.
- Không có tool revert cho agent (quyết định của người viết doc): agent muốn quay lại thì lấy HTML bản
  cũ qua `get_design_html({revision})`, cho dev xem, rồi `replace_design_html` như thường — giữ đúng
  quy tắc "dev duyệt rồi mới đẩy".
- Cập nhật `docs/agent-access.md` (danh sách + số đếm).

### 6. Skill agent-kit

Giữ nhỏ để không cần thí nghiệm A/B trong việc này (quyết định của người viết doc, sau builder
check):
- `spec-driver`: thêm thao tác `listDesignRevisions`, `diffDesignRevisions` vào bảng (chỉ ánh xạ
  tool, không đổi quy trình).
- `spec-design`: khi replace, truyền `note` tóm tắt thay đổi (một dòng).
- **Không** đổi `spec-drift-guard` hay bước reviewer xác nhận neo trong việc này: cho agent tự đọc
  diff và báo thêm là thay đổi hành vi → cần A/B riêng theo quy tắc của người dùng; để làm việc sau
  nếu cần.

## Kiểm chứng

1. **Server:** unit cho `diffDesignRevisions` (mỗi loại, id vị trí → uncomparable, ngưỡng moved 4 px, khác
   kích thước); ghi bản ở mọi đường (create HTML/ảnh/Figma/plugin, replace, resync REST/plugin) trong
   cùng transaction (lỗi → không có bản mồ côi); ghim lúc approve; dọn 20 + giữ bản ghim + giữ bản
   mới nhất + xoá file; xoá design (bản ghim ở lại, designId null); "đã đổi / đã xoá / mới" theo màn; khôi phục 1 design không đụng design anh em; dọn HTML coi hash của bản là còn dùng; backfill lười; backup mang ảnh
   bản. MCP test 2 tool mới + tham số `revision`/`note`.
2. **Web:** route test so sánh + revert (dry run không ghi gì, apply ghi bản `reverted`); kiểm tay
   trên trình duyệt (lần này **bắt buộc bấm thật**, việc 1 còn nợ): lịch sử, so sánh hai chế độ,
   banner khi gửi duyệt lại, khôi phục.
3. **Luồng thật:** trong kit-trials (dự án `iter-new`): approve màn → reopen → agent sửa design
   (replace có note) → gửi duyệt lại → banner + so sánh đúng; giữ transcript.
4. **Skill** chỉ đo A/B nếu thay đổi skill làm đổi hành vi agent (thêm thao tác đọc thì không cần).

## Để lại cho người làm

- Tên route trang so sánh, cách chia component.
- Cách sao chép ảnh vào `rev/` (copy file hay hard link) miễn backup và dọn đúng.
- Định dạng chính xác JSON `pool` (miễn đủ trường mục 1) và giới hạn kích thước response diff.
- Giao diện cụ thể của danh sách lịch sử và banner, miễn đủ thông tin mục 4.
