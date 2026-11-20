# Change Request: gói một đợt thay đổi spec đã duyệt

Ngày: 2026-11-20 · Trạng thái: đã duyệt (phương án 1, UI phương án B) · Cỡ: project (schema mới, ~13 đường ghi lịch sử, tool MCP, trang UI, sync, kit)

## 1. Ý định và lý do

Trong thực tế, một yêu cầu thay đổi (Change Request, CR) của khách hàng thường kéo theo cả business flow, và
nhiều màn phải làm lại là chuyện bình thường. Ví dụ: "đơn đã thanh toán chỉ được huỷ trong 15 phút" đụng Order
List, Order Detail, Order History, Cancel Order, một shared spec, một flow và hàng chục AC.

Hôm nay Canonspec làm được từng mảnh: mở lại màn (`reopen_screen` / nút reopen), sửa shared spec
(`update_shared_spec`, bị chặn khi còn màn đã duyệt dùng nó — `SharedSpecLockedError` liệt kê đủ các màn), duyệt
lại từng màn. Không có gì gom các mảnh đó thành **một đợt** có lý do, phạm vi, người duyệt, và tra lại được sau
hai năm. Người làm phải mở lại / submit / duyệt từng màn một, và lịch sử không trả lời được "item này đổi vì yêu
cầu nào".

Canonspec định vị là nơi quản trị spec gắn với workflow để agent làm ra sản phẩm và để lại specification chi tiết
— không phải đống markdown thô cho LLM. Quản lý thay đổi qua nhiều tháng là chỗ OpenSpec đang mạnh hơn (delta +
archive). CR là chỗ Canonspec phải ngang hoặc hơn; không đủ tốt thì không ai chọn dùng.

## 2. Mục tiêu

- Một CR là bản ghi chính thức, cấp project: mã `CR-n`, lý do (thường là nguyên văn yêu cầu khách), phạm vi
  (màn, flow, tổng quan project, shared spec), trạng thái, ai tạo / duyệt phạm vi / duyệt kết quả, lúc nào.
- **Mọi thay đổi trên spec đã duyệt đều đi qua một CR.** Mở lại một màn đơn lẻ vẫn như cũ với người dùng, nhưng
  bên dưới tự tạo một CR một thành viên.
- Mỗi bản ghi lịch sử sinh ra trong lúc CR mở mang mã CR đó, để trả lời chắc chắn "item này đổi vì CR nào".
- Agent làm chính: nhận yêu cầu → phân tích ảnh hưởng → tạo CR → người duyệt phạm vi → agent sửa → submit cả
  CR → người duyệt kết quả cả CR trên một trang.
- Duyệt kết quả trên một trang: diff trước/sau từng thành viên, cộng danh sách AC trỏ vào item đã đổi để rà.
- Duyệt CR thì mọi thành viên khoá lại cùng lúc; từ chối thì mọi thành viên về sửa.
- Người đọc spec (UI, MCP, export HTML, sync) thấy rõ thành viên nào đang trong CR chưa duyệt.
- CR có trong git qua `canonspec sync` (`.canonspec/changes/`).
- Chạy được cả team mode và local mode.

## 3. Không làm

- Liên kết CR với code / PR / QA, thời điểm phát hành. CR đóng khi spec được duyệt (người dùng chốt).
- Hai CR mở song song trên cùng một thành viên. Người dùng xác nhận: CR đụng cùng màn thì làm tuần tự.
- Bản nháp tách riêng kiểu delta (spec hiện hành giữ nguyên tới khi CR duyệt). Không cần vì đã tuần tự.
- Phục hồi tự động nội dung khi huỷ CR (xem 7.6).
- Xoá CR. Không có thao tác xoá; CR là sổ ghi.
- Tạo CR nhiều thành viên, chọn / thêm / bỏ thành viên trên UI (người dùng chốt phương án B). Bản đầu: agent tạo và
  sửa phạm vi qua MCP; UI để theo dõi và duyệt. Người dùng UI vẫn mở lại được một màn/flow/tổng quan như hôm nay
  (thành CR một thành viên). UI tạo CR để bản sau.
