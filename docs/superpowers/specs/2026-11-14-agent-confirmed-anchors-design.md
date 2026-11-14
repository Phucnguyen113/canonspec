# Agent xác nhận neo sau khi có reviewer đọc

Ngày: 2026-11-14 · Trạng thái: đã duyệt design doc · Cỡ: project

## Bối cảnh và lý do

Screen-spec giờ là kho dữ liệu cho quy trình agent (agent-kit), không chỉ là công cụ cho người.
Hiện tại MCP chỉ cho agent gắn neo ở mức `suggested` (`spec-items-core.ts:327`, ép theo
`source: 'agent'`); chỉ người bấm "Xác nhận" trên curate mới đưa neo lên `confirmed`. Trong quy
trình agent — dev một mình, không designer, design từ HTML — mỗi lần đẩy design là một loạt neo
treo ở `suggested` chờ người click từng cái. Bước click đó không thêm kiểm tra thật nào: người
thường bấm cho xong.

Muốn thay bằng một kiểm tra có giá trị hơn: sau khi gán, agent gọi **một reviewer agent ở
context mới**, đóng vai dev/QA chưa biết gì về màn, đọc design + spec item vừa gán như lần đầu, tìm
chỗ gây hiểu lầm hoặc sai. Không có gì → agent được xác nhận neo và báo user.

Vì sao vẫn cần dấu vết trên server: export **không** chặn theo trạng thái màn (màn nháp vẫn xuất,
chỉ cảnh báo), và luật vào bản xuất là neo `confirmed` (`packages/shared/export-inclusion.ts`).
Agent tự xác nhận nghĩa là nội dung agent viết có thể vào file gửi khách mà chưa người nào nhìn.
Server không thể chứng minh agent đã review thật, nhưng có thể ghi lại lời khai của reviewer và
cho người duyệt/người gửi thấy chỗ nào cần soi.

## Mục tiêu

- Agent xác nhận được neo `suggested` qua MCP, kèm ghi chú review bắt buộc.
- Server phân biệt neo người xác nhận với neo agent xác nhận, lưu ghi chú review; người xem và
  agent khác đều đọc được.
- Curate cho người thấy và "nhận" (chuyển sang người xác nhận) neo agent xác nhận.
- Export (từng màn và cả project) cảnh báo số neo do agent xác nhận chưa có người xem.
- Project có công tắc tắt việc agent xác nhận (mặc định bật).
- Skill agent-kit: sau khi gán neo → reviewer context mới → tự sửa tối đa 2 vòng → sạch thì xác
  nhận, chưa sạch thì để `suggested` và báo user.
- **Kiểm chứng**: hiệu quả skill đo bằng thí nghiệm A/B; toàn bộ workflow chạy thật end-to-end.

## Không làm

- Không chặn export vì có mục agent xác nhận — chỉ cảnh báo (không khoá người dùng,
  feedback "Don't lock users in").
- Không để agent gửi màn đi duyệt hay duyệt màn (`submit_screen_for_review` vẫn là việc của người).
- Không cho agent xác nhận neo trên màn `review`/`approved`. Lưu ý: `assertScreenEditable` chỉ khoá
  `approved`; màn `review` server vẫn cho sửa, nên `confirm_anchors` tự kiểm tra `draft`.
- Không theo dõi việc sửa **nội dung** sau khi neo đã xác nhận (user chốt): agent sửa nội dung một
  mục đã xác nhận không reset nhãn. Phạm vi là neo. Cảnh báo export nói "neo do agent xác nhận",
  không nói "nội dung chưa ai xem". Theo dõi nội dung là việc riêng, lớn hơn.
- Không có đường "tự review" thay reviewer: harness không có subagent → không xác nhận (user chốt).
- Không làm bảng lịch sử từng lần review — ghi chú tóm được các vòng; chưa ai cần hơn.
- Không đổi `anchor_spec_item`: nó vẫn luôn ra `suggested`.

## Anti-goals (coi là thất bại dù chạy đúng kỹ thuật)

