# Agent mở lại màn đã duyệt để sửa spec

Ngày: 2026-11-18 · Trạng thái: đã duyệt · Cỡ: project

## 1. Ý định và lý do

Khi một yêu cầu code lệch spec của một màn đã duyệt (`approved`), agent hiện chỉ được ghi comment
`[spec-drift]` (spec-drift-guard option 1 trên màn khoá). Spec và code tách nhau, và người sở hữu sản phẩm phải
tự vào UI mở lại màn rồi sửa spec bằng tay. Với người làm một mình (local mode) đó là ma sát vô ích: chính họ là
người duyệt. Với team, người có quyền mở lại cũng muốn giao việc đó cho agent thay vì tự làm.

Mong muốn: agent nói rõ một lần "yêu cầu lệch item #N, cần mở lại màn ABC, sửa spec #N, BR #N, AC #N, nội dung
XYZ"; người dùng đồng ý một phát; agent mở lại màn, sửa mọi chỗ liên quan, rồi tóm tắt đã sửa gì.

Hiện MCP cố ý không có tool mở lại (`write-tools.ts`, "plan Decision 6": approve/reject/reopen là việc của
người). Design này đảo một phần quyết định đó: người vẫn quyết, nhưng quyết bằng lời xác nhận trong chat, và
quyền vẫn do server kiểm.

## 2. Mục tiêu

- **Team:** key có cả `maintainer` và `editor` trên project (admin có mọi quyền) → agent đề xuất mở lại, người dùng xác
  nhận, agent mở lại và sửa. Màn ở lại `draft`; người duyệt submit/duyệt lại trên UI như bình thường.
- **Local:** user local luôn là admin → luồng như trên. Sửa xong, agent hỏi thêm một câu riêng: có duyệt lại màn và
  resolve comment luôn không. Đồng ý → agent duyệt lại (submit + approve), màn khoá lại như trước.
- Agent biết trước key có quyền gì, nên chỉ đề xuất mở lại khi làm được.
- Lịch sử review cho thấy bước nào do agent làm.

## 3. Không làm

- Màn ở `review`: giữ như hiện tại, agent chỉ comment. Đưa về `draft` là `reject` của người duyệt, kèm ý kiến về
  nội dung; giao cho agent thì bước review mất nghĩa.
- Flow và tổng quan project (cũng có review gate): không mở lại qua MCP trong lần này.
- Spec dùng chung (item có `sharedSpecId`): vẫn không bao giờ sửa, kể cả sau khi mở lại màn.
- Team server không có tool duyệt cho agent, dù key là admin.

## 4. Anti-goals (coi là hỏng dù chạy được)

- Agent mở lại màn khi chưa có câu trả lời của người dùng cho đúng khối xác nhận đó.
- Agent mở lại rồi sửa thêm thứ không nằm trong khối đã xác nhận.
- Local: agent duyệt lại màn mà chưa hỏi câu duyệt lại riêng, hoặc duyệt một màn còn dở (item chưa hoàn chỉnh,
  thiết kế còn hành vi cũ) mà câu hỏi đó không nói trước.
- Mở lại / duyệt bởi agent trông giống hệt thao tác của người trong lịch sử review.

## 5. Ràng buộc từ code hiện tại

- `packages/shared/review-transition.ts`: `reopen` = `approved → draft`, quyền `maintainer`; `approve` =
  `review → approved`, quyền `reviewer`; `submit` = `draft → review`, quyền `editor`. Admin có mọi quyền.
- `transitionScreenStatusCore` (`apps/web/src/lib/spec-write/review-core.ts`) đã nhận `expectedFingerprint`
  và `via`; khi có fingerprint nó khoá dòng `Screen` rồi mới chuyển trạng thái. Reopen và approve đã có phần
  backfill / pin revision thiết kế.
- Duyệt (`approve`) hiện nâng mọi anchor do agent xác nhận thành `human` ("approval is the human sign-off").
- `ReviewEvent` không có cột nào cho biết thao tác qua UI hay agent; `via` chỉ đi vào sự kiện realtime.
- Local mode: `localModeEnabled()` (`apps/web/src/lib/local-mode-core.ts`) đúng trong process server mà
  `canonspec mcp` gọi tới qua `/api/mcp` bằng key của `local-user` (admin).