- Sửa lịch sử đã có trước tính năng này (không gán CR hồi tố).

## 4. Anti-goals (coi là hỏng dù chạy được)

- Một thay đổi nội dung trên màn/flow đã duyệt lọt qua mà không thuộc CR nào.
- Một bản ghi lịch sử của thành viên CR bị gắn sai CR, hoặc thiếu mã CR, trong lúc CR mở.
- Agent mở rộng phạm vi CR hoặc sửa ngoài phạm vi khi chưa có lời đồng ý của người cho đúng khối đó.
- Người đọc export / sync / MCP tưởng nội dung đang sửa trong CR là bản đã duyệt.
- Người làm một mình (local) phải đi thêm bước so với hôm nay để sửa một màn đã duyệt.

## 5. Ràng buộc từ code hiện tại

- Review gate: `packages/shared/review-transition.ts` (`submit` editor, `approve`/`reject` reviewer, `reopen`
  maintainer; admin có mọi quyền). Máy trạng thái chung `transitionReviewSubject`
  (`apps/web/src/lib/spec-write/review-subject-core.ts`) dùng cho màn (`review-core.ts`), flow và tổng quan
  (`narrative-review-core.ts`).
- Duyệt màn đã ghi `ScreenSnapshot` pinned (`agent-spec/snapshots.ts`) và pin `DesignRevision`; mở lại thì
  backfill. `diff_screen_spec` đã so được bản hiện tại với bản đã duyệt gần nhất.
- Khoá màn: `assertScreenEditable` / `lockScreen` (`lib/screen-editable.ts`); khoá flow/tổng quan:
  `assertFlowEditable` (`narrative-lock`). AC không khoá theo duyệt màn (ADR 0005).
- Shared spec: fan-out khi ghi (ADR 0001), nội dung bị chặn khi còn consumer `approved`; đổi tên thì không.
- Agent reopen: `reopen_screen` cần `note`, quyền maintainer + editor, cờ `allowAgentReopen` của project;
  `approve_screen` chỉ có ở local. `list_projects` trả `myRoles`, `localMode`, `allowAgentReopen`.
- Flow và tổng quan **không có bảng lịch sử nội dung**, chỉ có `NarrativeReviewEvent`. Shared spec cũng không
  có lịch sử riêng (lịch sử nằm ở `SpecRevision` của các item consumer).
- Các chỗ ghi lịch sử hiện có: `spec-items-core.ts` (3), `spec-detail-core.ts`, `shared-spec-core.ts` (3),
  `excel/import.ts`, `ac/ac-write-core.ts`, `design-history/record.ts` (2), `review-core.ts`,
  `narrative-review-core.ts` (2).
- Không có thao tác xoá màn / project nào trong app. Bảng lịch sử Cascade theo cha.
- Mã `CS-xx` cấp theo "lớn nhất + 1" và có thể tái dùng mã cao nhất sau khi xoá (ADR 0001); CR không xoá được
  nên không gặp vấn đề này, nhưng vẫn nên dùng bộ đếm bền (7.1).

## 6. Các cách đã cân nhắc

Cả hai cách cùng lõi: bảng `ChangeRequest` + bảng thành viên + khoá "một thành viên chỉ thuộc một CR mở".
Khác nhau ở cách trả lời "thay đổi này thuộc CR nào".

1. **Gắn mã CR vào từng bản ghi lịch sử** (đã chọn). Thêm `changeRequestId` (nullable) vào `SpecRevision`,
   `AcRevision`, `DesignRevision`, `ReviewEvent`, `NarrativeReviewEvent`. Một helper chung tra CR mở của
   màn/flow (tối đa một, nhờ khoá độc quyền) và gắn mã khi ghi. Câu trả lời chắc chắn, truy vấn đơn giản; giá là
   một migration và đụng mọi đường ghi (cơ học).
2. **CR là phong bì, suy theo thời gian.** Không đụng đường ghi; thay đổi trên thành viên trong khoảng CR mở được
   tính cho CR. Loại: AC không khoá theo duyệt (ADR 0005) nên AC sửa vì lý do khác trong cửa sổ đó bị tính nhầm,
   và fan-out shared spec từ ngoài CR cũng vậy. Đi ngược lý do làm CR.

