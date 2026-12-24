---
screen_id: sc0101
title: Book Search (蔵書検索) — Tìm sách trong thư viện
status: draft
version: 0.2.0
updated: 2026-12-01
updated_by: Tester
figma: https://www.figma.com/design/FIXTUREKEY/Library?node-id=1-2
spec_format: ssot
open_questions: [Q3]
waiting_questions: [Q2]
release:
depends_on:
  - ../_common/loan-rules.md
  - ../_common/messages.md
---

# sc0101 — Book Search (Tìm sách)

**Tóm tắt:** Nhân viên thư viện tìm sách theo từ khoá và thể loại, xem tình trạng còn sách hay đang cho mượn.

> Bản chuẩn của màn sc0101. Câu hỏi: [`sc0101_QA.md`](sc0101_QA.md).

## Tổng quan

![sc0101](assets/sc0101_screen.png)

| Khu vực | Có gì |
|---|---|
| A. Tiêu đề | Tiêu đề màn, nút thêm sách |
| B. Tìm kiếm | Ô từ khoá, ô thể loại, nút tìm |
| C. Kết quả | Số kết quả, bảng sách |

## 1. Mục đích

Tìm nhanh một cuốn sách để biết còn trên kệ hay đã cho mượn. Tìm theo tên, tác giả hoặc mã ISBN.

### Ngoài phạm vi

- Đặt trước sách (làm ở màn khác).
- Nhập kho sách mới.

## 2. Role & quyền

