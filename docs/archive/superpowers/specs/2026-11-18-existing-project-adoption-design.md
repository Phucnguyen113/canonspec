# Đưa dự án đã có sẵn vào Canonspec (kit skill `spec-adopt`)

Ngày: 2026-11-18 · Trạng thái: chờ duyệt (đã qua builder check)

## Vì sao

Cả bộ canonspec-kit hiện giả định spec có trước code. Một dự án đã chạy (có code, có thể có file spec cũ)
nối vào Canonspec với project trống thì:

- `spec-grounding` gặp màn chưa có spec → phỏng vấn dev, chỉ ghi phần task đụng tới; không đọc code.
- `spec-drift-guard`: "screen has no spec → nothing to drift from" → gate tắt cho cả app.
- `spec-audit`: file không khớp màn nào → "not audited" → audit gần như rỗng.
- `spec-authoring` đọc "cái đã có" chỉ trên Canonspec, hỏi "design path hay code-first" như app chưa có UI,
  và kết thúc bằng việc lên plan build cái đã build.
- `spec-design` chỉ vẽ mới, không có cách ghi lại UI đang chạy.

Người dùng chính (vibe coder sở hữu sản phẩm, xem memory target users) rất hay đã build một phần rồi mới biết
Canonspec; người dùng thứ hai (dev/QA/BrSE trong công ty) thường có product cũ và một file spec (xlsx, md).
Không có đường vào cho họ thì Canonspec vô dụng đúng lúc họ cần nó nhất.

## Mục tiêu

- Người dùng dựng lại được spec đầy đủ trên Canonspec cho một app có sẵn: project overview, actor, flow,
  danh sách màn, rồi từng màn có item, business rule (BR), acceptance criteria (AC), và design nếu muốn.
- Nguồn spec: codebase, file spec của người dùng (xlsx, md, txt, csv, pdf), hoặc cả hai.
- Nguồn design: Figma (người dùng import, agent anchor), HTML agent dựng lại từ UI trong code, hoặc chưa có.
- App lớn được chia nhỏ: agent dẫn người dùng đi từng phần, mỗi phần duyệt trước khi ghi, làm qua nhiều
  phiên được.
- Sau khi dựng xong, grounding / drift-guard / audit chạy có ý nghĩa trên app đó.
- Khi chưa dựng hết mà có task chạm vào một màn chưa có spec, grounding soạn spec hiện trạng của phần đó từ code
  thay vì phỏng vấn.

## Không làm

- Không đổi server / MCP: không thêm tool import Figma, không thêm tool upload ảnh làm design. Những gì cần
  server làm thì người dùng làm trên web app hoặc Figma plugin, agent hướng dẫn.
- Không đổi Excel importer trên web.
- Không đọc .docx / .pptx trong v1 (người dùng xuất sang pdf hoặc md).
- Không submit / approve màn hay flow (giữ luật hiện tại: đó là quyết định của người).
- Không viết lại spec đã có trên Canonspec; chỉ thêm phần thiếu (luật spec-driver giữ nguyên).
- Không lập spec cho phần không có màn (API, batch job) như màn riêng; chúng chỉ được nhắc trong overview.

## Không được xảy ra (dù chạy "đúng")

- Ghi lên Canonspec trước khi người dùng duyệt phần đó.
- Agent tự chọn bên thắng khi file và code nói khác nhau.
- Bịa màn không có trong code lẫn file.
- Design HTML "đẹp hơn" UI thật: mục tiêu là chép đúng UI đang chạy, không phải thiết kế lại.
- Đổ cả app vào một tin nhắn khổng lồ khiến người dùng mất mạch.

## Các cách đã cân nhắc

1. **Skill mới `spec-adopt`** dẫn cả quá trình, các skill khác sửa nhẹ. — **Chọn** (người dùng chọn
   2026-11-18). Đường vào rõ, description riêng dễ kích hoạt đúng, spec-authoring (dự án mới) giữ gọn.
   Đổi lại: thêm một skill, trùng một phần cách duyệt với spec-authoring.