Đã loại sớm: bản nháp tách riêng kiểu delta (đắt nhất, không cần vì CR trên cùng màn chạy tuần tự); CR lưu bằng
file trong git (DB là nguồn chính, git chỉ nhận bản sao qua sync).

## 7. Thiết kế

### 7.1 Dữ liệu

**`ChangeRequest`**
- `id`, `projectId`, `number` (Int, duy nhất theo project; cấp từ bộ đếm bền `Project.nextChangeRequestNumber`,
  không tái dùng), mã hiển thị `CR-<number>`.
- `title` (ngắn), `reason` (văn bản dài: nguyên văn yêu cầu + giải thích). Một ngôn ngữ, viết bằng ngôn ngữ
  người tạo dùng — không phải nội dung spec nên không cần `{vi,en,ja}`.
- `status`: `proposed | open | in_review | approved | cancelled` (7.2).
- `kind`: `explicit | reopen` (CR tạo tự động từ một lần mở lại màn).
- `createdById`, `createdVia` (`ui | agent`), `scopeApprovedById?`, `scopeApprovedAt?`, `closedById?`,
  `closedAt?`, `createdAt`, `updatedAt`. Các cột người không đặt FK cứng tới `User` (theo tiền lệ `UsageEvent` /
  `DesignRevision.actorId`) để lịch sử sống qua việc xoá user.
- FK `projectId` → `Project` Cascade (project không xoá được từ app; giữ đồng nhất với phần còn lại).

**`ChangeRequestMember`**
- `id`, `changeRequestId`, `kind`: `screen | flow | overview | shared_spec`, `targetId` (id của đối tượng; không
  FK đa hình), cộng bản sao nhãn lúc thêm (`targetCode`, `targetName`) để trang CR vẫn đọc được nếu đối tượng mất.
- `addedById`, `addedVia`, `addedAt`, `isNew` (đối tượng được tạo trong CR, chưa từng duyệt).
- `baseline` (Json?): trạng thái trước CR của thành viên.
  - màn: id của `ScreenSnapshot` pinned gần nhất (nếu từng duyệt); màn chưa từng duyệt thì snapshot lúc thêm.
  - flow / tổng quan / shared spec: bản JSON nội dung lúc thêm (vì không có bảng lịch sử).
- `openLockKey` (String?, unique): `"<kind>:<targetId>"` khi CR đang mở (`proposed|open|in_review`), đặt về
  `null` khi CR đóng. Đây là khoá độc quyền ở mức DB — hai CR không giành được cùng một thành viên, kể cả khi
  chạy đua.

**Cột mới trên lịch sử**: `changeRequestId String?` (FK → `ChangeRequest`, `SetNull`, có index) trên
`SpecRevision`, `AcRevision`, `DesignRevision`, `ReviewEvent`, `NarrativeReviewEvent`.

### 7.2 Vòng đời

```
proposed ──duyệt phạm vi──▶ open ──submit──▶ in_review ──duyệt──▶ approved
   │                         ▲                  │
   │                         └────từ chối───────┘
   └──────────── huỷ (từ proposed / open) ──────────▶ cancelled
```

- **proposed**: đã có lý do và phạm vi dự kiến, chưa ai mở khoá gì. Thành viên đã giữ `openLockKey` (để CR khác
  không giành), nhưng nội dung vẫn khoá như cũ.
- **duyệt phạm vi** (`open`): trong một transaction, mọi thành viên `approved` được mở lại (`reopen`, ghi
  `ReviewEvent`/`NarrativeReviewEvent` mang mã CR). Thành viên đang `review` → từ chối thao tác, báo phải xử lý
  review đó trước. Thành viên `draft` giữ nguyên.
- **open**: sửa bình thường; mọi bản ghi lịch sử của thành viên mang mã CR. Thêm thành viên giữa chừng được (7.4).
- **submit** (`in_review`): mọi thành viên đang `draft` chuyển sang `review` trong một transaction, chạy readiness
  của từng loại (màn: `loadSubmitReadiness`, flow/tổng quan: readiness tương ứng). Một thành viên không đạt →
  cả CR không submit, trả về danh sách thành viên và lý do. Cờ `acknowledgeIncomplete` đi theo như submit màn.