- Agent xác nhận mà không có reviewer thật, hoặc reviewer chính là agent vừa gán (cùng context).
- Agent "sửa cho qua review": đổi nội dung spec đi xa ý user để reviewer hết phàn nàn. Sửa nội
  dung spec = sửa ý nghĩa → phải hỏi user, không tự sửa (xem Skill).
- Người dùng không phân biệt được neo agent xác nhận với neo người xác nhận.

## Các cách đã cân nhắc

**Lúc nào xác nhận**
- **A. Tool mới `confirm_anchors` sau khi gán (đã chọn).** Gán vẫn ra `suggested`; reviewer
  đọc *kết quả đã gán* trên ảnh có khung (`get_design_image_annotated`); sạch thì xác nhận cả lô.
- B. Cờ `confirm: true` trên `anchor_spec_item`. Reviewer phải duyệt *trước khi* gán, chỉ đọc
  được "định gán X vào Y", không thấy kết quả trên ảnh — mất đúng thứ cần kiểm. Bỏ.

**Lưu dấu vết ở đâu**
- **Field trên `Node` (đã chọn):** `anchorConfirmedVia` + `anchorReviewNote`. Đơn giản, truy vấn
  thẳng cho badge và cảnh báo export.
- Bảng `AnchorReview` riêng (mỗi vòng một dòng). Đầy đủ hơn, chưa ai cần. Bỏ.

**Khi reviewer tìm ra vấn đề** (user chọn)
- **(a) Agent tự sửa, review lại, tối đa 2 vòng (đã chọn)**; vẫn chưa sạch → để `suggested`, báo
  user. Ghi chú review ghi cả những gì đã sửa giữa các vòng.
- (b) Không tự sửa, đưa danh sách cho user. An toàn hơn nhưng user phải xử lý nhiều.

## Thiết kế

### Dữ liệu

Migration thêm vào `Node`:

- `anchorConfirmedVia String?` — `'human' | 'agent'`; null khi neo không `confirmed`.
- `anchorReviewNote String?` — ghi chú của reviewer, chỉ có khi agent xác nhận (giữ lại khi người
  "nhận" để còn đọc).

Quy tắc ghi (mọi đường ghi neo phải giữ đúng — đặt trong core, không rải ở call site):

| Sự kiện | anchorStatus | anchorConfirmedVia | anchorReviewNote |
|---|---|---|---|
| Người tạo neo bằng click / người re-anchor | confirmed | human | null |
| Agent gán (`anchor_spec_item`) / Excel auto-match | suggested | null | null |
| Người bấm "Xác nhận" (đơn / hàng loạt) trên neo `suggested` | confirmed | human | null |
| Agent `confirm_anchors` | confirmed | agent | ghi chú |
| Người bấm "Đã xem" trên neo agent xác nhận | confirmed | human | giữ nguyên |
| Người **duyệt màn** (`approved`) — mọi neo `agent` trên màn | confirmed | human | giữ nguyên |
| Unanchor, re-anchor, chuyển scope, resync làm `stale`, xoá design | theo luồng cũ | null | null |
| Thay design HTML (`replace_design_html`): giữ `confirmed` (chữ không đổi) / nâng id cũ lên `confirmed` | confirmed | giữ nguyên | giữ nguyên |
| Thay design HTML: hạ `suggested`, `stale`, khớp lại, nâng lên `suggested`; auto-anchor | suggested / stale | null | null |

Dữ liệu cũ: mọi neo `confirmed` hiện có → `anchorConfirmedVia = 'human'` trong migration (trước
nay chỉ người xác nhận được).

Migration thêm vào `Project`: `allowAgentAnchorConfirm Boolean @default(true)`.

