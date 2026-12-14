# Quy tắc nghiệp vụ là Node phạm vi màn, không phải entity riêng

Quy tắc nghiệp vụ (mã `BR-n`) được lưu là `Node` có `specScope='screen'`, thêm cột `ruleNumber`. Không có model `Rule`. Thiết kế: `docs/archive/superpowers/specs/2026-10-16-business-rules-readable-refs-design.md`.

## Vì sao cần ghi

Người đọc sau thấy "quy tắc" và "item trên ảnh" chung một bảng, khác nhau ở một cột `specScope`, có thể nghĩ đây là chỗ cần tách cho sạch. Tách ra là làm lại một khối lớn đang chạy đúng.

## Đánh đổi đã cân nhắc

**Node đã có sẵn mọi thứ một quy tắc cần:** tên đa ngôn ngữ, logic, revision (`SpecRevision`), comment (`NodeComment`), khoá khi màn được duyệt, cửa xuất bản (rời nháp), CRUD qua MCP, `@` ref và backlinks, chuyển qua lại với item trên ảnh. Entity riêng phải làm lại từng thứ, hoặc tổng quát hoá chúng thành đa hình.

**Loại bỏ:**
- *Model `Rule` riêng* — lý do trên.
- *Tính BR-n theo thứ tự lúc render, không lưu* — xoá hoặc sắp lại là số trôi; mất mục đích "BA, dev, QA, khách nói cùng một mã".
- *Dùng luôn `BL-${badgeNumber}`* — ổn định nhưng chung dãy với badge trên ảnh, số lổn nhổn.

## Hệ quả

- "Mục spec" bao gồm cả quy tắc nghiệp vụ (`CONTEXT.md`).
- `ruleNumber` chỉ có nghĩa khi `specScope='screen'`. Chuyển về item trên ảnh vẫn giữ số (ẩn) để chuyển lại thì là BR cũ; vì vậy số chỉ bị cấp lại khi xoá đúng quy tắc mang số cao nhất — cùng giới hạn với CS-xx.
- Mọi chỗ hiển thị mã đi qua một hàm (`itemCodeLabel`), không chép chuỗi `BR-`/`#` rải rác.
- Nếu sau này quy tắc cần thứ item không có (VD gắn với nhiều màn), xem lại ADR này trước khi thêm cột.
