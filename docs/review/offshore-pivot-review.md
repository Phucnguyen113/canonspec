# Đánh giá bản làm lại theo hướng team offshore

Ngày 2026-11-21. Người đánh giá: một agent Claude khác với agent đã làm bản này, đọc code chứ không chỉ đọc báo cáo.

- Nhánh được đánh giá: `phucrr/feat.offshore-pivot` (13 commit trên master, worktree gốc `~/php/worktrees/canonspec-offshore`, không bị sửa).
- Nhánh chứa đánh giá và các bản sửa: `phucrr/review-offshore-pivot`, tách từ nhánh trên. Chưa push, chưa merge.
- Tài liệu đã đọc: README, `docs/offshore-pivot-review.md` (bản tự đánh giá của agent trước), `docs/archive/superpowers/specs/2026-11-20-offshore-pivot-design.md`, toàn bộ diff `master..HEAD` phần lõi (Q&A, Excel, nhập kết quả test, completeness, MCP, CLI, skill).
- So sánh với OpenSpec v2.1.1 và GitHub Spec Kit v1.4.3 (cả hai phát hành ngày 2026-11-19), đọc README và tài liệu concepts, team-workflow, multi-language, cùng các lệnh `clarify`, `analyze`, `checklist`, `converge` và template spec của Spec Kit.

## 1. Tóm tắt

Hướng đi hợp lý và có cơ sở. Benchmark trước đó cho thấy spec không làm agent code giỏi hơn, nên giá trị của spec phải tìm ở chỗ khác. Agent trước đặt giá trị vào **giấy tờ giữa team offshore và khách Nhật**: 画面設計書, 質問管理表, テスト仕様書. Đây là nỗi đau có thật, đo được bằng giờ công BrSE/QA, và sản phẩm đã có sẵn phần lớn dữ liệu cần thiết (item, AC, lịch sử phiên bản, Change Request).

Phần làm tốt nhất là vòng Q&A: agent ghi điểm chưa rõ thành câu hỏi thay vì tự đoán, câu hỏi đi ra Excel và quay về, câu trả lời được áp vào spec. Phần yếu nhất là **hai hệ thống test chạy song song không biết nhau** (CL CSV cũ và テスト仕様書 Excel mới), và **skill không có lối vào** cho các việc offshore: không skill nào có mô tả nhắc tới Q&A, Excel hay nhập kết quả, nên agent chỉ tới được các phần này nếu tình cờ đọc `spec-driver`.

Tôi đã sửa 4 nhóm lỗi rõ ràng (mục 5), mỗi nhóm có test. Các thay đổi lớn hơn nằm ở mục 7, chờ chủ quyết.

## 2. Định hướng sản phẩm

### Giải quyết vấn đề của ai, có thật không

| Người | Vấn đề | Bản này giải quyết đến đâu |
|---|---|---|
| BrSE | Giữ 画面設計書 Excel khớp với spec, ảnh khớp số thứ tự, gom câu hỏi cho khách, áp câu trả lời | Tốt. Xuất Excel từ một nguồn, Q&A có vòng khép kín. Đây là phần đáng tiền nhất |
| QA | Viết テスト仕様書, ghi kết quả, biết case nào phải test lại khi spec đổi | Khá. Có file, có nhập ngược. Trước khi sửa, kết quả cũ vẫn được điền sẵn dù spec đã đổi (đã sửa, mục 5) |
| PM | Biết màn nào đang vướng: chờ khách, chưa áp câu trả lời, NG | Khá. Có chip trên danh sách màn, chưa có trang tổng hợp và hạn trả lời |
| Dev / coding agent | Biết điểm nào chưa chốt, NG nào là lỗi code | Có giá trị gián tiếp, đúng như bản tự đánh giá nói |
| Khách | Nhận file đúng định dạng quen thuộc | Có, nhưng template cố định và bảng Q&A ép kèm cột tiếng Việt (đã sửa phần ngôn ngữ) |