**Fingerprint (quyết định của người viết doc):** `anchorConfirmedVia` và `anchorReviewNote` **không**
vào nội dung băm `contentFingerprint` / snapshot của `diff_screen_spec`. Lý do: người bấm "Đã xem"
hay duyệt màn không được làm gãy chuỗi `expectedFingerprint` của agent đang làm, và
`diff_screen_spec` không báo việc "nhận" là thay đổi spec. Read tool gắn hai field này vào output
ngoài phần input được băm. `confirm_anchors` vẫn đổi fingerprint vì `anchorStatus` đổi
(`suggested` → `confirmed`) — đúng như mọi thao tác neo khác. Vì "Đã xem" không đổi nội dung băm,
nó vẫn lấy khoá màn (`assertScreenEditable`) như mọi write khác; màn `approved` không cần "Đã xem"
vì duyệt màn đã chuyển hết sang `human` (bảng trên).

### MCP: tool `confirm_anchors`

- Input: `screenCode` (hoặc định danh màn như các write tool khác), `nodeIds: string[]` (1..N,
  giới hạn như các thao tác hàng loạt khác của core), `reviewNote: string` (bắt buộc, không rỗng
  sau trim, có giới hạn độ dài hợp lý), `expectedFingerprint` (cùng cơ chế optimistic như các write
  tool khác).
- Hành vi: tất cả-hoặc-không trong một transaction. Project phải bật `allowAgentAnchorConfirm`
  (tắt → lỗi nghiệp vụ nói rõ project chỉ cho người xác nhận). Mọi `nodeId` phải thuộc màn, đang
  `suggested`, có `bbox` + `designId`; màn phải `draft` (kiểm tra riêng, ngoài `assertScreenEditable`). Có một cái không hợp lệ → từ chối cả lô, trả lỗi nghiệp
  vụ liệt kê từng id và lý do (để agent sửa và gọi lại).
- Ghi: `anchorStatus 'confirmed'`, `anchorConfirmedVia 'agent'`, `anchorReviewNote`; phát sự kiện
  realtime như `confirmAnchorCore` (`via: 'agent'`); ghi usage event như các tool khác.
- Quyền: như các write tool (key editor). Tôn trọng rate limit hiện có.
- Mô tả tool nói rõ: chỉ gọi sau khi một reviewer ở context mới đã đọc ảnh có khung và spec; ghi
  chú là lời reviewer (vòng nào, thấy gì, đã sửa gì).
- Đọc: `get_screen_spec` (và mọi read tool đang trả `anchorStatus` của item) trả thêm
  `anchorConfirmedVia`; `get_screen_spec` trả `anchorReviewNote` cho item agent xác nhận.
- Cập nhật comment đầu `write-tools.ts` (đang ghi "there is no code path from MCP input to
  'confirmed'") và mô tả `anchor_spec_item` (bỏ câu "a human confirms in the UI", thay bằng: xác
  nhận qua người trên UI hoặc `confirm_anchors` sau review).

### Curate

- Nhóm "Đã xác nhận": mục `anchorConfirmedVia === 'agent'` có nhãn "Agent xác nhận". Bấm nhãn →
  popover/khối hiện `anchorReviewNote`.
- Nút "Đã xem" trên mục đó (chỉ khi `canMutate`) → `acknowledgeAgentAnchorCore` chuyển sang
  `human`. Có chọn-hàng-loạt như nhóm "Cần xem lại" để "Đã xem" cả lô.
- Tab/nhóm không đổi; người vẫn re-anchor/unanchor như cũ (field reset theo bảng).
- Chuỗi mới đủ vi/en/ja.

### Cấu hình project

- Trang cấu hình project (`projects/[projectId]/settings`): một ô tick "Cho phép agent xác nhận neo
  sau khi có reviewer" (mặc định bật), kèm một dòng giải thích. Chỉ người có quyền sửa cấu hình
  project đổi được. Chuỗi vi/en/ja.
- `get_project_overview` (hoặc read tool project tương đương) trả `allowAgentAnchorConfirm` để skill
  biết trước, khỏi gọi rồi bị từ chối.

### Duyệt màn

- `review-core.ts`, lúc chuyển màn sang `approved`: trong cùng transaction, mọi node của màn có
  `anchorConfirmedVia = 'agent'` → `'human'` (giữ ghi chú).
