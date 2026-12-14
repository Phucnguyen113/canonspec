# Realtime phát sự kiện bằng pg_notify trong transaction, qua một tiến trình WebSocket riêng

Cập nhật trực tiếp và hiện diện dùng một tiến trình WebSocket riêng (`canonspec-realtime`) chạy cạnh app Next.js. Các hàm ghi phát sự kiện bằng `pg_notify` **bên trong transaction** của chính chúng; tiến trình realtime `LISTEN` rồi phát tới client. Hiện diện chỉ nằm trong bộ nhớ của tiến trình đó. Thiết kế: `docs/archive/superpowers/specs/2026-10-22-realtime-presence-design.md`.

## Vì sao cần ghi

Người đọc sau thấy `publishScreenEvent(tx, …)` rải ở nhiều hàm ghi có thể muốn gom về một trigger Postgres hay một Prisma middleware; hoặc thấy hai service systemd và muốn nhập vào một custom server Next.

## Đánh đổi đã cân nhắc

**Phát trong transaction:** Postgres chỉ gửi NOTIFY khi commit, nên không bao giờ phát một thay đổi đã rollback, mà không cần bảng outbox.

**Loại bỏ:**
- *Trigger trên bảng* — không biết ai sửa (toast cần tên, cần phân biệt agent), phải tra `screenId` bằng SQL cho từng bảng.
- *Prisma middleware/extension tự phát* — chạy theo từng câu lệnh, không biết ranh giới transaction lẫn ngữ nghĩa "một lần sửa".
- *Custom server Next gộp WebSocket* — Next.js route handler không phục vụ WebSocket; custom server bỏ mất cách chạy `next start` chuẩn và làm deploy hiện tại phức tạp hơn một service thứ hai.
- *Dịch vụ SaaS (Liveblocks, PartyKit)* — đưa dữ liệu spec của khách ra bên thứ ba, trái hướng self-host.

## Hệ quả

- Mỗi hàm ghi dữ liệu thuộc màn phải gọi `publishScreenEvent`; một test quét tĩnh chặn việc quên.
- Sự kiện không mang nội dung spec — client lấy dữ liệu qua render có kiểm tra quyền.
- Một instance: hiện diện mất khi tiến trình khởi động lại. Chạy nhiều instance cần chuyển hiện diện sang kho dùng chung (Redis) — xem lại ADR này trước.
- `NEXT_PUBLIC_REALTIME_URL` trống thì tắt realtime; app hoạt động như trước.
