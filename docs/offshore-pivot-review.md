# Đánh giá sau khi chuyển hướng sang team offshore

Ngày 2026-11-21. Branch `phucrr/feat.offshore-pivot` (worktree `~/php/worktrees/canonspec-offshore`), 11 commit trên master `ba868e67`, chưa push.

## 1. Đã làm gì, và vì sao

Benchmark trước đó cho thấy agent code tốt như nhau dù có hay không có spec. Code là nguồn sự thật cho câu hỏi "app đang làm gì", và agent đọc code rất nhanh. Giá trị thật của spec nằm ở chỗ khác: nó là **ý định mà khách đã duyệt, tách khỏi code**. Người làm việc hằng ngày trên tài liệu này là BrSE, QA và PM trong dự án offshore, và tài liệu của họ là Excel.

Vì vậy tôi đổi hai thứ:

- **Người dùng chính** chuyển từ "vibe coder" sang team offshore.
- **Việc của agent** chuyển từ "đọc spec trước khi code" sang "làm phần giấy tờ thay người": soạn spec, ghi câu hỏi cho khách, áp câu trả lời vào spec, xuất và nhập lại file Excel, và báo cho dev biết điểm nào chưa chốt hoặc đang NG.

| Tính năng | Cho ai | Trước | Sau |
|---|---|---|---|
| 画面設計書 Excel | BrSE → khách | Chỉ có ZIP HTML | Workbook gồm danh sách màn, mỗi màn một sheet (ảnh có đánh số, mọi item, business rule), lịch sử thay đổi. Cột giống template import nên nhập lại được |
| テスト仕様書 Excel | QA | AC chỉ xem được trên web | Mỗi AC một dòng; có cột kết quả, ngày, người test, mã bug; sheet tổng hợp tự tính tiến độ |
| Q&A (質問管理表) | BrSE ↔ khách | Không có | Câu hỏi Q-n gắn với màn/item; agent tự ghi điểm chưa rõ; xuất Excel với ô vàng cho khách điền; nhập lại file khách gửi; đóng câu hỏi kèm ghi chú "đã sửa gì" |
| Kết quả test nhập ngược | QA → PM/Dev | Không có | `test-import`; NG hiện trên danh sách màn, trên tab AC và trong spec mà agent đọc |
| Cờ "spec đổi sau AC" | QA/BrSE | Không có | AC viết trước khi spec của item nó kiểm tra bị đổi thì được đánh dấu cần xem lại (web, Excel, MCP) |
| Màn code-first đạt 100% | PM | Màn không có design kẹt ở 25%, lần duyệt nào cũng phải xác nhận | Màn chưa có design nào thì không đòi gắn neo |
| Chip trên danh sách màn | PM | Chỉ có độ hoàn thành | Thêm "Q&A 未回答 n", "回答済・未反映 n", "テスト NG n" |
| Skill trong kit | Agent | — | Read-back có mục "Điểm mở" → đề xuất hỏi khách; áp câu trả lời vào cả item lẫn AC; lệnh `excel`, `qa-import`, `test-import` |

Số lần dùng trong giới hạn: **1 lần làm lại hướng** (chuyển sang offshore) trên tối đa 5, và **6 lần cải tiến** trên tối đa 10. Các cải tiến là: 画面設計書 liệt kê đủ item, Q&A chỉ xuất câu còn mở, completeness cho màn code-first, chip Q&A trên danh sách màn, nhập kết quả test, cờ "spec đổi sau AC".

## 2. Nhận xét với tư cách người dùng

Tôi đóng vai BrSE của dự án mẫu "経費精算システム (ABC商事)": khách Nhật, spec viết bằng ja (ngôn ngữ chính) và vi, 2 màn. Phần lớn công việc tôi giao cho Claude Code (Sonnet) có cài plugin `canonspec` build từ branch này. Agent chạy 6 lượt, tổng chi phí khoảng **$3.7**.

### BrSE: giá trị rõ nhất