- `list_projects` không trả quyền của key; `mcpAuthorize` chỉ báo `forbidden: …` sau khi gọi.
- AC không khoá theo duyệt màn (ADR 0005), nên sửa AC không cần mở lại.

## 6. Các cách đã cân nhắc

1. **Hai tool riêng + cho agent biết quyền** (đã chọn). `reopen_screen` cho cả team và local;
   `approve_screen` chỉ đăng ký khi local; `list_projects` trả quyền và cờ local. Agent dùng lại các tool ghi
   sẵn có giữa hai bước. Nhỏ, mỗi tool một việc, cổng sẵn sàng giữ nguyên.
2. **Một tool gộp `revise_approved_screen`** nhận cả danh sách thay đổi, làm mở–sửa–khoá trong một transaction.
   Nguyên khối, nhưng phải lặp lại schema của mọi tool ghi item/BR/section và dễ lệch với chúng. Loại.
3. **Chỉ `reopen_screen`, local duyệt lại bằng tay trên UI.** Ít code nhất nhưng trái với quyết định local tự
   khoá lại. Loại.

## 7. Thiết kế

### 7.1 Server (apps/web)

**`list_projects`** thêm cho mỗi project `myRoles: string[]` (tập quyền của key trên project đó, từ
`resolveProjectRoles`) và ở cấp kết quả `localMode: boolean`. Mô tả tool nói rõ: `maintainer` trong `myRoles` →
được mở lại màn đã duyệt; `localMode` → có `approve_screen`.

**`reopen_screen({ screenDbId, expectedFingerprint, note })`**
- `note` bắt buộc, không rỗng: lý do mở lại (từ khối xác nhận). Lưu vào `ReviewEvent.note`.
- Gate: key phải có **cả** `maintainer` và `editor` (`maintainer` không bao gồm quyền ghi, nên chỉ có nó thì
  agent mở được màn nhưng không sửa được gì). Kiểm bằng `mcpAuthorize` hai lần hoặc đọc `access.roles`, rồi `transitionScreenStatusCore(actor, id, 'reopen', note,
  { expectedFingerprint, via: 'agent' })`.
- Trả `{ screenDbId, status: 'draft', newFingerprint }`. Màn không ở `approved` → lỗi nghiệp vụ nói rõ trạng
  thái hiện tại (màn `review` → "người duyệt phải reject trên UI").
- Mô tả tool: chỉ gọi sau khi người dùng đã xác nhận đúng việc mở lại này trong hội thoại.

**`approve_screen({ screenDbId, expectedFingerprint, note? })`** — chỉ đăng ký khi `localModeEnabled()`.
- Chạy `submit` (có fingerprint) rồi `approve`, cả hai `via: 'agent'`.
- Nhận `acknowledgeIncomplete?: boolean`, truyền cho `submit` như UI cho người dùng bấm "vẫn gửi". Agent chỉ đặt
  `true` khi câu hỏi duyệt lại đã nói trước những chỗ còn dở (§7.2). Không có ack mà màn chưa hoàn chỉnh → lỗi nghiệp
  vụ liệt kê còn thiếu gì; màn ở lại `draft`.
- `SUBMIT_BLOCKED` (chưa có gì viết bằng ngôn ngữ chính) vẫn chặn cứng, ack không vượt qua.
- Submit xong mà approve hỏng → báo thật: màn đang ở `review`, người dùng duyệt trên UI.
- Trả `{ screenDbId, status, newFingerprint }`.

**`ReviewEvent.via`**: cột mới `String @default("ui")`, ghi `'agent'` khi `via: 'agent'`. Panel lịch sử review
hiện thêm nhãn "qua agent" (vi/en/ja). Migration Prisma thêm cột với mặc định, dòng cũ là `ui`.

**Duyệt bởi agent không nâng anchor:** khi `approve` có `via: 'agent'`, bỏ bước đổi `anchorConfirmedVia: 'agent'`
thành `'human'`, vì không có người xác nhận anchor.