- **duyệt** (`approved`): mọi thành viên `review → approved` trong một transaction, chạy đúng phần việc của approve
  màn hiện nay (pin `ScreenSnapshot`, pin `DesignRevision`, nâng anchor agent → human nếu duyệt qua UI).
  Xoá `openLockKey` của mọi thành viên.
- **từ chối** (`open`): ghi chú chung bắt buộc, ghi chú theo thành viên tuỳ chọn; mọi thành viên `review → draft`.
- **huỷ** (`cancelled`): xem 7.6.

**Quyền** (dùng lại vai trò project, admin có tất cả):
| Thao tác | Quyền |
|---|---|
| tạo CR (`proposed`), sửa lý do/tiêu đề, đề xuất thêm thành viên | editor |
| duyệt phạm vi, duyệt mở rộng phạm vi | maintainer (như `reopen`) |
| submit CR | editor |
| duyệt / từ chối CR | reviewer |
| huỷ CR | maintainer |

### 7.3 Chuyển trạng thái của thành viên khi đang trong CR

Thành viên thuộc một CR đang mở **không** chuyển trạng thái riêng lẻ nữa: `submit`/`approve`/`reject`/`reopen`
màn (và flow/tổng quan) bị từ chối với thông báo "đang thuộc CR-12, thao tác ở trang CR". Ngoại lệ là CR một
thành viên (mọi CR `kind = reopen`, hoặc CR explicit chỉ có một thành viên): nút submit/duyệt/từ chối trên trang
màn **chuyển thẳng** thành thao tác tương ứng của CR, để người dùng không thấy khác gì hôm nay. Tương tự cho
`approve_screen` của agent ở local.

**Mở lại một màn, flow hoặc tổng quan đơn lẻ** (nút reopen trên UI, `reopen_screen` qua MCP): tạo CR
`kind = reopen`, một thành viên, lý do = `note`, đi thẳng vào `open` (lần mở lại chính là quyết định của
maintainer, không cần bước duyệt phạm vi riêng). Flow và tổng quan cũng có nút reopen trên UI hôm nay
(`narrative-review-core.ts`), nên được bọc y như màn. Nếu đối tượng đã thuộc một CR đang mở thì không có gì để mở
lại (nó đã ở `draft`). Ô ghi chú khi mở lại trên UI: **bắt buộc ở team mode** (một dòng, là lý do của CR); **tuỳ
chọn ở local** (để người làm một mình không thêm bước — anti-goal 5), để trống thì lý do là "Mở lại <mã>". Agent
luôn truyền `note` như hiện nay.

**Bất biến: đối tượng từng được duyệt mà đang `draft` thì luôn thuộc một CR mở.** Đối tượng "từng được duyệt" =
có ít nhất một sự kiện `approve` trong `ReviewEvent`/`NarrativeReviewEvent`. Review gate thêm luật: submit/duyệt
một đối tượng như vậy chỉ đi được qua CR. Hệ quả:
- **Lúc triển khai**: migration dữ liệu bọc mọi đối tượng từng duyệt đang `draft`/`review` vào một CR
  `kind = reopen`, trạng thái `open` (hoặc `in_review` nếu đối tượng đang `review`), lý do "Mở lại trước khi có
  Change Request", người tạo = tác giả sự kiện `reopen` gần nhất.
- **Huỷ CR** không bao giờ để lại thành viên từng duyệt ở `draft` ngoài CR (7.6).
- **Bỏ thành viên** khỏi CR chỉ khi nội dung bằng baseline, nên duyệt lại ngay được (7.4).

Khoá nội dung không đổi: màn/flow `approved` vẫn bị `assertScreenEditable`/`assertFlowEditable` chặn. Chỉ có điều
đường duy nhất ra khỏi `approved` giờ là qua CR.

### 7.4 Phạm vi và shared spec