| Chức năng | Thủ thư (LB) | Nhân viên quầy (CT) | Quy tắc |
|---|---|---|---|
| Tìm sách | Có | Có | [Ghép điều kiện tìm · BR-1](#br-1) |
| Thêm sách (A2) | Có | Không | [Nút thêm sách · UI-1](#ui-1) |

## 3. Cách hoạt động

Mở màn: hiện toàn bộ sách, 20 dòng một trang. Nhập từ khoá rồi bấm tìm: danh sách thu hẹp. Bấm một dòng: mở chi tiết sách.

## 4. Quy tắc nghiệp vụ

#### Tìm sách

- **BR-1. Ghép điều kiện tìm.**<a id="br-1"></a> [Ràng buộc] Danh sách chỉ gồm sách thoả cả từ khoá (B1) và thể loại (B2) (AND). *(B1, B2, Q1)*
  - Từ khoá trống → không lọc theo từ khoá.
  - Thể loại chưa chọn → không lọc theo thể loại.
- **BR-2. Tìm theo từ khoá.**<a id="br-2"></a> [Ràng buộc] Khớp tên sách, tác giả hoặc ISBN, bỏ dấu cách đầu / cuối *(_common/loan-rules.md BR-1)*. Xem thêm [Ghép điều kiện tìm · BR-1](#br-1).
- **BR-3. Số kết quả.**<a id="br-3"></a> [Tính toán] Số ở `全N件` (C1) là tổng số sách thoả điều kiện, đếm cả các trang. *(C1)*

## 5. Đặc tả dữ liệu

| Trường | Bắt buộc | Mặc định · placeholder | Giới hạn & cách đếm | Bỏ dấu cách | Giá trị / định dạng cho phép | Message lỗi | Chế độ sửa | Nguồn |
|---|---|---|---|---|---|---|---|---|
| B1 キーワード | Không | Trống · placeholder `キーワード` | Tối đa 100 ký tự | Bỏ đầu / cuối | Chữ bất kỳ, không gồm `a \| b` dạng lệnh | — | Sửa được | B1, Q1 |
| B2 ジャンル | Không | Chưa chọn | — | — | `文学`, `科学`, `歴史`; chọn 1 giá trị | — nguồn không ghi | Sửa được | B2 |

### Dữ liệu hiển thị

| Trường | Hiển thị | Định dạng | Nguồn |
|---|---|---|---|
| C1 件数 | Số sách thoả điều kiện | `全N件` | C1 |
| C2 書名 | Tên sách | Chữ, cắt dài thành `…` | C2, Q2 |

## 6. Màn hình: item & hành vi

**ID** = mã trên ảnh chú thích. Cột **Hành vi** trỏ tới quy tắc của item.

### A. Tiêu đề (蔵書検索)

| ID | Label (tiếng Nhật) | Tiếng Việt | Loại | Hành vi |
|---|---|---|---|---|
| A1 | 蔵書検索 | Tìm sách | Tiêu đề | — |
| A2 | 蔵書追加 | Thêm sách | Nút | → [Nút thêm sách · UI-1](#ui-1) |
| A3 | ヘルプ | Trợ giúp | Link | Mở trang trợ giúp, không có ô trên ảnh |

**Hành vi màn hình:**

- **UI-1. Nút thêm sách.**<a id="ui-1"></a> Nút `蔵書追加` (A2) ở góc phải. Chỉ thủ thư thấy nút. *(A2, Q1)*
  - Bấm nút: mở màn thêm sách.

### B. Tìm kiếm (検索)

| ID | Label (tiếng Nhật) | Tiếng Việt | Loại | Hành vi |
|---|---|---|---|---|
| B1 | キーワード | Từ khoá | Ô chữ | Nhập từ khoá → [Tìm theo từ khoá · BR-2](#br-2); xoá nhanh bằng B3 |
| B2 | ジャンル | Thể loại | Ô chọn | Chon 1 thể loại → [Ghép điều kiện tìm · BR-1](#br-1) |
| B3 | 検索 | Tìm | Nút | → [Bấm tìm · UI-2](#ui-2) |
| B4 | 並び順 | Sắp xếp | Slider | Kéo để đổi thứ tự (loại này chưa có trong danh sách loại) |

- **UI-2. Bấm tìm.**<a id="ui-2"></a> Bấm `検索` (B3) hoặc Enter ở B1: tải lại danh sách theo điều kiện, về trang 1. *(B3, Q2)*

### C. Kết quả (結果)

| ID | Label (tiếng Nhật) | Tiếng Việt | Loại | Hành vi |
|---|---|---|---|---|
| C1 | 全N件 | Số kết quả | Nhãn | → [Số kết quả · BR-3](#br-3) |
| C2 | 書名 | Tên sách | Cột bảng | Bấm dòng mở chi tiết; hạn mượn xem *(_common/loan-rules.md BR-2)* |

## 7. Message (nguyên văn)

| Mã | Khi nào | Câu | Nguồn |
|---|---|---|---|
| (riêng màn) | Tìm không ra sách | `該当する蔵書がありません。` *(Q1)* | Q1 |
| M_01 | Mất kết nối | Dùng câu chung *(_common/messages.md BR-1)* | _common |

## 8. Tiêu chí nghiệm thu (Acceptance criteria)

> Nhân vật: `Staff` = nhân viên quầy, `Lib` = thủ thư.

#### Khu A — Tiêu đề (蔵書検索)

| AC | Quy tắc (BR-n / UI-n / item / trường) | Given (điều kiện) | When (thao tác) | Then (kết quả đúng) |
|---|---|---|---|---|
| AC-1 | [Nút thêm sách · UI-1](#ui-1), A2 | `Lib` ở màn | Bấm `蔵書追加` (A2) | Mở màn thêm sách |
| AC-2 | [Nút thêm sách · UI-1](#ui-1), A2 | `Staff` ở màn | Nhìn góc phải | Không thấy nút `蔵書追加` |
| AC-3 | [Ghép điều kiện tìm · BR-1](#br-1), B2 | `Staff` đã chọn `科学` | Bấm tìm | Chỉ còn sách thể loại `科学` |

#### Khu B — Tìm kiếm (検索)

| AC | Quy tắc (BR-n / UI-n / item / trường) | Given (điều kiện) | When (thao tác) | Then (kết quả đúng) |
|---|---|---|---|---|
| AC-4 | [Tìm theo từ khoá · BR-2](#br-2), B1 | `Staff` nhập `吾輩 \| 猫` ở B1 | Bấm tìm (B3) | Tìm đúng chuỗi đó, kết quả theo tên sách *(Q1)* |
| AC-5 | [Bấm tìm · UI-2](#ui-2), B3, B99 | `Staff` ở trang 3 | Bấm tìm (B3) | Về trang 1 |

#### Khu C — Kết quả theo trạng thái (結果)

| AC | Quy tắc (BR-n / UI-n / item / trường) | Given (điều kiện) | When (thao tác) | Then (kết quả đúng) |
|---|---|---|---|---|
| AC-6 | [Số kết quả · BR-3](#br-3), C1 | Có 45 sách thoả điều kiện | Mở màn | Hiện `全45件` |
| AC-7 | Dòng sách, C2 | `Staff` thấy danh sách | Bấm một dòng | Mở chi tiết sách đó *(Q3)* |

### Bảng kiểm trạng thái

| Trạng thái | Xử lý | Nguồn |
|---|---|---|
| Đang tải | Biểu tượng tải giữa bảng *(_common/messages.md BR-2)* | _common/messages.md BR-2 |
| Không có dữ liệu | Hiện câu `該当する蔵書がありません。`; đếm thành `全0件` | [Số kết quả · BR-3](#br-3) |

## 9. Màn hình liên quan

| Màn | Quan hệ |
|---|---|
| 蔵書詳細 | Bấm dòng (C2) sang màn này |
| 貸出登録 (sc0102) | Từ chi tiết sách bấm mượn |

## 10. Đối chiếu nguồn

### Thông tin tài liệu

Tạo từ ảnh màn ngày 2026-12-01.

### ID giữ từ bản cũ

Không có.

## 11. Lịch sử thay đổi

| Version | Ngày | Người sửa | Nội dung | Ảnh hưởng |
|---|---|---|---|---|
| 0.1.0 | 2026-11-28 | Tester | Khởi tạo | — |
| 0.2.0 | 2026-12-01 | Tester | Thêm khu C | — |