### Có rõ ràng, có thực tế không

- **Rõ**: README có mục "For offshore teams" với bảng 3 tài liệu, lệnh tương ứng. Thiết kế ghi lý do đổi hướng bằng số liệu benchmark.
- **Chưa thực tế ở ba điểm**:
  1. Chưa có người dùng thật. Mọi nhận xét "tiết kiệm 2–3 giờ" là ước lượng từ một BrSE giả lập. Bản tự đánh giá có nói rõ điều này.
  2. Template Excel cố định. Trong dự án offshore thật, mỗi khách có template 画面設計書 và テスト仕様書 riêng, và thường bắt dùng template của họ. Không có ánh xạ template thì nhiều team vẫn phải chép tay sang file của khách. Đây là rủi ro lớn nhất cho việc dùng thật, lớn hơn mọi lỗi code.
  3. Mâu thuẫn với người dùng mục tiêu cũ. Memory dự án ghi người dùng chính là "vibe coder tự làm sản phẩm", người dùng công ty là thứ hai. Nhánh này đảo ngược thứ tự đó trong README. Đây là quyết định của chủ, không phải của agent (mục 7, đề xuất 1).

## 3. Điểm mạnh

- **Q&A thiết kế đúng chỗ**: câu hỏi gắn item hoặc màn, đánh số Q-n theo dự án (khoá advisory, không đụng khoá Project), nội dung đa ngôn ngữ, trạng thái open → answered → closed rõ nghĩa. `get_screen_spec` báo câu hỏi mở với dòng "đừng làm như đã chốt", nên agent code không tự quyết hộ khách.
- **Nhập lại Excel chịu được khách sửa file**: tìm cột bằng một hàng khoá ẩn chứ không bằng vị trí hay tên header, nên khách chèn cột, đổi tên cột vẫn nhập được; file không có hàng khoá thì từ chối chứ không đoán. Kết quả test khớp bằng id AC ẩn, nên QA sắp xếp lại dòng vẫn đúng.
- **Không làm hỏng dữ liệu cũ**: 2 migration chỉ thêm bảng và cột. Nhập kết quả test dùng SQL thô để `updatedAt` của AC không đổi. Đây là chi tiết tinh tế: `updatedAt` vừa là khoá chống ghi đè (`expectedUpdatedAt`) vừa là mốc so "spec đổi sau AC".
- **Không lộ thông tin nội bộ cho khách**: Excel đi qua cùng bộ lọc tham chiếu như bản xuất HTML, mã CS-xx không ra file.
- **CLI tách đúng lớp**: server dựng workbook, CLI chỉ lấy và ghi file; base64 không bao giờ nằm trong phần text trả cho model.
- **Test cho mỗi phần mới**: Q&A round trip, nhập kết quả test, workbook, completeness, CLI.

## 4. Điểm yếu

### Sản phẩm và luồng làm việc

