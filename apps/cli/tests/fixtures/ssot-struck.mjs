// Synthetic screen (invented library-app text) with the two structures of Task 12: keys struck out by the BrSE
// (`~~A2~~`, `~~AC-2~~`, `~~Q2~~`, `- ~~**UI-2. …**~~`), one of them reused by a live row (A3), and AC / question
// rows that continue after a blank line inside the same table. The line number of each row is in the comment.

export const STRUCK_SPEC = [
  '---', // 1
  'screen_id: sc0103',
  'title: Book Return (返却) — Trả sách',
  'spec_format: ssot',
  '---', // 5
  '',
  '# sc0103 — Trả sách', // 7
  '',
  '## 4. Quy tắc nghiệp vụ', // 9
  '',
  '- **BR-1. Hạn trả.**<a id="br-1"></a> Hạn trả 14 ngày kể từ ngày mượn.', // 11
  '- ~~**BR-2. Phí in phiếu.**~~<a id="br-2"></a> Bỏ ở 0.2.0.', // 12
  '  - Không còn in phiếu trả.', // 13
  '',
  '## 6. Màn hình: item & hành vi', // 15
  '',
  '### A. Khung trả (返却)', // 17
  '',
  '| ID | Label (tiếng Nhật) | Tiếng Việt | Loại | Hành vi |',
  '|---|---|---|---|---|',
  '| A1 | 図書番号 | Mã sách | Ô nhập | Quét mã sách |', // 21
  '| ~~A2~~ | 印刷 | In phiếu | Nút | Bỏ ở 0.2.0 |', // 22
  '|  ~~A3~~  | 旧返却 | Trả (cũ) | Nút | Thay bằng A3 mới |', // 23
  '| A3 | 返却 | Trả | Nút | → [Bấm trả · UI-1](#ui-1) |', // 24
  '',
  '- **UI-1. Bấm trả.**<a id="ui-1"></a> Bấm `返却` (A3): ghi nhận sách đã trả.', // 26
  '- ~~**UI-2. Bấm in.**~~<a id="ui-2"></a> Bỏ cùng A2.', // 27
  '',
  '## 8. Tiêu chí nghiệm thu', // 29
  '',
  '#### Khu A — Khung trả', // 31
  '',
  '| AC | Quy tắc | Given | When | Then |',
  '|---|---|---|---|---|',
  '| AC-1 | [Bấm trả · UI-1](#ui-1), A3 | Sách đang mượn | Bấm `返却` | Sách về kho |', // 35
  '| ~~AC-2~~ | ~~UI-2~~, A2 | Bỏ ở 0.2.0 | | |', // 36
  '',
  '| AC-3 | BR-1, A1 | Sách quá hạn 2 ngày | Bấm `返却` | Báo phí trễ hạn |', // 38
  '',
  '',
  '| AC-4 | BR-1, A1 | Sách đúng hạn | Bấm `返却` | Không báo phí |', // 41
].join('\n');

export const STRUCK_QA = [
  '# sc0103 — Câu hỏi', // 1
  '',
  '| # | Mức | Vấn đề | Nguồn | Người hỏi | Phương án | Trả lời | Status |',
  '|---|---|---|---|---|---|---|---|',
  '| Q1 | Cao | Phí trễ tính theo ngày hay giờ | BR-1 | Team | a) Ngày · b) Giờ | a) Ngày | Reflected |', // 5
  '| ~~Q2~~ | Thấp | In phiếu khổ nào | A2 | Team | — | | Open |', // 6
  '',
  '| Q3 | Trung | Người khác trả hộ có được không | A1 | Team | — | | Open |', // 8
  '| Q4 | Thấp | Sách hỏng có nhận trả không | A1 | Team | — | | Waiting |', // 9
].join('\n');