- Thêm một shared spec vào CR thì **tự kéo theo** mọi màn đang `approved` có item tiêu thụ nó (chúng phải mở lại
  thì shared spec mới sửa được). Màn consumer đang thuộc CR khác → không thêm được, báo tên CR kia.
- Thêm thành viên khi CR đã `open`: ghi vào CR ở trạng thái "chờ duyệt mở rộng"; maintainer duyệt thì thành viên đó
  mở lại như ở 7.2. Ở local, lời xác nhận của người trong chat là đủ (như `reopen_screen`).
- Màn/flow **mới tạo** trong CR: agent/UI truyền mã CR khi tạo, thành viên `isNew = true`, được duyệt cùng CR.
- Bỏ thành viên khỏi CR: chỉ khi thành viên chưa có thay đổi nào mang mã CR này (so `baseline` với hiện tại); nếu
  đã sửa thì phải trả về nội dung baseline trước. Thành viên được mở lại từ `approved` mà bỏ ra thì duyệt lại ngay
  (không đổi nội dung nên không có gì phải duyệt).
- **Sửa nội dung shared spec khi consumer đang trong CR**: luật khoá hiện tại chỉ chặn consumer `approved`, nên
  thêm một luật: nếu có consumer thuộc một CR đang mở thì shared spec phải là thành viên của **chính CR đó**. Chưa
  là thành viên và không thuộc CR nào khác → tự vào CR đó (như editor đề xuất; ở `open` thì theo luồng mở rộng
  phạm vi). Consumer nằm ở hai CR khác nhau, hoặc shared spec đang thuộc CR khác → từ chối, nêu tên các CR. Nhờ
  vậy revision fan-out luôn mang đúng mã CR, không gắn nhầm (anti-goal 2).
- `SharedSpecLockedError` (MCP và UI) bổ sung gợi ý: các màn này có thể đưa vào một CR (`create_change_request`).

### 7.5 Gắn mã CR vào lịch sử

Helper `resolveOpenChangeRequestId(tx, target)` với `target` là `{screenId}` / `{flowId}` / `{overviewId}`: đọc
`ChangeRequestMember` qua `openLockKey`, trả `changeRequestId` hoặc `null`. Mọi chỗ ghi lịch sử ở mục 5 gọi nó
trong cùng transaction, sau khi đã khoá hàng màn/flow (thứ tự khoá có sẵn), rồi ghi `changeRequestId`.

- `SpecRevision` của fan-out shared spec: mã CR theo **màn của item consumer** (mỗi revision một màn).
- `AcRevision`: AC sửa trên màn thuộc CR đang mở → mang mã CR; AC sửa trên màn `approved` ngoài CR (ADR 0005) →
  `null`. Đây là điều cách 2 không phân biệt được.
- `ReviewEvent` / `NarrativeReviewEvent` do CR sinh ra mang mã CR.
- Excel import ghi vào màn thuộc CR → mang mã CR như mọi đường ghi khác.

### 7.6 Huỷ CR

Không có cơ chế phục hồi nội dung màn từ snapshot hôm nay (không có "revert" cho item; `ScreenSnapshot` là nội dung
agent-spec, không đủ để dựng lại anchor/bbox/design). Vì vậy:

- Huỷ từ `proposed`: thả khoá, không đụng gì.
- Huỷ từ `open` khi **chưa** có bản ghi lịch sử nào mang mã CR: thành viên từng `approved` được duyệt lại ngay
  (nội dung không đổi), thả khoá.
- Huỷ từ `open` khi **đã** có thay đổi trên một thành viên từng duyệt: **bị từ chối**, kèm danh sách thành viên đã
  đổi và link diff so baseline. Người (hoặc agent) sửa các thành viên đó về baseline rồi huỷ, hoặc đi tiếp CR.
  Lý do: giữ bất biến ở 7.3 — không có cách nào để lại nội dung đã đổi, chưa duyệt, mà không thuộc CR nào. Thành
  viên `isNew` (chưa từng duyệt) không chặn việc huỷ; chúng ở lại `draft` như màn mới bình thường. Phục hồi tự
  động về baseline để làm sau.