- **Agent không tự đoán điểm mở mà ghi thành câu hỏi.** Với yêu cầu 3 dòng cho màn 承認一覧, phần read-back của agent có mục riêng "Điểm mở": phân trang, có gửi mail khi duyệt/trả lại không, có cho tự duyệt không. Sau khi tôi đồng ý, agent tạo Q-5..Q-7 gắn đúng item. Trong item, agent ghi phần chưa rõ là 「未確定（Q&A参照）」 chứ không bịa ra. Nếu làm theo cách cũ, những điểm này hoặc bị dev tự quyết, hoặc đến lúc nghiệm thu mới lộ ra.
- **Câu trả lời đi thẳng vào spec.** Tôi dán email trả lời của khách. Agent ghi câu trả lời kèm bản dịch tiếng Việt cho đội dev, lập bảng sửa spec (cũ → mới) kèm AC mới, và **tự phát hiện Q-6 mới được trả lời một nửa** (chưa nói comment có nằm trong mail không), rồi đề xuất Q-8. Khi tôi đồng ý, agent ghi spec, thêm AC, đóng câu hỏi với ghi chú như "EXP_002 #7/#8: 承認・差戻し後に申請者へメール通知を明記 (AC-15, AC-16)". Đây đúng là phần việc BrSE hay làm thiếu: ghi lại câu trả lời đã được áp vào đâu.
- **Excel là thứ gửi được ngay.** 質問管理表 có ô vàng cho khách điền. Khách chèn thêm cột hay đổi tên header thì file vẫn nhập lại được, và nhập lần hai không ghi trùng. 画面設計書 có ảnh đánh số khớp với bảng item. Trước đây đồng bộ giữa ảnh và bảng là việc làm tay mất nhiều thời gian nhất.
- **Ước lượng tiết kiệm** (chưa đo trên dự án thật): soạn 画面設計書 Excel cho 2 màn bằng tay mất khoảng 2–3 giờ, cộng mỗi vòng Q&A khoảng 30–60 phút để gom câu hỏi, dịch, cập nhật spec và cập nhật bảng Q&A. Với công cụ, phần này còn lại là đọc read-back và trả lời yes/no.

Điểm còn yếu:
- Template Excel đang là một template cố định (cột theo bộ import hiện có). Mỗi khách có template riêng, nên cần có ánh xạ template theo từng khách.
- Bảng Q&A có cột tiếng Việt khi gửi khách Nhật. Team thấy tiện, nhưng khách thấy thừa; nên có tuỳ chọn ẩn đi.
- Cài đặt ngôn ngữ dự án (ja chính + vi) chưa làm được qua MCP; agent vẫn phải nhờ người vào web.

### QA: có giá trị, cần kiểm chứng với QA thật

- テスト仕様書 sinh từ AC và đánh dấu "未確定" cho AC chưa được người xác nhận. Kết quả có dropdown OK/NG/保留/対象外, sheet tổng hợp tự tính tiến độ.
- Nhập ngược kết quả: NG kèm mã bug hiện trên tab AC và trên danh sách màn. Lần xuất sau, kết quả cũ được điền sẵn. Ô ghi sai kiểu "たぶんOK" bị báo ra chứ không bị đoán.
- **Cờ "spec đổi sau AC"** đến từ chính lúc tôi đọc như QA: AC-3/AC-4 vẫn ghi thông báo lỗi cũ sau khi Q-1 đổi spec. Ở lượt chạy thử thứ 6, agent tự dựa vào cờ này để đề xuất sửa AC-3/AC-4 và nhắc "cần cho QA test lại".
- Còn yếu: kết quả chỉ lưu lần gần nhất, chưa có lịch sử từng lần chạy. Cũng chưa có liên kết sang hệ thống bug (Backlog/Redmine/Jira); mã bug chỉ là chữ.

### PM: nhìn một màn là biết đang vướng ở đâu

- Danh sách màn hiện "Q&A 未回答 1件 · テスト NG 1件 · 回答済・未反映 1件". Đây đúng là ba việc PM phải đi nhắc: khách chưa trả lời, QA đang báo lỗi, BrSE chưa áp câu trả lời vào spec.
- Màn code-first không còn kẹt ở 25%.
- Còn thiếu: chưa có trang tổng hợp cả dự án (số câu hỏi quá hạn, tiến độ test theo ngày), và câu hỏi chưa có hạn trả lời.