1. **Hai hệ thống test song song.** Trên master đã có `qa-checklist` + `qa-run`: CL là file CSV trong repo, kết quả Pass/Fail/Blocked/Retest nằm trong file, script tự đánh dấu Retest khi AC đổi. Nhánh này thêm テスト仕様書 Excel với kết quả OK/NG/保留/対象外 nhập ngược vào Canonspec. Hai bên khác từ vựng kết quả, khác nơi lưu, và skill `qa-checklist` còn ghi "Test results live only in the file, never in Canonspec", sai sau nhánh này. NG từ một lần chạy browser bằng `qa-run` không bao giờ hiện trên danh sách màn hay trong spec agent đọc. (Đã sửa phần mâu thuẫn trong skill; việc gộp hai hệ thống là đề xuất 2.)
2. **Kết quả test cũ bị điền sẵn dù spec đã đổi.** CL CSV có Retest, Excel thì không: lần xuất sau vẫn ghi "OK" cho case mà AC hoặc item đã đổi sau lần test. QA dễ bỏ qua. (Đã sửa.)
3. **File cũ ghi đè kết quả mới.** Hai QA cùng điền, file ngày 25 nhập sau file ngày 27 sẽ thay NG mới bằng OK cũ mà không báo gì. (Đã sửa.)
4. **Câu hỏi đã có câu trả lời nhưng chưa áp vào spec thì agent code không thấy.** `get_screen_spec` chỉ liệt kê câu `open`. Câu `answered` là lúc nguy hiểm nhất: spec vẫn ghi điều cũ trong khi khách đã nói khác. (Đã sửa.)
5. **Đóng câu hỏi không cần ghi chú.** Skill bảo agent ghi "đã sửa gì", nhưng core cho đóng trống. Bảng Q&A sau vài tuần sẽ có nhiều câu "closed" không biết dẫn tới thay đổi nào. (Đã sửa: bắt buộc `resolution`.)
6. **Khách đổi câu trả lời của câu đã đóng thì im lặng.** Nhập lại Excel ghi đè câu trả lời nhưng câu hỏi vẫn closed, nên không ai xem lại spec đã sửa theo câu trả lời cũ. (Đã sửa: quay về answered và báo "reopened".)
7. **Completeness của màn code-first.** Màn không có design được tính 100% mà không cần gắn neo. Hợp lý cho màn làm từ code, nhưng bản xuất HTML cho khách vẫn chỉ lấy item đã gắn neo trên design (`export-inclusion.ts`). Kết quả là màn "100%, đã duyệt" mà file HTML gửi khách trống. Excel thì liệt kê đủ. Cần chủ chọn: bản HTML cũng liệt kê item không neo, hay chỉ còn Excel là tài liệu cho khách.
8. **Chưa có**: hạn trả lời câu hỏi, lịch sử nhiều lần chạy test, liên kết bug tracker, trang tổng hợp dự án cho PM, phân quyền cho QA (nhập kết quả cần quyền editor; QA thường chỉ là reviewer).

### Kiến trúc và chất lượng code

- **Trùng code giữa hai bộ nhập Excel**: `toDate`, `text`, `KEY_SCAN_ROWS`, `MAX_BYTES`, cách dò hàng khoá đều chép lại ở `questions/import-answers.ts` và `ac/import-test-results.ts`. Nên gom thành một module nhỏ (`export/excel/read-keyed-sheet.ts`). Chưa sửa vì không có lỗi hành vi, để tránh thay đổi lan.
- **Ngày tháng trong Excel**: cả hai bộ nhập quy ngày về 12:00 giờ địa phương để tránh lệch ngày. Đúng với ngày QA gõ tay, nhưng một `Date` có giờ do ExcelJS ghi (theo UTC) có thể lệch một ngày ở múi giờ +7. Tôi gặp đúng lỗi này khi viết test. Hiện không đường nào trong sản phẩm ghi `Date` có giờ vào cột ngày, nên chỉ ghi nhận.
- **Server action trả JSON qua chuỗi `message`** (`importQuestionAnswers`), component client tự `JSON.parse`. Chạy được nhưng dễ vỡ; nên trả một kiểu có cấu trúc.
- **`openQuestionLines` trùng vai** với `screenQuestionLines` mới; giữ lại cho tương thích, có thể bỏ sau.
- **Thiếu tool MCP `update_question`** dù core có `updateQuestionCore`: agent không sửa được câu chữ hay thêm bản dịch cho câu hỏi đã tạo.
- **`canonspec excel` mặc định ghi vào thư mục hiện tại** (thường là gốc repo). Skill có dặn hỏi thư mục và đề xuất `.git/info/exclude`, nhưng chạy tay thì tài liệu của khách dễ bị commit nhầm.

### Test

