# Tổng quan dự án: Thư viện Thông Minh

Cập nhật: 2026/12/01. Dành cho team dev, QA, BrSE.

Hệ thống giúp thư viện công cộng quản lý sách và lượt mượn.

## 1. Sản phẩm

Nhân viên tra cứu sách và ghi cho mượn / trả tại quầy, trên máy tính.

## 2. Người dùng và vai trò

| Vai trò | Mã | Việc chính |
| --- | --- | --- |
| Thủ thư (司書) | LB | Quản lý kho sách, thêm sách, duyệt ngoại lệ |
| Nhân viên quầy (受付) | CT | Tìm sách, ghi cho mượn và trả |

## 3. Luồng tổng thể

Tìm sách (sc0101) rồi đăng ký mượn (sc0102).