### Dev (và coding agent): giá trị gián tiếp nhưng có thật

- `get_screen_spec` giờ có các mục "Open questions to the client (chưa chốt, đừng làm như đã chốt)", "NG in the latest QA run" và "Spec changed after these criteria". Ở lượt 6, agent phân biệt được **AC-5 NG là lỗi code, không phải lỗi spec**, vì spec nói rõ "30,000円以上は必須".
- Agent còn tự tìm ra một **lỗ hổng nghiệp vụ thật**: EXP_001 không quy định ai là người duyệt, trong khi EXP_002 lọc "đơn gửi tới mình" và Q-7 cấm tự duyệt. Agent đề xuất hỏi khách (Q-9) thay vì tự quyết.
- Kết luận cũ vẫn đúng: spec không làm agent code giỏi hơn. Giá trị ở đây là agent biết **điểm nào chưa được phép code** và **điểm nào QA đang báo sai so với spec**.

## 3. Kết luận

**Hướng offshore có giá trị rõ hơn hướng cũ.** Lý do không phải agent code tốt hơn. Lý do là agent gánh phần giấy tờ mà người phải làm hằng ngày: hỏi khách, áp câu trả lời, giữ test case khớp spec, xuất ra đúng loại file khách nhận. Phần này đo được bằng giờ công của BrSE và QA, không phụ thuộc vào chất lượng code.

Thứ tự giá trị theo cảm nhận khi dùng: (1) Q&A + agent ghi điểm mở, (2) 画面設計書 Excel, (3) vòng QA (テスト仕様書 + kết quả + cờ "spec đổi"), (4) chip cho PM.

## 4. Chưa kiểm chứng, rủi ro

- **Chưa có người dùng thật.** Mọi nhận xét ở trên đến từ một BrSE giả lập (tôi) và một agent thật. Bước kiểm chứng quan trọng nhất vẫn là phỏng vấn và cho 3–5 BrSE/QA dùng thử trên một dự án thật.
- File Excel mới chỉ mở bằng LibreOffice và SheetJS, **chưa mở bằng Microsoft Excel thật**. Cần kiểm tra ảnh, data validation, conditional format và hàng/cột ẩn.
- Lệnh `npx canonspec-sync@<version> excel|qa-import|test-import` cần publish phiên bản mới; khi chạy thử tôi dùng shim gọi bản local.
- Thay đổi skill của kit chưa qua A/B eval theo quy ước. Mới có một lần chạy thử 6 lượt với Sonnet, hành vi đúng như mong muốn.
- Có 2 migration mới (`Question`, kết quả test trên AC) cần deploy. Không có thay đổi phá dữ liệu cũ.
- Định nghĩa completeness đổi: màn không có design nào thì không đòi gắn neo. Tôi cho là đúng, nhưng đây là thay đổi về hành vi duyệt; bạn nên xem lại.

## 5. Đề xuất bước tiếp

1. Bạn tự xem lại branch (đặc biệt là thay đổi completeness), mở các file Excel mẫu bằng Microsoft Excel, rồi merge.
2. Dùng thử trên một dự án thật ở công ty với 1 BrSE + 1 QA trong 2 tuần, đo giờ công cho 画面設計書 / Q&A / テスト仕様書 so với cách cũ.
3. Theo phản hồi: ánh xạ template Excel theo từng khách, hạn trả lời cho câu hỏi, lịch sử kết quả test, liên kết bug tracker.

## Phụ lục: kiểm chứng kỹ thuật

- Web unit: 2043 test pass (15 skipped). Có 2 test fail giữa chừng do thay đổi completeness; tôi đã sửa fixture và thêm test cho hành vi mới. CLI: 484 pass. Kit: 888 pass (2 test chập chờn sẵn có, chạy riêng thì pass). Shared: 863 pass. Typecheck sạch; lint không có lỗi mới.
- Chạy thử end-to-end trên dev server riêng (DB `canonspec_offshore`): MCP → Excel → "khách" sửa file (chèn cột, đổi header) → nhập lại; QA điền kết quả (chèn cột, ghi sai kiểu) → nhập lại; agent thật 6 lượt.
