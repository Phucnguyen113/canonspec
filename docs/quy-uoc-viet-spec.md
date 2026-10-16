# Quy ước viết spec: tham chiếu quy tắc nghiệp vụ

Áp dụng cho chữ logic của mọi item, kể cả khi AI viết qua MCP (`import_spec`, `audit_spec`).

## Quy ước

> Câu phải tự đọc hiểu khi xoá hết mã. Mã là trích dẫn cuối câu.
> ❌ `User → UI-7, BR-2` ✅ `User không thấy nút (không có quyền thêm) ·@BR-2`
> Tham chiếu quy tắc bằng `@` (theo id), không gõ tay `BR-n`.

Ví dụ trên viết theo cách người đọc thấy. Thứ được lưu là một tham chiếu theo id, dạng `[@Tên quy tắc ·BR-2](spec:node/<id>)`; khi viết qua MCP thì ghi đúng dạng này.

Lý do: người đọc bản xuất có thể tắt mã. Một dòng chỉ gồm mã thì khi tắt mã sẽ không còn gì để đọc. Mã `BR-n` chỉ là trích dẫn, tên quy tắc mới là thứ người đọc thấy trên chip.

## Tên quy tắc

Tên nên ngắn 3–6 chữ (tối đa khoảng 60 ký tự ở ngôn ngữ chính). Editor cảnh báo khi tên dài hơn, nhưng không chặn lưu.

## Mã gõ tay được phát hiện thế nào

Gõ `@` trong ô logic để chọn quy tắc; hệ thống lưu theo id nên đổi tên hay đổi số không làm vỡ tham chiếu. Nếu vẫn gõ tay `BR-2`:

- **Editor**: sau khi lưu, panel item hiện banner "mã viết tay chưa thành tham chiếu" kèm nút chuyển thành tham chiếu. Hệ thống không bao giờ tự chuyển âm thầm, và viewer không đoán mã lúc render.
- **MCP**: các tool ghi trả về `warnings` khi logic có mã gõ tay, và prompt `audit_spec` đánh dấu những dòng logic chỉ gồm mã/tham chiếu mà không có nội dung.
- Excel import nằm ngoài phạm vi: mã trong file Excel được giữ nguyên là chữ.