- **Không có test MCP end-to-end** (`tests/mcp/*`, chạy qua HTTP thật) cho 7 tool mới: `list_questions`, `create_questions`, `answer_question`, `set_question_status`, `import_question_answers`, `export_excel`, `import_test_results`. Unit test gọi core trực tiếp, nên phần schema đầu vào/đầu ra, phân quyền và thông báo lỗi của tool chưa được kiểm. Tôi không thêm vì `test:mcp` dùng chung DB `canonspec_test` và cổng 3411 với các worktree khác.
- **Skill chưa qua eval**: thay đổi skill của nhánh gốc chỉ có một lần chạy thử 6 lượt với Sonnet, chưa có so sánh A/B trên opus và haiku như quy ước của dự án.
- **Excel chưa mở bằng Microsoft Excel thật** (bản tự đánh giá có nêu).

## 5. Những gì đã sửa (theo commit)

| Commit | Sửa gì | Vì sao | Test |
|---|---|---|---|
| `06f98698` fix(questions) | (a) Đóng câu hỏi bắt buộc có `resolution` (ghi lúc đóng hoặc còn từ lần đóng trước), ở core nên áp cho cả MCP lẫn web; ô ghi chú trên web thành bắt buộc. (b) `get_screen_spec` có thêm mục "Answered by the client, not yet applied" kèm câu trả lời (`answeredQuestions` trong JSON). (c) `qa-import`: câu đã đóng mà khách đổi câu trả lời thì quay về answered, báo `reopened` trên CLI, MCP và web | Điểm yếu 4, 5, 6. Ý (b) lấy từ lệnh `clarify` của Spec Kit: câu trả lời phải được ghi ngược vào spec, chưa ghi thì coi như spec chưa xong | 3 test unit mới + 1 test CLI |
| `6691f64a` fix(qa) | (a) `test-import` bỏ qua dòng có ngày test sớm hơn kết quả đã lưu, báo `older`. Cùng ngày thì coi là sửa và vẫn ghi. (b) テスト仕様書: case có AC hoặc item đổi từ ngày hôm sau lần test trở đi được đánh dấu 要再テスト, ô kết quả để trống (sheet tổng hợp đếm là chưa chạy), kết quả cũ chuyển vào ghi chú "前回: NG / 2026/11/20 / 山田 / BUG-7" | Điểm yếu 2, 3. Ý (b) lấy từ cơ chế Retest có sẵn của CL CSV. Thay đổi trong chính ngày test không tính, vì ngày test không có giờ và thay đổi đó có thể xảy ra trước lần chạy | 3 test unit mới + cập nhật test CLI |
| `10a9d606` feat(export) | (a) 質問管理表 cho chọn ngôn ngữ cột câu hỏi: `export_excel.languages`, `canonspec excel --lang ja`, `canonspec-sync excel --lang ja`, `?lang=ja` trên web; ngôn ngữ dự án không có thì báo lỗi chứ không lặng lẽ bỏ. (b) `downloadUrl` của `export_excel` luôn là `/en/`; giờ theo ngôn ngữ chính của dự án như các link MCP khác | Bản tự đánh giá nêu "khách thấy thừa cột tiếng Việt" nhưng chưa sửa | 1 test unit + 1 test CLI |
| `541a5b02` fix(kit) | `qa-checklist` bỏ câu sai "never in Canonspec", thêm đoạn "CL hay テスト仕様書" chỉ khi nào dùng cái nào; `qa-run` chuyển file Excel đã điền sang `test-import`; `spec-driver` và `spec-authoring` khớp với code mới (câu đã trả lời, `resolution` bắt buộc, `--lang`, `older`, 要再テスト) | Mục 6 bên dưới | 1 test kit mới: khoá các câu trên và kiểm mọi lệnh, cờ CLI mà skill nhắc tới đều có trong usage của `canonspec` và `canonspec-sync` |

## 6. Đánh giá bộ skill

Kit có 2 plugin: `canonspec` (8 skill: setup, server, spec-driver, spec-authoring, spec-design, spec-adopt, qa-checklist, qa-run) và `canonspec-dev` (spec-grounding, spec-drift-guard, spec-audit). Nhánh này chỉ sửa `spec-driver` và `spec-authoring`.