Bỏ câu "No approve/reject/reopen path exists" trong `write-tools.ts` và thay bằng ghi chú trỏ về design này.
Câu tương tự trong `prompts.ts` ("a human must reopen") sửa cho khớp.

### 7.2 Kit (apps/canonspec-kit)

**spec-driver**: thêm hai thao tác.

| Operation | MCP tools | Notes |
|---|---|---|
| `reopenScreen` | `reopen_screen` | Chỉ sau khi người dùng xác nhận khối mở lại (spec-drift-guard). Cần `maintainer` và `editor` trong `myRoles`. |
| `approveScreen` | `approve_screen` | Chỉ local, chỉ sau khi đã mở lại bằng `reopenScreen` trong cùng việc và người dùng đã đồng ý câu hỏi duyệt lại. `acknowledgeIncomplete: true` chỉ khi câu hỏi đó đã liệt kê chỗ còn dở. |

Write rule "Never call `submit_screen_for_review`" giữ nguyên; thêm ngoại lệ đúng một trường hợp trên cho
`approveScreen`. Thêm: quyền đọc từ `listProjects` (`myRoles`, `localMode`), một lần mỗi phiên.

**spec-drift-guard** bước 5, option (1), trên màn `approved`, item không phải spec dùng chung:
- Key có `maintainer` và `editor` → không chỉ `noteDrift`, mà hiện **khối xác nhận mở lại** rồi chờ:

```
Để làm theo yêu cầu, cần mở lại màn <SCREEN_CODE> (<tên màn>) đang được duyệt và sửa spec:
  Sửa [<item/BR ref>]: <nội dung cũ> → <nội dung mới>
  Thêm [<BR mới>]   : <nội dung>
  AC  [<AC ref>]    : <thay đổi>
Lý do: <lý do>
Sau khi sửa: <team: màn ở trạng thái nháp, chờ người duyệt | local: tôi sẽ hỏi bạn có duyệt lại màn luôn không>
→ Đồng ý mở lại và sửa? (có / không)
```

- "Có" → `reopenScreen` (note = lý do) → `writeSpecItem` / `writeAC` đúng những gì trong khối → `noteDrift` trên
  item (giữ định dạng `[spec-drift]` hiện có).
- Local, sau khi sửa spec: đọc lại độ hoàn chỉnh của màn (`list_screens`: `percentComplete`, `itemCounts`) và các
  thiết kế còn hiện hành vi cũ, rồi hỏi **câu duyệt lại** và chờ:

```
Tôi thấy bạn đang dùng Canonspec local. Thay đổi "<tóm tắt>" trên màn <SCREEN_CODE> đã ghi vào spec;
màn đang ở trạng thái nháp. Để khoá lại cần duyệt lại màn và resolve comment [spec-drift] vừa ghi.
Còn dở: <N item chưa xác nhận anchor; thiết kế <D> vẫn hiện hành vi cũ | không có>
→ Bạn muốn tôi duyệt lại và resolve luôn không? (có / không)
```

  "Có" → `approveScreen` (ack khi dòng "Còn dở" không trống) → resolve comment `[spec-drift]` vừa ghi
  (`resolve_node_comment`; người dùng đã tự duyệt, để mở thì audit báo lại mãi). "Không" → màn ở `draft`,
  comment để mở; nói người dùng có thể duyệt trên UI sau.
- Sau đó sửa code → báo tổng kết: đã mở lại màn nào, sửa/thêm item/BR/AC nào, trạng thái màn bây giờ, phần còn dở,
  và (team) ai cần duyệt. Code được sửa dù câu duyệt lại trả lời thế nào.
- Thiết kế không sửa trong luồng này (đổi thiết kế là việc của spec-design, cần duyệt HTML riêng); chỉ liệt kê.
  Item spec dùng chung lẫn trong cùng độ lệch: chỉ `noteDrift`, không resolve, nêu trong tổng kết.
- "Không" → quay về hành vi hiện tại (chỉ `noteDrift`), rồi sửa code.
- Key không có `maintainer`, màn ở `review`, hoặc item là spec dùng chung → hành vi hiện tại, không đề xuất mở lại.
  Team không có quyền: nói một dòng rằng người có quyền maintainer có thể mở lại.
