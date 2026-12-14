# Mọi thay đổi spec đã duyệt đi qua Change Request

Mọi thay đổi trên spec đã duyệt (màn, flow, tổng quan, shared spec) đi qua một Change Request (CR, mã `CR-<n>`). Mở lại một màn đơn lẻ vẫn như cũ với người dùng, nhưng bên dưới tạo một CR một thành viên. Thiết kế: `docs/archive/superpowers/specs/2026-11-20-change-request-design.md` (mục 9 sửa các mục trước).

## Vì sao cần ghi

Trước đây mở lại, sửa và duyệt lại làm từng màn một. Một yêu cầu của khách thường đụng nhiều màn, một flow và một shared spec, nhưng không có gì gom chúng thành một đợt có lý do, phạm vi và người duyệt. Lịch sử cũng không trả lời được "item này đổi vì yêu cầu nào".

## Quyết định

- Mỗi CR có lý do, phạm vi, trạng thái (`proposed`, `open`, `in_review`, `approved`, `cancelled`) và người tạo, duyệt phạm vi, duyệt kết quả.
- Mở lại một đối tượng đã duyệt tạo một CR một thành viên. Đối tượng từng được duyệt mà đang `draft` luôn thuộc một CR mở.
- Mỗi bản ghi lịch sử sinh ra trong lúc CR mở mang mã CR đó.
- Web chỉ để xem: trang danh sách CR, trang CR và biểu ngữ trên màn, flow, tổng quan, shared spec không có nút thao tác trên CR. Duyệt phạm vi, submit, duyệt, từ chối, huỷ, sửa tiêu đề và lý do đi qua agent (công cụ MCP), sau khi người xác nhận trong phiên. Nút review sẵn có trên trang màn, flow, tổng quan vẫn giữ.
- Duyệt và từ chối CR cần vai trò `reviewer` trên mọi server. Duyệt phạm vi, huỷ và bỏ thành viên mà CR đã mở lại cần `maintainer` và `editor`, cộng công tắc `allowAgentReopen` của dự án.
- Mở lại trên web cần ghi chú ở team server, tuỳ chọn ở local.

## Đánh đổi đã cân nhắc

**Chỉ để xem trên web.** Người dùng ở lại trong harness, agent làm trọn các bước và xác nhận ngay trong phiên. Thêm nút trên web tạo hai đường làm cùng một việc và phải giữ hai bên khớp nhau.

**Loại bỏ:**
- *Hai CR mở song song trên cùng một đối tượng* — buộc phải có bản nháp tách riêng kiểu delta; làm tuần tự thì không cần.
- *Công tắc dự án riêng cho duyệt CR bằng agent* — vai trò `reviewer` do maintainer cấp, cộng lời xác nhận của người trong phiên, đã là chốt chặn.

## Hệ quả

- CR đụng cùng một đối tượng chạy lần lượt: đối tượng thuộc một CR mở thì CR khác bị từ chối.
- Huỷ CR không tự phục hồi nội dung (không có revert cho item). Huỷ từ `proposed` chỉ thả khoá. Huỷ từ `open` duyệt lại ngay các thành viên chưa đổi; nếu một thành viên từng duyệt đã đổi thì bị từ chối, phải sửa về bản cũ hoặc đi tiếp CR. Không huỷ từ `in_review`.
- Migration dữ liệu bọc mọi đối tượng từng duyệt đang `draft` hoặc `review` vào một CR `reopen` đang mở, lý do "Mở lại trước khi có Change Request". Lịch sử trước CR không được gán CR hồi tố.
- Tóm tắt thay đổi của CR đã đóng lấy từ phiên bản màn mang mã CR, không so với nội dung hiện tại (nội dung đó có thể đã đổi tiếp trong CR sau). Flow, tổng quan và shared spec của CR đã đóng chỉ hiện tư cách thành viên, không có diff.
- `canonspec sync` ghi `changes/CR-<n>.md` cho mọi CR trong thư mục spec; bản xuất HTML đánh dấu màn đang bị CR giữ.
- CR không có thao tác xoá và chưa liên kết với code, PR hay QA.