- Không huỷ được từ `in_review` (từ chối trước rồi huỷ).

### 7.7 Hiển thị và đọc

- **Trang danh sách CR** của project (tab mới cạnh Screens / Flows / Shared specs): mã, tiêu đề, trạng thái, số
  thành viên, người tạo, ngày; lọc theo trạng thái.
- **Trang CR**: lý do; danh sách thành viên với trạng thái từng cái; tab diff:
  - màn: diff baseline (snapshot) → hiện tại, cùng logic với `diff_screen_spec`;
  - flow / tổng quan / shared spec: diff JSON baseline → hiện tại, hiển thị theo bước/actor/nội dung;
  - **AC cần rà**: mọi AC có `AcceptanceCriterionTarget` trỏ tới item đã đổi/xoá trong CR, đánh dấu AC nào đã
    sửa trong CR và AC nào chưa;
  - dòng thời gian: mọi `ReviewEvent`/`NarrativeReviewEvent` mang mã CR.
  Nút theo quyền: duyệt phạm vi, duyệt / từ chối từng thành viên đang chờ mở rộng phạm vi, submit, duyệt, từ chối,
  huỷ. Không có nút tạo CR hay chọn thành viên (xem mục 3). Sửa tiêu đề / lý do trên trang CR thì có (editor).
- **Trang màn / flow / shared spec**: banner "đang sửa trong CR-12 (chưa duyệt)" khi thuộc CR mở; tab lịch sử hiện
  các CR từng đụng đối tượng (truy vấn qua `changeRequestId` trên lịch sử + bảng thành viên).
- **MCP đọc**: `get_screen_spec` / flow / overview / shared spec trả thêm `changeRequest: { code, status }` khi
  thuộc CR mở. Mô tả tool nói rõ nội dung đó chưa duyệt.
- **Export HTML**: màn thuộc CR mở mang dải cảnh báo ở đầu trang màn và đánh dấu trong mục lục.
- **Sync**: ghi `.canonspec/changes/CR-<n>.md` cho mọi CR (mọi trạng thái): tiêu đề, lý do, trạng thái, thành viên,
  người duyệt + thời điểm, và tóm tắt thay đổi (item thêm/xoá/đổi theo mã). File spec của màn thuộc CR mở có một
  dòng đầu "đang sửa trong CR-<n>, chưa duyệt". Byte ổn định như phần còn lại của sync.

### 7.8 MCP (tool ghi)

- `create_change_request({ projectId, title, reason, members[] })` → CR `proposed`. Trả về các thành viên bị kéo
  theo (shared spec → màn consumer) và các thành viên không thêm được (thuộc CR khác).
- `add_change_request_members({ changeRequestId, members[] })` → thêm vào `proposed`, hoặc "chờ duyệt mở rộng" khi
  `open`.
- `approve_change_request_scope({ changeRequestId, note })`: chỉ khi key có maintainer + editor và
  `allowAgentReopen` bật (cùng điều kiện với `reopen_screen`); khối xác nhận phải nêu đủ thành viên. Ngoài điều kiện
  đó, agent dừng lại và mở trang CR cho người duyệt (theo cơ chế mở trang review đã có).
- `submit_change_request({ changeRequestId, acknowledgeIncomplete? })`.
- `approve_change_request({ changeRequestId })`: chỉ đăng ký ở local, như `approve_screen`.
- `cancel_change_request({ changeRequestId, note })`: cùng điều kiện quyền với duyệt phạm vi.
- Đọc: `list_change_requests({ projectId, status? })`, `get_change_request({ changeRequestId | code })` (thành
  viên, trạng thái, diff tóm tắt, AC cần rà).
- Các tool ghi hiện có (`write_screen_spec`, item, BR, AC, flow, design, tạo màn) nhận thêm `changeRequestId` tuỳ
  chọn chỉ để **tạo mới** thành viên trong CR (7.4); sửa thành viên đã có thì mã CR tự gắn, không cần truyền.
- `reopen_screen` giữ nguyên chữ ký, kết quả trả thêm mã CR vừa tạo. `approve_screen` trên màn của CR một thành
  viên = `approve_change_request`.