### Mô tả có đủ để agent tự gọi đúng lúc không

- **Không trigger nhầm ngoài dự án**: mọi skill (trừ setup, server) mở đầu bằng "Only in a repository whose root has a .canonspec.json file", nên agent không lôi Canonspec vào repo khác. Tốt.
- **Bỏ sót các việc offshore** (lỗi lớn nhất của bộ skill): không mô tả nào nhắc tới 質問, Q&A, câu trả lời của khách, Excel, 画面設計書, テスト仕様書 hay nhập kết quả. Các yêu cầu như "khách trả lời Q&A rồi, file đây", "xuất 画面設計書 gửi khách", "QA gửi lại テスト仕様書" không khớp mô tả nào. Phần hướng dẫn nằm trong `spec-driver`, mà mô tả của `spec-driver` là "khi một skill canonspec cần đọc/ghi spec hoặc trước khi gọi tool MCP", tức là skill hỗ trợ, không phải lối vào. Agent vẫn có thể làm đúng nhờ mô tả của tool MCP (viết tốt), nhưng sẽ bỏ qua các bước read-back và áp câu trả lời vào AC.
- **Trigger nhầm giữa hai skill test**: `qa-checklist` bắt "writing, updating or exporting a test checklist (CL) or test cases". Yêu cầu "xuất test case cho team QA" sẽ vào `qa-checklist` và ra CSV, trong khi team offshore cần Excel. Đã thêm đoạn phân luồng trong nội dung skill; chưa sửa mô tả (xem dưới).

### Nội dung: ngắn gọn, đúng luồng, chồng chéo, mâu thuẫn

- **Đúng luồng BrSE**: mục "Questions for the client" của `spec-authoring` ngắn (4 bước), đúng nghề: hỏi thay vì đoán, đọc câu hỏi trước khi viết, áp câu trả lời vào cả item lẫn AC, đóng câu hỏi kèm ghi chú. Bước 4 giữ đúng người dùng solo: không phải việc cho khách thì không ép hỏi.
- **Mâu thuẫn** (đã sửa): `qa-checklist` nói kết quả không bao giờ vào Canonspec; `qa-run` không biết テスト仕様書.
- **Chồng chéo**: `spec-driver` gánh quá nhiều. Nó vừa là bảng tra tên tool (vai gốc), vừa chứa quy trình Excel, sync, snapshot, mở trang web. Mục "Excel deliverables" là một quy trình người dùng gọi trực tiếp, không phải chi tiết tra cứu.
- **Độ dài**: các skill QA cũ dài (qa-run 174 dòng, nhiều chi tiết UI hover/focus), hợp với dev tự test bằng browser hơn là QA offshore làm tay theo Excel. Không sai, nhưng QA offshore sẽ dùng rất ít phần đó.

### Có khớp CLI và MCP thật không

Đã kiểm từng tên: `list_questions`, `create_questions`, `answer_question`, `set_question_status`, `import_question_answers`, `export_excel` (`kind`, `openOnly`, `includeFile`), `import_test_results`, lệnh `canonspec excel|qa-import|test-import`, `canonspec-sync excel|qa-import|test-import`, cờ `--kind --out --open-only --project`. Tất cả khớp. Test kit có sẵn đã kiểm tên tool MCP trong backtick; test mới kiểm thêm lệnh và cờ CLI. Chỗ lệch duy nhất là các hành vi mới tôi thêm, đã cập nhật cùng lúc.

### So với cách OpenSpec và Spec Kit tổ chức skill

