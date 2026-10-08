# Link preview được lộ tên screen và tên mục spec cho người chưa đăng nhập

Khi dán link màn hình (kèm `?item=`) vào Slack, Facebook, Teams hay Zalo, thẻ preview hiện **tên screen › số badge + tên mục spec**, ví dụ `Create Jobfair › #1 Múi giờ`. Thông tin này được trả cho request **không có session**. Đây là ngoại lệ có chủ đích với nguyên tắc ở `apps/web/src/lib/project-access.ts`: người không có quyền thì không biết gì, kể cả việc một id có tồn tại hay không.

## Vì sao cần ghi

Crawler của Slack/FB không có session. Nếu không có ngoại lệ này, mọi link đều bị redirect sang `/signin` và preview chỉ hiện "Screen Spec". Người dán link biết đó là app nào, nhưng không biết link trỏ tới màn hay mục nào. Bản branded chung (logo + tên app) đã được thử trước và bị đánh giá là "chả có công dụng gì lắm".

Người đọc sau gặp `apps/web/src/app/[locale]/link-preview/` mà không biết quyết định này có thể nghĩ đó là lỗ hổng rồi đóng lại, hoặc ngược lại, thêm dữ liệu vào preview mà không biết giới hạn đã chốt.

## Đánh đổi đã cân nhắc

**Nhận diện bot bằng User-Agent không phải là ranh giới bảo mật.** UA ai cũng giả được, và trang `link-preview` cũng gọi thẳng được. Nên thực chất là: **ai cầm link đều đọc được tên screen và tên mục**. Id là cuid không đoán được, nên chỉ lộ khi link bị chuyển tiếp ra ngoài.

**Tên vẫn có thể là nội dung.** Tên mục như "Thanh toán qua VNPay" nói về tính năng của khách hàng. Chấp nhận, vì đây đúng là thứ người nhận link cần thấy.

**Loại bỏ:**
- *Ảnh chụp design* — ảnh design chính là nội dung, rủi ro cao hơn tên rất nhiều.
- *Tên project* — dễ lộ tên khách hàng, trong khi tên screen + mục đã đủ để nhận ra link.
- *Công tắc bật/tắt theo project* — cần migration và UI settings. Chưa có dự án nào yêu cầu tắt; thêm sau nếu dự án NDA cần.
- *Slack app unfurl có xác thực* — chỉ lộ cho người trong workspace, nhưng nặng (Slack app, map user) và không chạy với FB/Zalo.

## Hệ quả

**Chỉ lộ đúng ba thứ:** `Screen.name`, `Node.badgeNumber`, `Node.itemName` (theo locale trong URL, fallback về ngôn ngữ chính của project). Không có tên project, ảnh design, nội dung spec. Muốn thêm gì vào preview phải sửa ADR này trước.

**Id sai hoặc không khớp nhau thì trả thẻ chung**, giống hệt id không tồn tại: screen không thuộc project trong URL → "Screen Spec"; item không thuộc screen → chỉ tên screen. Trang không thành công cụ dò id.

**Chỉ áp dụng khi không có cookie session.** Người dùng thật, kể cả khi UA lạ, vẫn đi luồng thường. Trang preview đặt `noindex`.