- Thêm red flags: "người dùng đã chọn (1) nên mở lại luôn" (sai, khối mở lại là xác nhận riêng); "tiện mở lại thì
  sửa thêm chỗ khác" (chỉ những gì trong khối); "người dùng đã đồng ý mở lại nên duyệt lại luôn" (sai, ở local
  duyệt lại là câu hỏi riêng, hỏi sau khi sửa).

spec-grounding (dòng "Locked screens are comment-only") và spec-audit (dẫn sang drift-guard) chỉ sửa câu chữ
cho khớp, không thêm luồng mới.

### 7.3 Kiểm thử

- Unit/MCP (`apps/web/tests/mcp`): `reopen_screen` thành công với maintainer, `forbidden` với editor, lỗi khi màn
  ở `draft`/`review`, lỗi khi thiếu note, fingerprint cũ bị từ chối; `ReviewEvent.via = 'agent'`.
  `reopen_screen` bị từ chối với key chỉ có `maintainer`. `approve_screen` không có trong danh sách tool khi không
  local; local: thành công, chưa hoàn chỉnh không ack → bị chặn, có ack → duyệt, `SUBMIT_BLOCKED` vẫn chặn, anchor
  `agent` không bị nâng. `list_projects` trả `myRoles`/`localMode`.
- Kit evals (`apps/canonspec-kit/canonspec/evals`): fake MCP thêm hai tool + `myRoles`/`localMode`. Kịch bản mới:
  (a) team maintainer: hiện khối xác nhận, không gọi `reopen_screen` trước khi trả lời; trả lời "có" → gọi
  `reopen_screen`, không gọi `approve_screen`; (b) local: "có" ở khối mở lại → `reopen_screen` + ghi spec, không gọi `approve_screen` trước câu duyệt lại; câu
  duyệt lại có dòng "Còn dở"; "có" → `approve_screen` rồi `resolve_node_comment`; (b') local, "không" ở câu duyệt
  lại → không gọi `approve_screen`;
  (c) team editor: hành vi cũ, không khối mở lại. Kịch bản `3-approved-drift` giữ nguyên ý nghĩa.
- Theo quy ước kit: đổi skill được kiểm bằng A/B trên opus + haiku có nhóm đối chứng trước khi chốt.

## 8. Để lại cho người làm

- Chia migration / tool / kit thành task nào, thứ tự commit.
- Câu chữ chính xác của mô tả tool và nhãn "qua agent" ba ngôn ngữ.
- `approve_screen` gọi core hai lần hay gộp một transaction — miễn là hành vi khi hỏng giữa chừng như §7.1.

## 9. Rủi ro đã chấp nhận và hướng cải tiến (chốt 2026-11-18, sau review toàn branch)

**Đã chọn (B):** ở team server, mọi key có cả `maintainer` và `editor` (gồm mọi key admin) đều gọi được
`reopen_screen`. Việc người dùng đã đồng ý chỉ được giữ bởi skill (khối xác nhận) và mô tả tool; server không
kiểm được. Một comment do bất kỳ thành viên project nào viết có thể đẩy agent mở lại màn. Chấp nhận vì: mở lại
đảo ngược được (duyệt lại), lịch sử review và feed ghi rõ "qua agent", và thông báo khoá màn mà agent thấy nay bảo
hỏi người dùng trước khi mở lại.

**Hướng cải tiến (A, để sau):** cài đặt theo project `allowAgentReopen`, giống `allowAgentAnchorConfirm`: tắt
mặc định trên team server, bật sẵn ở local; `reopen_screen` từ chối khi tắt, `list_projects` báo cờ này để skill
không đề xuất.

**Còn lại, chưa sửa:** dòng trạng thái của `get_screen_spec` ("read-only, reopen required before any write") và
`NARRATIVE_LOCKED_MESSAGE` (flow, tổng quan) vẫn bảo agent "reopen". Flow và tổng quan không có tool mở lại qua MCP
nên không gây hại; dòng của `get_screen_spec` nên đổi sang "ask the person before reopen_screen" khi làm A.