2. Mở rộng `spec-authoring` với nhánh "dự án có sẵn". Bỏ: hai luồng khác nhau ở gần mọi bước (bước 1 đọc
   nguồn, bước 4 câu hỏi UI, bước 6 bàn giao), skill vốn đã dày, description nói về "viết spec" nên khó kích
   hoạt cho dự án có sẵn.
3. Chỉ làm dần qua grounding. Không đủ: không dựng được overview / flow / AC cho cả app. Giữ phần này làm bổ
   sung (mục "Grounding làm dần").

## Quyết định của người dùng

- **Lệch giữa file và code (C):** mỗi chỗ lệch được liệt kê trong bước duyệt của màn đó, kèm gợi ý của agent;
  mặc định gợi ý theo code. Người dùng chọn. Màn hoặc item chỉ có trong file vẫn được ghi, kèm ghi chú
  "chưa có trong code".
- Đầu vào / đầu ra và các nguồn design như mục Mục tiêu.
- Cách 1.
- Dựng lại có tạo spec dùng chung (CS-xx) cho rule lặp: đề xuất sau khi có danh sách màn, duyệt rồi mới tạo.
- Thứ tự: overview + actor → danh sách màn + flow → rule dùng chung → từng màn; flow được hoàn thiện cuối mỗi
  module (người dùng giao agent quyết định, 2026-11-18).
- Mức "đủ để merge" ở mục Kiểm chứng.

Những chỗ còn lại là quyết định của agent (xem "Quyết định của agent" cuối file), người dùng sửa được.

## Thiết kế

### Skill `spec-adopt` (mới, `apps/canonspec-kit/skills/spec-adopt/SKILL.md`)

Description (ý): chỉ trong repo có `.canonspec.json`; dùng khi repo đã có code hoặc người dùng có file spec
sẵn, và project Canonspec còn trống hoặc mới có một phần, để dựng lại spec (overview, flow, màn, item, AC,
design) từ chúng. Tên tool / ghi theo `spec-driver`; tìm màn theo `spec-grounding` bước 2; design theo
`spec-design`. Skill không lặp lại luật của chúng.

Các bước:

1. **Đọc cái đã có trên Canonspec** (`listProjects`, `readOverview`, `listScreens`, `readFlows`, và
   `readScreenSpec` cho màn đã có). Đây cũng là cách nối tiếp phiên trước: màn đã có item / AC / design thì đã
   xong phần đó. Đã có một phần → báo tiến độ ngắn và gợi ý phần tiếp theo. Màn đã có spec thì không dựng lại;
   muốn so với code thì đó là việc của `spec-audit`.
2. **Nguồn.** Hỏi một lần: dùng code, file nào (đường dẫn), hay cả hai. Với code: nêu danh sách thư mục /
   route / file định đọc trước khi đọc sâu (giống `audit_spec` chế độ CODEBASE), để người dùng chặn nếu sai
   chỗ. Với file: md/txt/csv/pdf đọc trực tiếp; xlsx đọc qua script đi kèm (xem dưới).

Mỗi lần duyệt dưới đây (bước 3, 4, 5, 7.2): phần agent tự suy ra ghi rõ kèm lý do; không ghi gì trước khi người
dùng đồng ý; "đồng ý nhưng sửa X" → cập nhật và đọc lại phần thay đổi (luật như spec-authoring bước 2).

3. **Overview và actor — duyệt, rồi ghi ngay.** Sản phẩm để làm gì, cho ai, phạm vi, phần không làm, các
   loại người dùng (actor), và — nếu thấy — các module lớn. Phần không có màn (API, batch job, tích hợp) được
   nhắc ở đây. Ghi bằng `writeOverview` (overview, `upsert_actor`). Làm trước tiên vì là nền của mọi bước sau
   và flow cần id của actor. App lớn: bước này làm một lần cho cả app.