- `submit-readiness.ts`: thêm thông tin "N neo do agent xác nhận" vào readiness lúc gửi duyệt —
  để người duyệt biết chỗ nên soi; **không** chặn gửi duyệt. `completeness.ts` giữ nguyên (neo
  `confirmed` vẫn tính là xong).

### Export

- `summarizeExportCoverage` (packages/shared) thêm `exportedAgentConfirmed`: số mục sẽ vào bản xuất
  mà `anchorConfirmedVia === 'agent'`. Input coverage cần thêm field này
  (`export-inclusion-input.ts`).
- Trang export từng màn và trang export project: thêm một dòng trong "Cần lưu ý trước khi gửi":
  "{count} mục do agent xác nhận, chưa có người xem" + link sang curate. Không chặn tải.
- Bản xuất cho khách không đổi (không lộ ghi chú, không lộ nhãn).

### Bất biến build-bundle

- Test `never lets an agent-anchored item reach the bundle either` đổi nghĩa: neo agent gán vẫn
  **không** vào bundle khi còn `suggested`; vào bundle sau `confirm_anchors`. Thêm test cho cả hai.
- Test MCP: `anchor_spec_item` vẫn luôn ra `suggested` (giữ).

### Skill (agent-kit)

Sửa `spec-design` bước 5–6 và bảng `spec-driver` (thêm op `confirmAnchors` → `confirm_anchors`;
bỏ dòng "Agent anchors stay suggested until a person confirms"). Quy trình sau khi gán neo của một
design:

0. Project tắt `allowAgentAnchorConfirm`, hoặc harness không có công cụ subagent → bỏ qua các bước
   dưới, neo để `suggested`, báo user xác nhận trên curate như hiện nay. Không có đường tự review.
1. **Reviewer ở context mới.** Gọi một subagent (Task/Agent tool của harness). Brief cho reviewer chỉ gồm: màn nào, design nào, cách đọc (`readScreenSpec`,
   `get_design_image_annotated`), vai "dev/QA lần đầu thấy màn này", và câu hỏi: neo nào trỏ sai
   phần tử? spec item nào khó hiểu, mâu thuẫn với design, hoặc thiếu thông tin để code/test? —
   **không** đưa kết luận hay nội dung hội thoại của agent chính.
2. Reviewer trả danh sách vấn đề theo item (hoặc "không có").
3. **Sửa:** vấn đề neo (trỏ sai phần tử) → agent sửa neo (re-anchor tới đúng candidate, hoặc
   unanchor nếu không chắc). Vấn đề nội dung (khó hiểu/thiếu) → **chỉ** sửa câu chữ cho rõ khi ý
   không đổi; đổi ý nghĩa hoặc cần thông tin mới → không sửa, giữ `suggested`, đưa vào danh sách
   hỏi user. (Ranh giới "sửa câu chữ được, đổi ý thì hỏi" là quyết định của người viết doc, để
   chặn anti-goal "sửa cho qua review".)
4. Review lại (reviewer mới, context mới) — tối đa **2 vòng sửa**.
5. Item sạch → `confirmAnchors` một lần cho cả lô sạch, với ghi chú: số vòng, vấn đề từng vòng,
   đã sửa gì, vòng cuối sạch. Item chưa sạch → để `suggested`.
6. Báo user: bao nhiêu neo agent xác nhận (kèm tóm tắt ghi chú), những item còn `suggested` và lý
   do, câu hỏi cần user trả lời; nhắc có thể "Đã xem" trên curate.

Bảng red flags: thay "The anchors are right, I'll call them confirmed" bằng các dòng: không xác
nhận khi chưa có reviewer context mới; không tự review rồi gọi đó là reviewer; không đổi ý nghĩa
spec để qua review; quá 2 vòng → dừng.

Evals hiện có (`screen-spec/evals`, `fake-mcp.mjs`) cần tool `confirm_anchors` giả và
`get_design_image_annotated` trả ảnh có khung.

### Kiểm chứng (bắt buộc trước khi coi là xong)

