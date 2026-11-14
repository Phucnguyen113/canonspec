# Màn chưa có thiết kế vẫn xem và biên soạn được

Ngày: 2026-11-14 · Trạng thái: đã duyệt design doc · Cỡ: thay đổi nhỏ

## Bối cảnh và lý do

Screen-spec giờ là nơi chứa dữ liệu cho quy trình agent (agent-kit), không chỉ là công cụ quản lý
spec/thiết kế cho người. Trong quy trình đó, agent hay tạo **mục spec** qua MCP *trước* khi màn có
**thiết kế** (thiết kế đến sau, qua `spec-design`). Hiện tại màn chưa có thiết kế thì:

- Curate (`curate/page.tsx:358`): `!design` → chỉ hiện empty state "chưa import", toàn bộ
  `AuthoringBoard` (danh sách mục, section, quy tắc nghiệp vụ, comment) không render. Chỉ tab AC còn dùng được.
- View: `buildBundle` throw `NoDesignError` (`lib/build-bundle.ts:64`) → viewer không mount.
- Export: trang export một màn hiện empty state, route download trả 400, project ZIP bỏ qua màn
  (`build-project-zip.ts:174`, reason `no-design`).

Giới hạn này hợp lý khi mọi thứ bắt đầu từ Figma; giờ nó giấu spec mà agent đã viết, và chặn cả
màn chỉ có quy tắc nghiệp vụ (vốn không cần thiết kế).

## Mục tiêu

- Màn không có thiết kế vẫn biên soạn đầy đủ trên curate: xem/sửa mục spec, section, quy tắc
  nghiệp vụ, comment.
- View và export của màn đó hiện quy tắc nghiệp vụ đã xuất bản.

## Không làm

- Không đổi luật xuất bản: mục spec gắn thiết kế (`specScope: 'node'`) vẫn chỉ vào bản xuất khi neo
  `confirmed` có bbox + design (`packages/shared/export-inclusion.ts`). Mục chưa neo không hiện ở
  view/export — view là thứ khách thấy.
- Không đụng luồng neo từ MCP (việc đó là design riêng, làm sau: agent confirm neo kèm reviewer).

## Các cách đã cân nhắc

- **A. `AuthoringBoard` chạy với thiết kế null (đã chọn).** Canvas trái thành ô trống có nút
  "Thêm thiết kế" (dẫn tới import: Figma / HTML / ảnh); pane phải giữ nguyên. Tái dùng 100% tính
  năng biên soạn; cái giá là null-guard phần canvas trong component ~2000 dòng.
- **B. Component danh sách riêng cho màn không thiết kế.** Gọn hơn nhưng nhân đôi logic biên
  soạn, hai nơi sẽ lệch nhau theo thời gian. Bỏ.

View/export chỉ có một cách hợp lý: cho bundle có `designs: []`.

## Thiết kế

**Curate**
- `curate/page.tsx`: bỏ nhánh `!design` → empty state; luôn render `AuthoringBoard`. Prop thiết kế
  (`activeDesignId`, `backgroundUrl`, `width`, `height`) gom lại thành một prop nullable, `key`
  dùng `design?.id ?? 'no-design'`.
- `AuthoringBoard` khi không có thiết kế:
  - Canvas: ô trống "Màn này chưa có thiết kế" + nút "Thêm thiết kế" (chỉ khi `canMutate`).
  - Ẩn mọi thao tác cần ảnh: vẽ/kéo neo, re-anchor, chọn candidate, nút xác nhận neo, chuyển
    thiết kế, badge trên canvas.
  - Danh sách mục vẫn chia nhóm như cũ; mọi mục `node` rơi vào nhóm "Chưa neo".
  - Chọn một mục chỉ mở panel chi tiết, không cuộn/zoom canvas.
- Snapshot candidate chỉ load khi có thiết kế (đã đúng sẵn).

**View và export**
- `buildBundle`: bỏ throw `NoDesignError`; trả `designs: []`, `nodes` rỗng theo luật inclusion,
  `logic` như thường. Xoá `NoDesignError` và các chỗ catch nó nếu không còn ai dùng.
- Viewer (`packages/viewer`): `designsSorted` rỗng → không render stage/table, hiện dòng
  "Màn này chưa có thiết kế" + `LogicPanel`. Màn rỗng hoàn toàn (không thiết kế, không quy tắc
  xuất bản) hiện empty state chung.
- Trang export một màn + route download: dùng bundle mới, không còn 400 vì thiếu thiết kế.
- Project ZIP: thôi skip `no-design`; màn được xuất như bình thường. Bỏ reason `no-design` nếu
  không còn dùng.
- Chuỗi giao diện mới thêm đủ `vi`/`en`/`ja` (web `messages/`, viewer `i18n.ts`).

**Kiểm thử**
- Unit `buildBundle`: màn không thiết kế + 1 quy tắc nghiệp vụ đã xuất bản → bundle có logic,
  `designs: []`, mục `node` chưa neo không lọt vào.
- Viewer: render bundle `designs: []` không crash, hiện LogicPanel.
- Project ZIP: màn không thiết kế có mặt, không nằm trong "skipped".
- E2E curate: màn tạo qua MCP chưa có thiết kế → thấy mục, sửa được nội dung, không thấy nút neo.

## Để lại cho người làm

- Cách tách null-guard trong `AuthoringBoard` (sub-component canvas hay điều kiện tại chỗ).
- Đích của nút "Thêm thiết kế" — trang import hiện có là đủ.