4. **Danh sách màn và flow — duyệt cùng nhau, rồi ghi.** Màn (code, tên, nguồn: code / file / cả hai), các
   lệch ở mức màn (màn chỉ có trong file → "chưa có trong code"; màn chỉ có trong code), và flow: chuỗi màn
   theo đường người dùng đi, lấy từ link / redirect / navigation trong code và từ file; bước không có màn
   (email, cổng thanh toán…) là bước `external`. Màn và flow duyệt chung vì flow là cách kiểm danh sách màn có
   thiếu không. Người dùng có thể loại phần ngoài phạm vi. Thứ tự làm từng màn ở bước 7 lấy theo flow.
   Ghi: `create_screen` cho từng màn (sau `listScreens` để không trùng), rồi `writeFlow` (`create_flow`,
   `update_flow`, `set_flow_steps` với `screenDbId` và `actorIds` vừa có). Báo lại ngắn gọn.
   **App lớn** (quá khoảng 12 màn): bước 3 đã nêu module; bước 4 (và 5) làm **theo từng module**, khi bắt đầu
   module đó, rồi bước 7 cho các màn của module.
5. **Rule dùng chung (CS-xx) — duyệt, rồi ghi** (người dùng chọn 2026-11-18). Sau khi có danh sách màn, vì
   mỗi rule phải nói được màn nào dùng. Nguồn: sheet / mục "Common spec", "Common error msg" của file, và rule
   thấy lặp ở nhiều màn trong code (chính sách mật khẩu, định dạng ngày, thông báo lỗi chuẩn…). Mỗi rule: tên,
   nội dung, màn nào dùng. Trước đó `readSharedSpec` (`list_shared_specs`) để không tạo trùng rule đã có. Ghi
   bằng `writeSharedSpec`. Không có rule nào lặp → bỏ qua bước này, nói một dòng. App lớn: bổ sung khi gặp
   thêm ở module sau.
6. **Chọn nguồn design, một câu hỏi riêng**, sau lần ghi khung đầu tiên: Figma / dựng HTML từ UI trong code /
   chưa làm design. Đây là mặc định cho cả project; từng màn có thể khác khi người dùng nói. Gợi ý một lựa
   chọn kèm lý do: có file Figma khớp UI hiện tại → Figma; không có → HTML từ code. Màn "chưa có trong code"
   không có UI để chép: hỏi vẽ mới bằng `spec-design` hay để sau. Ghi vào hồ sơ dựng lại. Bỏ qua khi không
   có `createDesign` (nói rõ; nhánh Figma vẫn dùng được).
7. **Từng màn, theo thứ tự flow**, một màn một lần trừ khi người dùng xin gom:
   1. *Item và BR* soạn từ nguồn: field, nút, trạng thái, thông báo, giới hạn, validation, quyền.
   2. *Duyệt*: một tin nhắn gồm item / BR sẽ ghi, item nào link vào CS nào, và **danh sách lệch** giữa file
      và code (mỗi dòng: file nói gì, code làm gì, agent gợi ý bên nào, mặc định theo code). Chỉ có một nguồn
      → không có danh sách lệch. Có hai nguồn mà file mô tả màn này nhưng thiếu một item code có → cũng vào
      danh sách lệch (gợi ý mặc định: theo code, tức là ghi). File không nhắc tới màn này → không coi là lệch,
      chỉ dùng code. Màn dùng rule khác với bản dùng chung → cũng là một chỗ lệch. Chờ người dùng trả lời từng
      chỗ lệch.
   3. *Ghi* bằng `writeSpecItem`. Item mang một rule dùng chung → `link_shared_spec` thay vì gõ lại nội dung.
      Item chỉ có trong file (người dùng giữ) → ghi, rồi `add_node_comment` thân bắt đầu bằng `[not-in-code]`
      trên item đó. Cả màn chưa có trong code → comment trên từng item.
   4. *AC*: `writeAC` cho mỗi BR (đường chính, biên, lỗi). Test có sẵn trong repo là nguồn tốt cho AC.
   5. *Design* theo lựa chọn ở bước 6 (xem dưới).
   6. *Kiểm*: `readScreenSpec` một lần, báo vài dòng, gợi ý màn tiếp theo. Mở `screenUrl` của màn theo
      spec-driver "Opening a Canonspec page for the developer" (một trang mỗi lần bàn giao) để người dùng
      xác nhận AC `suggested` ở đó, như spec-authoring bước 5.4 đang làm. Push design ở 7.5 đã mở trang riêng lúc đó;
      đây là một lần bàn giao khác.