| Ý của họ | Canonspec hiện tại | Nên làm |
|---|---|---|
| **Lệnh theo động từ của vòng làm việc**: OpenSpec `explore → propose → apply → archive`; Spec Kit `constitution → specify → clarify → plan → tasks → implement → converge`. Người dùng thấy ngay mình đang ở bước nào | Skill theo vai (driver, authoring, design) và theo công cụ (qa-checklist, qa-run). Vòng offshore (hỏi khách → nhận trả lời → áp vào spec → gửi tài liệu → nhận kết quả QA) không có tên | Một skill lối vào cho vòng tài liệu với khách (đề xuất 3) |
| **Profile mặc định gọn, profile mở rộng**: OpenSpec cài mặc định 2 lệnh, bật thêm bằng `openspec config profile` | Có tách plugin `canonspec` / `canonspec-dev` | Thêm lựa chọn khi setup: "team offshore" cài skill tài liệu khách, ẩn skill dev nếu không cần |
| **`clarify` của Spec Kit**: tối đa 5 câu, mỗi câu có lựa chọn và một **đáp án đề xuất**, quét theo danh mục (phạm vi, dữ liệu, luồng UX, lỗi, phân quyền, thuật ngữ…), ghi từng câu trả lời vào mục "Clarifications" của spec | Có hỏi, nhưng câu hỏi là văn bản tự do, không có đề xuất, không có danh mục quét | Thêm "弊社案" (đề xuất của team) vào câu hỏi; danh mục quét điểm mở cho màn hình (giới hạn, thông báo lỗi, phân quyền, trạng thái rỗng/lỗi, thông báo mail, định dạng ngày/tiền) (đề xuất 4) |
| **`analyze` của Spec Kit**: báo cáo chỉ đọc, phân mức CRITICAL/HIGH, kiểm trùng, mơ hồ, thiếu phủ, mâu thuẫn trước khi làm tiếp | Có các tín hiệu rời: câu hỏi mở, câu chưa áp, AC cần xem lại, rule chưa có AC, NG | Gom thành một bước "kiểm trước khi gửi khách" chỉ đọc (đề xuất 5) |
| **`checklist` = "unit test cho câu chữ yêu cầu"** | Completeness đo item đã viết, đã neo; không đo chất lượng câu chữ | Đưa vào cùng bước kiểm ở đề xuất 5 |
| **Delta của OpenSpec**: thay đổi ghi dưới dạng ADDED / MODIFIED / REMOVED, đọc là biết khác gì | Có Change Request và phiên bản màn; sheet lịch sử Excel chỉ có ngày, phiên bản, lý do | Sheet 変更差分 cho khách: item nào thêm, sửa (cũ → mới), xoá theo từng CR (đề xuất 6) |
| **Hook trước/sau lệnh** (Spec Kit extensions) | Có Stop hook kiểm spec | Đủ, không cần thêm |

**Không hợp với hướng offshore**:
- Chuỗi `plan → tasks → implement → converge` của Spec Kit: biến spec thành việc code. Benchmark của chính dự án cho thấy spec không làm agent code tốt hơn; giá trị offshore nằm ở tài liệu, không ở sinh code.
- Constitution kiểu "nguyên tắc chất lượng code": phần tương đương có ích cho offshore là quy ước tài liệu và **bảng thuật ngữ ja ↔ vi** (Spec Kit có mục "Terminology" trong danh mục clarify), không phải nguyên tắc code.
- Spec là Markdown trong git làm nguồn chính (OpenSpec): BrSE và khách không làm việc trên git. Canonspec giữ web + Excel làm nguồn, chỉ chép ra repo bằng `canonspec sync`, đúng hơn cho nhóm này.
- Từ khoá SHALL/MUST bắt buộc tiếng Anh (OpenSpec dùng để kiểm cấu trúc): tài liệu cho khách Nhật có quy ước câu riêng; Canonspec đã có đa ngôn ngữ theo từng trường, tốt hơn cách "một dòng cấu hình ngôn ngữ" của OpenSpec.
- Bước archive (gộp delta vào spec chính): Canonspec ghi thẳng vào spec và giữ phiên bản, không cần nghi thức này.

## 7. Đề xuất cần chủ quyết

