# Tiêu chí nghiệm thu không khoá theo duyệt màn

Màn đã duyệt thì nội dung spec khoá lại (`screen-editable.ts`). Tiêu chí nghiệm thu (AC) và dữ liệu test dùng chung của màn là ngoại lệ: chúng vẫn sửa được khi màn `approved`, và sửa AC không làm mở lại duyệt. Thiết kế: `docs/archive/superpowers/specs/2026-10-16-acceptance-criteria-design.md`.

## Vì sao cần ghi

Người đọc sau thấy mọi đường ghi spec đều đi qua `assertScreenEditable`, riêng AC thì không, có thể nghĩ đó là lỗ hổng rồi thêm khoá vào.

## Đánh đổi đã cân nhắc

**QA viết AC sau khi BA chốt spec.** Khoá AC theo màn nghĩa là mỗi lần QA thêm một AC phải reopen màn, kéo BA và reviewer vào một vòng duyệt không liên quan tới nội dung spec.

**AC không đi tới khách.** Thứ được duyệt và gửi khách là spec; AC là tài liệu nội bộ cho QA và dev. Để AC thay đổi sau duyệt không làm sai lệch thứ khách đã thấy.

**Loại bỏ:**
- *Khoá cùng màn* — chặn QA, lý do trên.
- *Vòng duyệt riêng cho AC* (như Overview/Flow) — thêm một quy trình phải quản lý mà chưa ai cần.

## Hệ quả

- Ghi AC vẫn khoá dòng Screen (`FOR UPDATE`) để cấp số AC-n tuần tự, nhưng không xét trạng thái duyệt.
- Có lịch sử (`AcRevision`) để biết AC đổi gì sau duyệt.
- Phần tóm tắt AC trong `get_screen_spec` nằm ngoài fingerprint, để ghi AC không làm hỏng fingerprint của agent đang sửa spec.
- Nếu sau này AC đi vào bản xuất cho khách, xem lại ADR này trước.