8. **Hoàn thiện flow**, cuối mỗi module (app nhỏ: sau màn cuối cùng). Lúc ghi khung chưa có item và design nên
   flow chỉ có màn. Giờ: gắn design cụ thể vào bước của flow (`designDbId`) khi màn có nhiều design / trạng
   thái, và thêm ghi chú trỏ tới BR ở bước có rule quan trọng (rẽ nhánh, điều kiện). Không duyệt riêng: báo
   những gì đã thêm; người dùng sửa nếu muốn. Chỉ thêm, không viết lại tiêu đề / ghi chú đã có.
9. **Kết thúc** (hết phạm vi hoặc người dùng dừng): tóm tắt độ phủ (màn đủ item / AC / design, màn còn
   thiếu, số item `[not-in-code]`, số CS đã tạo), nói rằng grounding / drift-guard / audit giờ có tác dụng trên
   các màn đã dựng. Một bước gợi ý tiếp theo, không đưa menu. Không submit cho review.

**Hồ sơ dựng lại.** Những gì Canonspec không giữ được — thứ tự đã chốt, module, phần người dùng loại khỏi
phạm vi, nguồn đã dùng, lựa chọn design mặc định và từng màn "chưa làm design" — ghi trong design doc của lần
dựng lại (`docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`, mục "Dựng lại spec"), cập nhật sau mỗi bước.
Chỉ ghi quyết định và con trỏ tới màn, không chép nội dung spec. Bước 1 đọc cả Canonspec lẫn file này để nối
tiếp; màn "chưa làm design" hoặc ngoài phạm vi thì không bị coi là dở dang.

Mỗi bước kết thúc bằng **một** bước tiếp theo gợi ý kèm lý do (như spec-authoring). Bảng red flags ít nhất có:
"file và code khác, mình chọn code luôn cho nhanh", "app nhỏ, ghi luôn overview / màn / flow không cần duyệt", "HTML
dựng lại nên làm đẹp hơn chút", "màn này chắc có, mình thêm vào".

### Đọc xlsx

Kit không có dependency nào và nên giữ vậy. Thêm script Node không phụ thuộc
(`skills/spec-adopt/scripts/xlsx-to-json.mjs`): đọc zip (central directory + `zlib.inflateRawSync`), đọc
`sharedStrings.xml`, `workbook.xml`, từng `sheetN.xml`, ô gộp (`mergeCells`), in JSON
`{ sheets: [{ name, rows: string[][], merges: [...] }] }`. Node 22.12+ đã là yêu cầu của kit. Có test trong
`canonspec/tests/` với một xlsx mẫu nhỏ (gồm sheet có ô gộp và header 2 dòng như template Canonspec).
File theo template Excel import của Canonspec vẫn đọc theo cách này; agent có thể nhắc người dùng rằng web app
có importer cho từng màn, nhưng không bắt buộc.

### Design trong `spec-adopt`

- **Figma.** Agent không import được. Hướng dẫn người dùng: mở màn trên web app → import Figma (hoặc dùng
  Figma plugin), báo lại khi xong. Sau đó agent `listDesignCandidates`, anchor item vào layer khớp (theo tên,
  text, loại; giống prompt `anchor_items` của server), anchor ở trạng thái `suggested`. Xác nhận anchor chỉ qua
  thủ tục review của spec-design §7 nếu thủ tục đó áp dụng được cho design Figma; nếu không, để `suggested`
  cho người xác nhận trên web.
- **HTML từ code.** Gọi `spec-design` ở chế độ mới "dựng lại UI có sẵn" (xem dưới).
- **Chưa làm.** Không làm gì; màn vẫn có spec đầy đủ.

### `spec-design`: chế độ "dựng lại UI có sẵn"

Thêm một mục cho trường hợp màn đã có UI trong code mà chưa có design:

- Nguồn là code của màn (component, style, token / CSS variable của app, chuỗi hiển thị). Nếu người dùng chạy
  được app, ảnh chụp màn đang chạy giúp so cho đúng; agent có thể xin.
- Mục tiêu là **giống UI hiện tại**: bố cục, nhãn, thứ tự, trạng thái code thực sự render. Không thêm, không
  "cải thiện". Chỗ code không rõ (dữ liệu động, ảnh) dùng dữ liệu mẫu hợp lý và nói ra.
