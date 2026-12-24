---
screen_id: sc0102
title: Loan Registration (貸出登録) — Đăng ký cho mượn sách
status: draft
version: 0.1.0
updated: 2026-12-02
updated_by: Tester
figma: https://www.figma.com/design/FIXTUREKEY/Library?node-id=3-4
spec_format: ssot
open_questions: []
waiting_questions: []
depends_on:
  - ../_common/loan-rules.md
---

# sc0102 — Loan Registration (Đăng ký cho mượn)

**Tóm tắt:** Nhân viên quầy nhập thẻ bạn đọc và mã sách để ghi một lượt cho mượn.

## Tổng quan

![sc0102](assets/sc0102_screen.png)

| Khu vực | Có gì |
|---|---|
| A. Tiêu đề | Tiêu đề màn |
| B. Nhập | Mã thẻ, mã sách, hạn trả, nút đăng ký |

## 1. Mục đích

Ghi lại một lượt cho mượn trong vài giây, ngay tại quầy.

## 3. Cách hoạt động

Quét thẻ rồi quét sách. Hạn trả tự điền theo quy tắc chung. Bấm đăng ký để lưu.

## 4. Quy tắc nghiệp vụ

- **BR-1. Điều kiện cho mượn.**<a id="br-1"></a> [Ràng buộc] Bạn đọc không có sách quá hạn và đang mượn dưới 5 cuốn *(_common/loan-rules.md BR-3)*. *(B1, B2, Q1)*
  - Vi phạm → hiện message `E_01`.
- **BR-2. Hạn trả mặc định.**<a id="br-2"></a> [Tính toán] Hạn trả = hôm nay + 14 ngày *(_common/loan-rules.md BR-2)*. Dùng định dạng `YYYY/MM/DD|aaa`. *(B3)*

## 5. Đặc tả dữ liệu

| Trường | Bắt buộc | Mặc định · placeholder | Giới hạn & cách đếm | Bỏ dấu cách | Giá trị / định dạng cho phép | Message lỗi | Chế độ sửa | Nguồn |
|---|---|---|---|---|---|---|---|---|
| B1 会員番号 | Có | Trống | Đúng 8 số | Bỏ đầu / cuối | Số nửa độ rộng | `E_01` | Sửa được | B1 |
| B2 蔵書番号 | Có | Trống | Đúng 10 ký tự | Bỏ đầu / cuối | Chữ và số | `E_02` | Sửa được | B2 |
| B3 返却期限 | Không | Hôm nay + 14 ngày | — | — | Ngày `YYYY/MM/DD` | — | Sửa được | B3 |

## 6. Màn hình: item & hành vi

### A. Tiêu đề (貸出登録)

| ID | Label (tiếng Nhật) | Tiếng Việt | Loại | Hành vi |
|---|---|---|---|---|
| A1 | 貸出登録 | Đăng ký cho mượn | Tiêu đề | — |

### B. Nhập (入力)

| ID | Label (tiếng Nhật) | Tiếng Việt | Loại | Hành vi |
|---|---|---|---|---|
| B1 | 会員番号 | Mã thẻ bạn đọc | Ô chữ | Kiểm tra → [Điều kiện cho mượn · BR-1](#br-1) |
| B2 | 蔵書番号 | Mã sách | Ô chữ | Kiểm tra → [Điều kiện cho mượn · BR-1](#br-1) |
| B3 | 返却期限 | Hạn trả | Ô ngày | Tự điền → [Hạn trả mặc định · BR-2](#br-2) |
| B4 | 登録 | Đăng ký | Nút | → [Bấm đăng ký · UI-1](#ui-1) |

**Hành vi màn hình:**

- **UI-1. Bấm đăng ký.**<a id="ui-1"></a> Bấm `登録` (B4): kiểm tra B1, B2; hợp lệ thì lưu lượt mượn và xoá ô nhập. *(B4, Q1)*

## 7. Message (nguyên văn)

| Mã | Khi nào | Câu | Nguồn |
|---|---|---|---|
| E_01 | Bạn đọc không đủ điều kiện mượn | `貸出できません。` | Q1 |
| E_02 | Mã sách không tồn tại | `蔵書が見つかりません。` | Q1 |

## 8. Tiêu chí nghiệm thu (Acceptance criteria)

#### Khu B — Nhập (入力)

| AC | Quy tắc (BR-n / UI-n / item / trường) | Given (điều kiện) | When (thao tác) | Then (kết quả đúng) |
|---|---|---|---|---|
| AC-1 | [Điều kiện cho mượn · BR-1](#br-1), B1 | Bạn đọc có sách quá hạn | Bấm đăng ký (B4) | Hiện `E_01` |
| AC-2 | [Hạn trả mặc định · BR-2](#br-2), B3 | Hôm nay là 2026/12/01 | Mở màn | B3 hiện `2026/12/15` |
| AC-3 | [Bấm đăng ký · UI-1](#ui-1), B4 | Nhập B1, B2 hợp lệ | Bấm đăng ký (B4) | Lưu lượt mượn, xoá ô nhập |

### Bảng kiểm trạng thái

| Trạng thái | Xử lý | Nguồn |
|---|---|---|
| Đang lưu | Khoá nút đăng ký tới khi lưu xong | [Bấm đăng ký · UI-1](#ui-1) |

## 9. Màn hình liên quan

| Màn | Quan hệ |
|---|---|
| 蔵書検索 (sc0101) | Từ đó chọn sách để mượn |

## 11. Lịch sử thay đổi

| Version | Ngày | Người sửa | Nội dung | Ảnh hưởng |
|---|---|---|---|---|
| 0.1.0 | 2026-12-02 | Tester | Khởi tạo | — |