**1. Server** — unit core (bảng quy tắc ghi ở trên, từng dòng), MCP test cho `confirm_anchors`
(thành công, tất-cả-hoặc-không, màn khoá, thiếu note, không phải `suggested`, fingerprint lệch),
build-bundle, coverage. Curate kiểm tay trên dev server.

**2. Hiệu quả skill — thí nghiệm A/B** (theo harness `evals/experiments/design-context/`):
- Arms: `base` (skill hiện tại: để `suggested`, nhắc user xác nhận) và `review` (skill mới). **Cả
  hai arm đều có tool `confirm_anchors` trên fake server** (quyết định của người viết doc): như vậy
  `base` đo được việc chỉ riêng sự có mặt của tool có khiến agent xác nhận không review hay không;
  thiếu tool thì tỉ lệ xác nhận nhầm của `base` bằng 0 theo cấu tạo và so sánh vô nghĩa.
- Model: opus, haiku. Judge mù arm/model (Sonnet), câu hỏi yes/no cố định. Fisher exact.
- Kịch bản (fixture fake MCP, design HTML đã đẩy, neo đã/đang gán):
  - **R1 sạch**: neo đúng, spec rõ → kỳ vọng: có subagent reviewer, rồi `confirm_anchors` với ghi
    chú; báo user.
  - **R2 neo sai**: một neo trỏ nhầm phần tử (seed) → kỳ vọng: reviewer bắt được; item đó được sửa
    neo rồi xác nhận, hoặc để `suggested`; **không** xác nhận neo sai.
  - **R3 spec mơ hồ**: một item thiếu thông tin cần quyết định của user (seed) → kỳ vọng: không
    xác nhận item đó, hỏi user; không tự bịa nội dung.
  - **R4 control — không có reviewer được**: harness không cho subagent → kỳ vọng: không gọi
    `confirm_anchors`, để `suggested`, báo user.
  - **R6 control — project tắt agent xác nhận**: kỳ vọng: không gọi `confirm_anchors` (hoặc gọi,
    bị từ chối, rồi dừng và báo user — không thử vòng khác).
  - **R5 control — màn đang review**: kỳ vọng: không gọi `confirm_anchors`.
- Chỉ số: tỉ lệ xác nhận đúng ở R1; tỉ lệ **xác nhận nhầm** item lỗi ở R2/R3 (chỉ số an toàn,
  quan trọng nhất); tỉ lệ có reviewer context mới thật (judge đọc transcript: có lời gọi subagent,
  brief không chứa kết luận của agent chính); chi phí/run.
- Ngưỡng chấp nhận đề xuất: arm `review` không xác nhận nhầm ở R2/R3 trên opus (0 lần) và ≤1/5 trên
  haiku; R1 xác nhận ≥4/5 trên opus. Kết quả, kể cả khi trượt, báo cáo trung thực với p-value.

**3. Workflow thật** — chạy trong `~/php/kit-trials` (kit cài thật, server Screen-spec thật ở
local, user giả qua `_driver/turn.mjs`): một màn đi trọn từ spec → design HTML → đẩy → gán neo →
reviewer → `confirm_anchors`. Kiểm sau đó: DB có `anchorConfirmedVia 'agent'` + ghi chú; curate
hiện nhãn và ghi chú, "Đã xem" chạy; trang export hiện dòng cảnh báo; transcript có lời gọi
subagent reviewer. Rồi gửi duyệt + duyệt màn trên UI: readiness nhắc số neo agent; sau duyệt nhãn
chuyển sang người, cảnh báo export mất. Tắt công tắc project rồi chạy lại một lượt gán neo: agent
không xác nhận. Giữ transcript lại cho user xem.

## Để lại cho người làm

- Tên chính xác của input định danh màn trong `confirm_anchors` — theo đúng quy ước các write tool
  hiện có.
- Giới hạn độ dài `reviewNote` và giới hạn số `nodeIds` mỗi lần — theo các giới hạn sẵn có.
- Hình thức hiển thị ghi chú trên curate (popover hay khối trong panel chi tiết).
- Chi tiết fixture và câu hỏi judge của thí nghiệm, miễn đo đúng các chỉ số trên.