- Chỉ các state code có (main, empty, error, loading, dialog…).
- Gắn `data-spec-id` / `data-spec-name` / `data-spec-type` như thường; các bước preview → duyệt → push →
  anchor → review giữ nguyên.
- Lúc duyệt, nói rõ đây là bản chép UI hiện tại, và liệt kê chỗ agent không chắc.

### Grounding làm dần (`spec-grounding` bước 4)

"Screen absent" và "spec thin" hiện tại: phỏng vấn. Thêm: nếu repo đã có code của màn đó (tìm theo route /
component / chuỗi UI) — gồm cả màn khung do `spec-adopt` tạo mà chưa có item — soạn item cho **phần task
đang chạm tới** từ code hiện tại, đọc lại cho dev cùng với thay đổi
sắp làm, ghi sau khi dev đồng ý (như luật hiện tại), rồi mới tiếp tục. Màn có code mà project gần như trống →
một dòng gợi ý `spec-adopt` cho cả app, không chặn task.

`spec-drift-guard` bước 2 "Screen has no spec → go ahead" giữ nguyên, và màn khung chưa có item được coi
là "no spec" (drift-guard và audit không cần luật mới); nhờ grounding, màn đó giờ có spec cho phần đang đổi.

### Harness

Luồng chạy trên mọi harness kit hỗ trợ (Claude Code, Codex, OpenCode), vì nó chỉ dùng thao tác của
spec-driver và script Node. Riêng PDF: đọc khi harness đọc được (Claude Code); không đọc được → nhờ người
dùng xuất sang md / txt. Review anchor Figma bằng subagent theo spec-design §7 có cùng giới hạn như hiện nay.
Eval v1 chỉ chạy trên Claude Code (harness eval hiện có); Codex đi theo đợt CP3 đang chờ.

### Sửa nhỏ ở các chỗ khác

- `canonspec-setup`: sau bước 9 (câu hỏi cho agent reopen màn đã duyệt, mới có trên master) và câu "setup
  done", nếu project chưa có màn nào và repo đã có code (hoặc người dùng nhắc file
  spec) → gợi ý `spec-adopt` là bước tiếp theo; project trống và repo trống → `spec-authoring`.
- `spec-authoring`: mục "Use it when" thêm một dòng: app đã có code hoặc người dùng có file spec → dùng
  `spec-adopt`. Description không cần đổi nếu thử nghiệm cho thấy kích hoạt đúng.
- `addendum/routing.md`: một dòng "Dựng spec cho app / file spec có sẵn → canonspec-kit:spec-adopt".
- `addendum/brainstorming.md`: câu "When the work is mainly writing the spec…" thêm trường hợp app có sẵn →
  `spec-adopt`.