### 7.9 Kit (canonspec-kit)

- Kỹ năng mới (hoặc mục mới trong `spec-driver`): khi người dùng đưa một yêu cầu thay đổi, agent phân tích ảnh
  hưởng (màn, flow, shared spec, AC trỏ vào item sẽ đổi) bằng tool đọc, trình **một** khối xác nhận phạm vi, tạo
  CR, (local / được phép) duyệt phạm vi, sửa, submit, mở trang CR cho người duyệt.
- `spec-drift-guard`: khi yêu cầu lệch nhiều màn, đề xuất CR thay vì mở lại từng màn.
- Kiểm bằng thử nghiệm A/B trên opus + haiku như các thay đổi kỹ năng trước.

### 7.10 Tài liệu

- ADR 0007: "mọi thay đổi trên spec đã duyệt đi qua CR" (đảo cách nhìn của mở lại màn).
- README: cập nhật bảng so sánh (dòng "thay đổi yêu cầu qua nhiều tháng").
- `docs/agent-access.md`: tool mới.

## 8. Phần để người xây quyết

- Cách viết diff cho flow / tổng quan / shared spec (dạng JSON baseline).
- Cấu trúc file `.canonspec/changes/CR-<n>.md` và cách giữ byte ổn định.
- UI chi tiết của trang CR, miễn có đủ phần ở 7.7.
- Chia giai đoạn triển khai (gợi ý: dữ liệu + gắn mã + vòng đời → MCP → UI → sync/export → kit).

## 9. Sửa đổi 2026-11-20 (trước kế hoạch 3–4)

Người dùng chọn hướng **A** sau khi chốt nguyên tắc "người dùng ở lại harness, agent làm trọn mọi bước và xác
nhận trong phiên; web chỉ để xem". Các điểm sau thay cho phần tương ứng ở 7.2, 7.6, 7.7, 7.8:

- **Web chỉ để xem.** Trang danh sách CR và trang CR không có nút thao tác (không duyệt phạm vi, submit, duyệt, từ
  chối, huỷ, sửa tiêu đề/lý do). Trang CR nói rõ: mọi thao tác trên CR làm qua agent. Nút submit/duyệt/từ
  chối/mở lại sẵn có trên trang màn, flow, tổng quan vẫn giữ (CR một thành viên đi thẳng như 7.3).
- **MCP thêm**: `approve_change_request` đăng ký ở cả team mode; `reject_change_request` (ghi chú chung bắt buộc,
  ghi chú theo thành viên tuỳ chọn); `update_change_request` (tiêu đề / lý do). Duyệt và từ chối cần vai trò
  `reviewer` của key (bỏ yêu cầu thêm `editor` khi duyệt); sửa chữ cần `editor`. Không thêm công tắc dự án: vai
  trò reviewer do maintainer cấp là chốt chặn, cộng lời xác nhận của chính người đó trong phiên.
- **Khi công tắc `allowAgentReopen` tắt**, duyệt phạm vi / huỷ / bỏ thành viên đã mở lại bị từ chối với hướng
  dẫn: maintainer bật công tắc trong cài đặt dự án (`list_projects` → `settingsUrl`). Không còn trỏ về trang CR.
- **Ghi chú khi mở lại trên web**: bắt buộc ở team mode, tuỳ chọn ở local (như 7.3), kiểm cả ở server action.
- **Sync**: file CR nằm ở `.canonspec/spec/changes/CR-<n>.md` (trong thư mục spec, mỗi project một thư mục như
  phần còn lại) thay cho `.canonspec/changes/`, để CLI `canonspec sync` / gói `canonspec-sync` không phải đổi.
- **Tóm tắt thay đổi của CR đã đóng** lấy từ phiên bản màn mang mã CR (bất biến), không so baseline với nội dung
  hiện tại (nội dung hiện tại có thể đã đổi tiếp trong CR sau). CR đang mở vẫn so baseline → hiện tại.
- **Kit (7.9)** làm sau khi tách plugin (`canonspec` / `canonspec-dev`) xong, không nằm trong kế hoạch 3–4.