1. **Người dùng chính.** Nhánh đưa team offshore lên trước vibe coder trong README. Memory dự án ghi ngược lại. Chọn một, hoặc giữ cả hai nhưng tách hai trang hướng dẫn.
2. **Gộp hai hệ thống test.** Chọn một nguồn kết quả. Gợi ý: kết quả luôn lưu trong Canonspec (giống `test-import`), CL CSV và テスト仕様書 chỉ là hai cách xuất; `qa-run` ghi kết quả qua MCP thay vì vào CSV; thống nhất từ vựng kết quả (OK/NG/保留/対象外 ↔ Pass/Fail/Blocked/Not run). Thay đổi lớn, đụng hai skill đã qua eval 30/30.
3. **Skill lối vào cho vòng tài liệu với khách** (ví dụ `client-docs`): mô tả bắt các yêu cầu "khách trả lời", "xuất 画面設計書/テスト仕様書/質問管理表", "QA gửi kết quả"; chuyển mục "Excel deliverables" ra khỏi `spec-driver`; sửa mô tả `qa-checklist` để không bắt yêu cầu Excel. Theo quy ước của dự án, đổi mô tả là đổi hành vi gọi skill nên cần chạy eval trước (hỏi chủ trước khi chạy vì tốn quota).
4. **Câu hỏi có đề xuất của team (弊社案) và danh mục quét điểm mở**: thêm trường `proposal` cho Question (migration, MCP, cột Excel), skill quét theo danh mục. Khách Nhật trả lời nhanh hơn nhiều khi chỉ cần chọn "弊社案で OK".
5. **Bước kiểm trước khi gửi khách** (học `analyze` của Spec Kit): một tool MCP chỉ đọc trả về theo màn: câu hỏi mở, câu đã trả lời chưa áp, AC cần xem lại, rule chưa có AC, item thiếu thông báo lỗi hoặc giới hạn, màn còn draft. Skill gọi nó trước mỗi lần xuất Excel cho khách.
6. **Sheet 変更差分** cho khách theo từng Change Request (học delta của OpenSpec).
7. **Template Excel theo khách**: ánh xạ cột sang template của khách. Rủi ro lớn nhất cho việc dùng thật.
8. **Completeness màn code-first ↔ bản xuất HTML** (điểm yếu 7): cho HTML liệt kê item không neo, hoặc tuyên bố Excel là tài liệu duy nhất cho khách.
9. **Hạn trả lời câu hỏi, lịch sử nhiều lần chạy test, liên kết bug tracker, quyền nhập kết quả cho vai reviewer/QA, trang tổng hợp cho PM**: theo phản hồi từ người dùng thật.
10. **Kiểm chứng thật trước khi đầu tư thêm**: 1 BrSE + 1 QA dùng 2 tuần trên một dự án thật; mở file bằng Microsoft Excel; chạy eval skill (một kịch bản) cho các thay đổi skill ở commit `541a5b02`.

## 8. Kết quả test (chạy trên nhánh `phucrr/review-offshore-pivot`)

| Bộ test | Kết quả |
|---|---|
| Web unit (`apps/web`, vitest) | 2050 pass / 15 skip / 0 fail (179 file). Nhánh gốc báo 2043 pass; 7 test mới là của các bản sửa |
| Shared (`packages/shared`) | 863 pass / 0 fail |
| CLI (`apps/cli`) | 487 pass / 19 skip / 0 fail (506 test) |
| Kit (`apps/canonspec-kit`) | 887 pass / 2 fail khi chạy song song; 2 test đó (`CLI --dry-run prints one block per detected harness`, `spawnClaudeProcess ends on exit…`) là test chập chờn đã biết, chạy riêng từng file thì pass hết (53/53 và 23/23) |
| Typecheck (web, shared, viewer, figma-plugin) | Sạch |
| ESLint các file đã sửa | Sạch |
| Test MCP end-to-end (`test:mcp`) | Không chạy: dùng chung DB và cổng với worktree khác |