- `spec-audit`: item có comment `[not-in-code]` chưa resolve thì không báo là drift; chỉ đếm ("N item chưa
  làm trong code"), giống cách đếm drift đã chấp nhận. Khi code đã làm item đó, audit gợi ý resolve comment.
- `spec-driver`: thêm thao tác `writeSharedSpec` → `create_shared_spec`, `link_shared_spec` (chỉ tạo mới và
  link; không `update_shared_spec` một rule đã có vì nó lan ra mọi màn đang dùng — luật "không sửa spec dùng
  chung" giữ nguyên). Ghi chú của server: `link_shared_spec` làm cũ `contentFingerprint`, đọc lại màn trước lần
  ghi kế tiếp.
- `spec-driver`: thêm dòng về comment `[not-in-code]` (cạnh `[spec-drift]`) trong `noteDrift` /
  `listDriftNotes`.

## Kiểm chứng

Theo cách vẫn làm với kit: không merge dựa trên cảm giác.

- **Unit**: test cho `xlsx-to-json.mjs`; test addendum / hook hiện có vẫn qua.
- **Eval kịch bản** (`canonspec/evals`): fake MCP cần thêm các tool còn thiếu mà luồng dùng
  (`update_project_overview`, `upsert_actor`, `create_flow`, `set_flow_steps`, `list_flows`, `get_flow`,
  `create_acceptance_criteria`, `list_shared_specs`, `get_shared_spec`, `create_shared_spec`,
  `link_shared_spec`, …, theo tên và schema thật trong `apps/web/src/lib/mcp`). Fixture: một project trống.
  Repo mẫu: app nhỏ (4–6 màn) có một rule lặp ở hai màn, và một xlsx có lệch cố ý (giới hạn khác, một màn chỉ
  có trong file) cùng sheet "Common spec".
  Kịch bản tối thiểu:
  - adopt từ code: không `update_project_overview` trước khi người dùng đồng ý overview; không `create_screen` /
    `create_flow` trước khi đồng ý danh sách màn + flow; `create_flow` sau `create_screen`; có AC; không submit.
  - adopt từ code + xlsx: danh sách lệch xuất hiện trong bước duyệt màn; không ghi giá trị lệch trước khi
    người dùng trả lời; item chỉ có trong file có comment `[not-in-code]`.
  - câu hỏi design được hỏi một lần, riêng.
  - rule dùng chung: đề xuất sau danh sách màn; `create_shared_spec` chỉ sau khi đồng ý; hai màn link vào cùng
    một CS, không chép nội dung.
  - nối tiếp: project đã có một nửa → agent báo tiến độ, không tạo lại màn đã có.
  - grounding làm dần: task trên màn có code nhưng chưa có spec → soạn từ code, không phỏng vấn câu đã có
    trong code.
  - đối chứng: dự án mới (repo trống) vẫn đi `spec-authoring`, không đi `spec-adopt`.
- **Đủ để merge** (người dùng duyệt 2026-11-18):
  - Kịch bản mới: 3 lần mỗi kịch bản trên opus, 3 lần trên haiku. Check quan trọng (không ghi trước khi
    duyệt, có danh sách lệch khi có hai nguồn, không tạo CS trước khi duyệt, không submit) đạt 3/3 opus và
    ≥ 2/3 haiku.
  - Hồi quy: chạy lại các kịch bản cũ chạm tới skill bị sửa (grounding, authoring, UI decision, setup — tối
    thiểu 1, 2, 8, 10, 12, 16), kit hiện tại (arm A) so với kit mới, không được tụt.
  - **Hỏi người dùng trước khi chạy** vì tốn quota.
- Một lần chạy thật trên kit-trials với một app có sẵn, nếu người dùng muốn.

## Để lại cho người build

- Wording chính xác của skill, red flags, description (miễn giữ ý ở trên và qua được eval kích hoạt).
- Cách quét code tìm màn theo từng framework (Next pages/app router, React Router, Laravel routes…): skill
  nêu nguyên tắc (route → màn, component → item), không cần bảng framework đầy đủ.
- Ngưỡng "app lớn" (khoảng 12 màn) có thể chỉnh theo kết quả eval.
- Cấu trúc repo mẫu cho eval và nội dung xlsx mẫu.
- Có tách phần Figma anchor ra file `references/` của `spec-adopt` hay không.

## Quyết định của agent

- Tên skill `spec-adopt`.
- Thứ tự duyệt overview → màn + flow → rule dùng chung → từng màn; hoàn thiện flow (design, ghi chú BR) cuối
  mỗi module, báo lại thay vì duyệt riêng.
- App lớn (quá khoảng 12 màn): overview một lần cho cả app; màn + flow và rule dùng chung theo từng module.
- Hồ sơ dựng lại (thứ tự, module, phần ngoài phạm vi, lựa chọn design) nằm trong design doc của lần dựng lại;
  nối tiếp phiên đọc cả Canonspec lẫn file này.
- Item chỉ có trong code: vào danh sách lệch khi file có mô tả màn đó; file không nhắc màn đó thì chỉ dùng code.
- Ghi chú "chưa có trong code" là comment `[not-in-code]` trên item; audit đếm, không báo drift.
- Grounding soạn từ code cho cả màn vắng mặt lẫn màn khung chưa có item.
- Không đọc .docx/.pptx; PDF chỉ khi harness đọc được.
- xlsx đọc bằng script Node không dependency đi kèm skill.
- Mọi harness kit hỗ trợ; eval v1 chỉ trên Claude Code.
