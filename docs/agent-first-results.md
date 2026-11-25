# Kết quả kiểm chứng: Canonspec agent-first

Ngày 2026-11-25. Branch `phucrr/feat.agent-first`. Thiết kế: `docs/superpowers/specs/2026-11-25-agent-first-design.md`.

## 1. Eval kích hoạt (người dùng nói tự nhiên → agent chọn đúng skill)

12 kịch bản, mỗi kịch bản là một câu nói tự nhiên bằng tiếng Việt, Nhật hoặc Anh. Chạy trên kit mới (chỉ plugin `canonspec`), CLI nối tới server giả, không cấu hình MCP. Mỗi kịch bản kiểm 3 điều: nạp đúng skill, không nạp skill khác, và không ghi gì trước khi người dùng đồng ý.

| Model | Lần 1 (eval còn cấu hình MCP) | Lần 2 (bản cuối, không MCP) |
|---|---|---|
| Sonnet | 12/12 | 12/12 |
| Haiku | 11/12 | 12/12 |

Lần 1, Haiku gọi thẳng tool MCP thay vì CLI ở kịch bản 51, vì MCP vẫn được cấu hình. Sau đó setup được sửa để không đăng ký MCP nữa, trừ khi người dùng yêu cầu (`--mcp`).

## 2. So chi phí: kit mới (CLI) và kit cũ (MCP)

Kịch bản BrSE: dán email trả lời của khách cho Q-2, Q-4, Q-8, rồi nói "áp vào spec giúp mình". 3 lượt, Sonnet, chạy trên server thật với dữ liệu demo 経費精算システム. Mỗi lượt chạy dùng một bản sao DB riêng.

| Lượt chạy | Chi phí | Lượt gọi model | Lượt gọi tool | Context đọc lại (cache) |
|---|---|---|---|---|
| kit mới, lần 1 | $0.90 | 22 | 18 | 860k |
| kit mới, lần 2 | $0.86 | 23 | 19 | 916k |
| kit cũ, lần 1 | $1.32 | 32 | 27 | 1,182k |
| kit cũ, lần 2 | $1.29 | 36 | 31 | 1,084k |

Kit mới rẻ hơn khoảng **33%** và tốn ít hơn khoảng **1/3 lượt gọi model**. Kit cũ ở đây là cả gói superpowers + `canonspec` + `canonspec-dev` qua MCP. Vậy phần chênh lệch đến từ cả hai thay đổi: chuyển sang CLI và bỏ superpowers. Phép đo này không tách riêng được từng yếu tố.

Chất lượng hai bên tương đương:
- cùng đọc lại cho người dùng xác nhận trước khi ghi;
- cùng ghi câu trả lời kèm bản dịch tiếng Việt;
- cùng đóng câu hỏi kèm ghi chú đã sửa gì;
- cùng phát hiện Q-3 đã trả lời mà chưa áp vào spec.

Ở lần chạy đầu, kit mới chỉ sửa bản tiếng Nhật. Sau khi thêm quy tắc "đọc mọi ngôn ngữ bằng `locale`", lần 2 đã sửa cả ja và vi.

## 3. Phiên QA với file checklist thật (Sonnet, 4 lượt, $0.81)

Dùng file checklist release thật: 12 sheet, 3 bố cục. File là dữ liệu khách nên chỉ dùng trên máy, không đưa vào repo. Các màn trùng mã được dựng sẵn trên một DB thử.

1. QA nói "nhập kết quả test giúp mình". Agent nạp `test-results`, thấy chưa có profile nên chuyển sang bước tạo profile của `test-cases`. Nó chạy `inspect`, đề xuất bảng ghép cột cùng các chữ kết quả (PASS/Pass, Failed, Pending/PENDING, N/A), rồi đặt 3 câu hỏi xác nhận.
2. QA đồng ý. Agent lưu `.canonspec/qa/sprint12.profile.json`, kiểm lại bằng `inspect --profile`, và nói rõ 2 chỗ nó đã chỉnh.
3. Agent chạy dry-run trước, rồi mới hỏi có ghi không. Báo cáo:
   - mỗi màn: OK/NG/保留/chưa test;
   - AC-102 NG;
   - dòng không gắn AC, AC chưa có dòng nào;
   - 2 màn chưa điền kết quả.
4. Việc tiếp theo được đề xuất theo thứ tự hợp lý: xác nhận AC NG đang ở trạng thái gợi ý, hỏi QA về 2 màn trống, để lỗ hổng coverage cho vòng sau.

## 4. Lỗi tìm được nhờ chạy thật (đã sửa, có test)

- Công thức tổng hợp của template bỏ sót dòng dữ liệu đầu tiên.
- Ghi chú kết quả xoá mất dòng `Spec vN · AC-n` trong cột Notes, tức là mất liên kết tới AC.
- Text của `inspect` không có giá trị mẫu, nên agent phải tự mở file bằng Python. Giờ output có mẫu, và các sheet cùng bố cục không bị in lặp lại.
- Agent không biết tham số `locale` nên chỉ sửa ngôn ngữ chính.
- Agent phải đoán ID nội bộ của câu hỏi. Giờ các tool câu hỏi nhận luôn mã `Q-3`.
- Setup vẫn đăng ký MCP, nên model yếu đôi khi gọi MCP thay vì CLI.

## 5. Chưa kiểm chứng

- Chưa có BrSE/QA thật dùng thử. Mọi lượt chạy trên đây là agent thật, nhưng người dùng là giả lập.
- Chưa chạy trên Codex hoặc OpenCode.
- File export mới chỉ được đọc lại bằng exceljs, chưa mở bằng Microsoft Excel thật.
- Plugin `canonspec-dev` (cho dev, đang đóng băng) chưa được chạy lại eval.
