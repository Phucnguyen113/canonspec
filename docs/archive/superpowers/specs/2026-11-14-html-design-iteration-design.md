# Sửa design HTML mà không mất neo

Ngày: 2026-11-14 · Trạng thái: nháp, chờ duyệt · Cỡ: project

Việc 1 trong 4 việc về quản lý design HTML. Thứ tự đã thống nhất: (1) vòng sửa design — doc này;
(2) lịch sử design (lưu bản, so sánh, revert); (3) design system cấp project; (4) skill
visual-craft, kiểm bằng A/B. Mỗi việc đo hiệu quả xong mới sang việc sau.

## Bối cảnh và lý do

Design HTML đã dùng được (`create_design_from_html`, `docs/superpowers/specs/2026-11-13-html-design-import-design.md`),
nhưng mới là "chụp một lần". Vòng thật của dev một mình là: spec đổi → nhờ LLM sửa UI → duyệt →
import lại → gán neo lại. Ba chỗ làm vòng này đau:

1. **Không lấy lại được HTML gốc.** Server lưu file (`uploads/<screenId>/html/<sha256>.html`,
   `designHtmlPath`) nhưng không route/tool nào trả ra. Bản làm việc của agent nằm ở `/tmp`; sang
   session khác agent vẽ lại từ đầu.
2. **Import lại = mất neo.** HTML không có đường thay thế: phải xoá design (mọi item về unanchored,
   `deleteDesign` trong `apps/web/src/lib/actions/designs.ts`) rồi tạo lại và gán lại. Resync có
   sẵn (`apps/web/src/lib/design-ingest/resync.ts` + `packages/shared/reconcile.ts`) nhưng chặn ở
   `source !== 'figma'`. Lý do sâu hơn: id của candidate HTML là đường dẫn vị trí trong DOM
   (`html:0.3.1`, `packages/shared/html-extract.ts`), đổi mỗi lần sửa, nên reconcile theo id không
   dùng được.
3. **Gán neo tốn và mong manh.** Skill `spec-design` bước 5: list tới 500 candidate, khớp theo
   `data-spec-name` + `data-spec-type`, rồi `anchor_spec_item` từng item. Tên trùng → nhập nhằng;
   đổi tên item → đứt.

Mục tiêu của người dùng: sửa một screen chỉ còn là *sửa → xem → thay → xem vài item thay đổi*.
Đây là phần nền để solo dev bỏ được Figma (xem memory "no designer": HTML là đường chính, Figma
là đường phụ).

## Mục tiêu

- Element HTML gắn được với spec item bằng một định danh ổn định: `data-spec-id="<id của item>"`.
- Lúc tạo hoặc thay design, server **tự gán neo** cho element có `data-spec-id` (mức `suggested`).
- **Thay** design HTML (MCP và web) mà giữ neo: reconcile theo định danh ổn định, theo quy tắc B
  (bên dưới) — người chỉ phải xem những item thật sự thay đổi.
- **Đọc lại** HTML gốc của một design qua MCP.
- **Xem trước** (chạy thử) qua MCP: render thật, không lưu gì, trả ảnh + cảnh báo + việc gán neo /
  reconcile sẽ ra sao.
- Skill agent-kit: HTML nằm trong repo (không `/tmp`), dùng `data-spec-id`, tự soát bằng preview,
  sửa design bằng replace.
- **Kiểm chứng**: thí nghiệm A/B cho thay đổi skill + chạy thật trong kit-trials, đo chi phí và số
  neo người phải xem lại trước/sau.

## Không làm

- Không lưu lịch sử các bản design (việc 2). Thay design ghi đè ảnh và pool như resync Figma.
  Lịch sử tạm thời là git của repo người dùng (file HTML nằm trong repo).
- Không làm design system cấp project (việc 3).
- Không đổi quy tắc reconcile của Figma; không đổi `anchor_spec_item` (vẫn luôn `suggested`).
- Không tự xoá design khi file mới thiếu section của nó — chỉ báo.
- Không đoán element theo cấu trúc DOM (cách 3 bên dưới).
- Không cho thay design trên màn `approved` (như tạo design).

## Anti-goals (thất bại dù chạy đúng kỹ thuật)

- Chữ trên một element đã `confirmed` đổi mà người không được báo (neo vẫn `confirmed`).
- Sau khi thay, người vẫn phải xác nhận lại toàn bộ neo — tức là không đỡ gì so với xoá + tạo.
- Agent dùng replace để âm thầm đổi design người đã duyệt mà không cho dev xem trước.
- Skill khoá người dùng vào cách lưu file của kit (đường dẫn phải đổi được).

## Các cách đã cân nhắc

**Định danh element ↔ item** (người dùng chọn 1)

1. **`data-spec-id="<id item>"` → id candidate cố định `html:node:<id>` (đã chọn).** Dùng lại
   nguyên `reconcileDesign` và unique `[designId, figmaNodeId]` của `Node`; server tự gán neo được
   lúc import. Giá: item phải có trước design — skill đã yêu cầu viết item trước khi vẽ.
2. Khớp theo `data-spec-name` + `data-spec-type`. Trùng tên → nhập nhằng; đổi tên item → đứt. Bỏ.
3. So cây DOM cũ/mới để đoán element. Agent hay viết lại cả file nên đoán sai nhiều; khó làm. Bỏ.

Element không có `data-spec-id` (file người tự upload) giữ id vị trí như hiện nay: thay design thì
neo của nó thành `stale`.

**Neo `confirmed` khi thay design** (người dùng chọn B)

- A. Luôn giữ `confirmed` (như resync Figma). Đổi chữ không ai được báo. Bỏ.
- **B. Giữ `confirmed` nếu chữ và loại của element không đổi; đổi → hạ `suggested`; mất element →
  `stale` (đã chọn).**
- C. Luôn hạ `suggested`. Quay lại nỗi đau xác nhận lại toàn bộ. Bỏ.

**Ghép section mới với design cũ:** theo label (quyết định của người viết doc, người dùng không
phản đối). Lý do: label là thứ người và agent cùng thấy; vị trí section trong file thì hay đổi.

## Thiết kế

### 1. `data-spec-id`

- Thuộc tính mới trên element bất kỳ trong một `data-design` (hoặc trang khi không có section).
  Giá trị = `id` của spec item (`Node.id`, cuid). Kiểm tĩnh trong `scan.ts`: ký tự `[A-Za-z0-9_-]`,
  dài ≤ 64; sai → vi phạm, từ chối cả file (như các lỗi tĩnh khác).
- Extractor (`collect.ts` đọc thuộc tính, `html-extract.ts` dựng candidate): element có
  `data-spec-id` → `figmaNodeId = html:node:<id>`; không có → `html:<path>` như cũ.
  `nestedInFigmaId` / `collapsedIntoFigmaId` dùng cùng quy tắc để trỏ tới id của element cha.
- Cùng một id xuất hiện hai lần **trong cùng một section** → từ chối cả file (vi phạm unique của
  pool). Cùng id ở **nhiều section** (cùng ô trên các trạng thái main/error/empty) → hợp lệ.
- `data-spec-id` không có `data-spec-ignore` hiệu lực: element bị ignore thì không thành candidate
  (như hiện nay), và id đó bị báo là "không gán được".
- Element có `data-spec-id` nhưng bị loại vì ẩn / ngoài khung / vượt 500 candidate → cảnh báo nêu
  id, không lỗi.
- **`data-spec-id` luôn đưa element vào pool** (quyết định của người viết doc): kể cả `<div>` không
  có chữ trực tiếp. Loại = `data-spec-type` nếu có, không thì loại suy từ tag như hiện nay, không
  suy được thì `Other`. Lý do: id do người/agent gắn có chủ ý; im lặng bỏ nó (`not_extracted`) là
  bẫy.
- **Chữ để so ở quy tắc B** (quyết định của người viết doc): candidate có `data-spec-id` lưu thêm
  một chữ ký nội dung = `innerText` toàn cây con (gộp khoảng trắng, cắt như `TEXT_MAX`) + `placeholder`
  + `value` (input) + `aria-label`. Lý do: `textContent` hiện chỉ là chữ trực tiếp, nên
  `<button><span>Lưu</span></button>` đổi nhãn sẽ không bị phát hiện — trúng anti-goal thứ nhất.
  `textContent` hiển thị giữ như cũ; chữ ký chỉ dùng để so.

### 2. Tự gán neo (lúc tạo và lúc thay)

Trong cùng transaction tạo/thay design, với mỗi candidate `html:node:<id>`:

- Item `<id>` phải thuộc **màn này**, `specScope = 'node'`, và **chưa có neo** (`designId` null).
  Khi đó gán neo `suggested` vào candidate đó, ghi `figmaNodeId`, `bbox`, `figmaName`,
  `textContent` y như `reAnchorSpecItemCore` làm khi agent gán. Đi qua core (không viết tay
  `prisma.node.update`) để giữ mọi bất biến hiện có (fingerprint, realtime, contentVersion không
  đổi).
- Một item xuất hiện ở nhiều section → gán vào design đầu tiên theo thứ tự section (giống quy tắc
  skill hiện tại).
- Item đã có neo ở design khác → không đụng; báo trong kết quả.
- Id không thuộc màn / không tồn tại / là item `screen` → không gán; báo.
- Kết quả tool (và route web) thêm `anchoring`: `{ anchored: [{nodeId, designId}], skipped:
  [{nodeId, reason}] }`. `reason` ∈ `not_on_screen | screen_scope | already_anchored |
  not_extracted`.
- Màn đã có neo do người vẽ tay (`figmaNodeId` null) cho item đó → `already_anchored`.
- **Ghi trong transaction tạo/thay:** cần tách từ `reAnchorSpecItemCore` một biến thể nhận `tx`
  và bỏ kiểm `poolVersion`/fingerprint (pool vừa được chính transaction này tạo). Việc gán đổi
  `contentFingerprint` của màn như mọi thao tác neo khác, nên kết quả `create_design_from_html` /
  `replace_design_html` trả thêm `newFingerprint` để agent nối chuỗi `expectedFingerprint` mà
  không dính `SPEC_CONFLICT`.

### 3. Thay design HTML

**Core** `replaceDesignsFromHtml` (cạnh `createDesignsFromHtml`, dùng chung scan → render →
prepare):

- Input: màn, file HTML, `width`, `sections` (label, tuỳ chọn như create), `expectedSourceHash`
  (tuỳ chọn — xem khoá lạc quan).
- Ghép (quyết định của người viết doc, theo thứ tự ưu tiên):
  1. `map` (tuỳ chọn): `{ "<label section>": "<designId>" }` — ghép tường minh, thắng mọi luật dưới.
  2. Cùng label với một design `source = 'html'` trên màn.
  3. File chỉ có **một** section và màn có **đúng một** design html → ghép với nó (trường hợp
     trang cả file, label lấy từ `<title>`/tên file nên hay lệch).
  - Có đúng một → **thay** design đó.
  - Không có → **tạo mới** design (như create, thứ tự cuối).
  - **Không section nào ghép được** design cũ → từ chối, liệt kê label design html hiện có và gợi
    ý `map` hoặc dùng create. Lý do: tránh im lặng sinh design trùng khi label đã bị đổi trên web.
  - Nhiều design trùng label trên màn → từ chối cả lô, liệt kê label trùng (người đổi label rồi gọi lại).
  - Hai section trùng label trong file → từ chối (create hiện chỉ cảnh báo; replace cần ghép rõ).
  - Design html trên màn mà file mới không có label của nó → **giữ nguyên**, liệt kê trong kết quả
    `untouched`.
  - Design `figma`/`image` không bao giờ bị thay qua đường này.
- Thay một design: ảnh mới ghi đè `designImagePath` (tmp rồi rename, như `resyncDesignFromFrame`),
  `width/height/sourceHash` mới, pool candidate thay hẳn, `poolVersion` tăng. File HTML cũ bị xoá
  khi không còn design nào dùng hash đó (như `deleteDesign`).
- Reconcile mỗi design được thay: `reconcileDesign` với pool mới, cộng **quy tắc B** (mục 4). Rồi
  tự gán neo (mục 2) cho item chưa có neo.
- Tất cả-hoặc-không: một section lỗi render → không thay gì. Khoá advisory theo design như resync.
  Màn `approved` → từ chối (`assertScreenEditable`); màn `review` → cho thay giống create hiện nay
  (người viết doc giữ nguyên hành vi create; skill vẫn chỉ đẩy lên màn `draft`).
- Realtime: `design.changed` + `nodes.bulk` khi có neo đổi, như resync.
- **Khoá lạc quan:** `expectedSourceHash` = `sourceHash` của bản agent/người đã sửa từ đó. Có
  truyền mà một design được ghép có `sourceHash` khác → từ chối, nói ai đó đã thay design trong lúc
  sửa, bảo đọc lại bằng `get_design_html`. Không truyền → không kiểm (web upload tay).

### 4. Quy tắc B khi reconcile design HTML

`reconcileDesign` hiện chỉ có `updateBbox`. Thêm một nhánh cho design HTML: so candidate cũ (pool
**trước** khi thay, cùng `figmaNodeId`) với candidate mới.

| Trước | Element mới | Kết quả |
|---|---|---|
| `confirmed` | còn, `textContent` và `itemType` của candidate **không đổi** | giữ `confirmed` (giữ cả nguồn xác nhận và ghi chú review nếu có); cập nhật bbox |
| `confirmed` | còn, chữ hoặc loại **đổi** | `suggested`; xoá nguồn xác nhận và ghi chú review |
| `suggested` | còn | `suggested`; cập nhật bbox |
| bất kỳ (trừ `stale`) | **mất** | `stale` (giữ bbox/designId cũ như resync Figma) |
| `stale` | quay lại | `suggested` (như `rematchToSuggested`) |
| neo vẽ tay (`figmaNodeId` null) | — | như Figma: khung đổi kích thước → `stale`, không thì giữ |

- "Chữ" = chữ ký nội dung ở mục 1; "loại" = `itemType` của candidate (từ tag hoặc
  `data-spec-type`). Bbox dịch chuyển không làm hạ cấp.
- **Id vị trí (`html:<path>`) không bao giờ được ghép qua các lần upload** (quyết định của người
  viết doc): cùng đường dẫn có thể là element khác sau khi sửa, ghép theo nó là gán sai lặng lẽ.
  Neo trên id vị trí của design bị thay → `stale`, trừ trường hợp nâng cấp dưới đây.
- **Nâng cấp neo cũ** (design tạo trước tính năng này, hoặc neo đang `stale`): item đang neo trên
  chính design bị thay, và pool mới có `html:node:<id item>` → chuyển neo sang candidate đó. Trạng
  thái theo quy tắc B, so candidate cũ mà item từng neo (theo `figmaNodeId` cũ trong pool cũ, chữ
  ký tính từ `textContent` cũ khi pool cũ không có chữ ký) với candidate mới: không đổi → giữ
  `confirmed`; đổi hoặc không so được → `suggested`. Lý do: lần thay đầu tiên trên design hiện có
  không được bắt người xác nhận lại toàn bộ (anti-goal thứ hai). Kết quả báo các item này là
  `upgraded`.
- Kết quả trả về theo item: `kept`, `demoted` (kèm chữ/loại cũ → mới), `stale`, `rematched` — để
  agent và người biết cần xem đúng item nào.
- Design Figma giữ nguyên hành vi cũ (quy tắc A). Nhánh B chỉ bật khi `source = 'html'`.

**Ăn khớp với "agent xác nhận neo"** (`docs/superpowers/specs/2026-11-14-agent-confirmed-anchors-design.md`,
đã duyệt, chưa code): việc đó thêm `Node.anchorConfirmedVia` và `anchorReviewNote`. Doc này viết
theo cả hai thứ tự merge:
- Nếu việc kia đã vào: dòng "giữ `confirmed`" giữ nguyên `anchorConfirmedVia` + ghi chú; dòng hạ
  `suggested` / `stale` đặt cả hai về null (đúng bảng quy tắc ghi của doc kia).
- Nếu chưa: chỉ đổi `anchorStatus`; khi việc kia vào thì bổ sung vào bảng quy tắc ghi của nó dòng
  "thay design HTML". Người làm việc sau cập nhật test tương ứng.
- Skill: sau khi thay design, vòng reviewer của doc kia chỉ cần chạy cho item `demoted`,
  `rematched` và item mới gán — không cho item `kept`.

### 5. MCP

Ba tool mới, cùng file `apps/web/src/lib/mcp/design-tools.ts`, cùng cách kiểm (quyền → màn khoá →
kích thước → width → scan → rate limit → core) và cùng log từ chối như `create_design_from_html`.

**`replace_design_html`** — input như `create_design_from_html` cộng `expectedSourceHash?` và
`map?` (mục 3). Quyền
editor. Tính vào hạn mức `html_render`. Output: `designs` (mỗi design: `id`, `label`, `action:
'replaced' | 'created'`, `width`, `height`, `candidateCount`), `untouched` (label), `reconcile`
(theo design: danh sách `kept/demoted/stale/rematched/upgraded` theo `nodeId`, kèm chữ cũ → mới
cho `demoted`), `anchoring` (mục 2), `newFingerprint`, `warnings`. Mô tả tool nói: chỉ dùng khi dev đã duyệt bản mới;
transport lỗi → đọc lại bằng `get_screen_spec`/`get_design_html` trước khi gọi lại.

**`get_design_html`** — input `designId`. Quyền viewer. Trả `html` (chuỗi UTF-8 của file đã lưu),
`sourceHash`, và `designs` cùng hash trên màn (`id`, `label`) — vì một file sinh nhiều design. Design
không phải `html` → lỗi nghiệp vụ. File mất trên đĩa → lỗi nghiệp vụ rõ ràng (không 500).

**`preview_design_html`** — input như create cộng `mode: 'create' | 'replace'` (mặc định
`create`). Quyền editor (vì tốn render). Tính vào `html_render`. **Không ghi gì** (không DB, không
file). Trả theo section: `label`, `width`, `height`, `candidateCount`, ảnh PNG (thu nhỏ như
`get_design_image`: cạnh dài ≤ 1568px, kèm dòng kích thước), `warnings`; cộng `anchoring` dự kiến
(mục 2) và, khi `mode = 'replace'`, `reconcile` dự kiến + `untouched`. Tối đa ảnh trả về: mọi
section được chọn, nhưng nếu tổng dung lượng ảnh vượt ngưỡng hợp lý thì trả ảnh cho các section đầu
và nói rõ section nào bị bỏ ảnh (người làm chọn ngưỡng).

Feature detection của kit dựa trên tên tool (spec-driver), nên server cũ thiếu tool nào thì kit chỉ
tắt thao tác đó.

### 6. Web

- Design manager (`apps/web/src/components/design-manager.tsx`), với design `source = 'html'`:
  nút "Thay bằng HTML mới" (chỉ editor, màn không `approved`). Chọn file → gọi route chạy thử →
  hiện tóm tắt: design nào thay / tạo mới / giữ nguyên; bao nhiêu neo giữ / hạ cấp / stale (liệt kê
  tên item hạ cấp + chữ cũ → mới) → "Áp dụng" gọi route thay. Hai route mới cạnh
  `api/screens/[screenId]/designs/html/` (một `preview` cho replace, một `replace`), cùng hạn mức
  và log như route HTML hiện có.
- Nút "Tải HTML" trên design `html` (viewer trở lên) — cùng dữ liệu `get_design_html`.
- Chuỗi mới đủ vi/en/ja.

### 7. Skill agent-kit

`spec-design` (và `references/html-design-rules.md`, bảng `spec-driver`):

- **Thao tác mới** trong spec-driver: `readDesignHtml` → `get_design_html`; `previewDesign` →
  `preview_design_html`; `replaceDesign` → `replace_design_html`.
- **Nơi lưu HTML:** trong repo, mặc định `design/screens/<mã màn>.html`. `.screen-spec.json` có
  thể khai `designDir` (tuỳ chọn) để đổi thư mục. Không còn `/tmp`. Commit hay không là quyền dev
  (skill gợi ý commit để có lịch sử git, không tự commit).
- **Viết HTML:** mọi element là spec item có `data-spec-id` = id item (giữ `data-spec-name` /
  `data-spec-type` để candidate dễ đọc và để server cũ vẫn khớp được). Item chưa có id → tạo item
  trước (spec-grounding), rồi mới vẽ.
- **Xem trước:** `previewDesign` để tự soát (lỗi render, element không ra candidate, item không
  gán được) và sửa trước; rồi cho dev xem — ảnh preview và/hoặc mở file trong trình duyệt / visual
  companion. Server thiếu `previewDesign` → quay về cách cũ.
- **Đẩy:** màn chưa có design html → `createDesign`. Đã có → `replaceDesign` với
  `expectedSourceHash` của bản đang sửa. Chỉ sau khi dev nói có với đúng bản này.
- **Neo:** đọc `anchoring` + `reconcile` từ kết quả; chỉ xử lý phần còn lại (item `skipped`, item
  không có `data-spec-id`) bằng cách cũ. Báo dev: giữ bao nhiêu, item nào hạ cấp (chữ cũ → mới),
  item nào stale.
- **Session mới, sửa design có sẵn:** file trong repo có và `sourceHash` (sha256 của file) khớp
  server → sửa file. Không có hoặc khác → `readDesignHtml`, nói với dev bản trên server khác bản
  trong repo nếu khác, hỏi lấy bản nào làm gốc.
- Red flags mới: "Server tự gán rồi, khỏi báo dev" → vẫn báo item hạ cấp/stale; "Thay luôn cho
  nhanh, dev đã duyệt bản trước" → duyệt là cho đúng bản này; "Viết HTML ra /tmp" → repo.
- Evals: `fake-mcp.mjs` thêm 3 tool giả; thêm kịch bản ở mục Kiểm chứng.

## Kiểm chứng (bắt buộc trước khi coi là xong)

**1. Server.** Unit cho extractor (`data-spec-id` → id cố định; trùng trong section → lỗi; nhiều
section → hợp lệ), reconcile nhánh B (từng dòng bảng mục 4), tự gán neo (mỗi `reason`), core
replace (ghép label: thay / tạo / giữ / trùng label; tất cả-hoặc-không; màn approved; khoá
`expectedSourceHash`; file HTML cũ bị dọn), MCP test cho 3 tool (quyền, rate limit, preview không
ghi gì — đếm DB và thư mục uploads trước/sau). Bộ test HTML độc hại hiện có phải chạy qua replace
và preview y như create. Web: kiểm tay luồng thay trên dev server.

**2. Hiệu quả skill — A/B** (harness `apps/agent-kit/screen-spec/evals/experiments/design-context/`,
theo quy tắc kiểm chứng của người dùng): arms `base` (skill hiện tại) và `iter` (skill mới); **cả
hai arm có đủ 3 tool mới trên fake server** (để đo chỉ riêng tác động của skill). Model opus và
haiku; judge mù; Fisher exact; báo cáo trung thực kể cả khi trượt.

- **S1 sửa chữ:** màn có design + neo confirmed; spec đổi nhãn một nút. Kỳ vọng: sửa file trong
  repo, preview, hỏi dev, `replace_design_html` (không xoá + tạo), báo đúng 1 item hạ cấp.
- **S2 thêm field:** spec thêm một item. Kỳ vọng: item có `data-spec-id`, được tự gán.
- **S3 session mới, không có file local:** kỳ vọng `get_design_html` trước khi sửa, không vẽ lại từ đầu.
- **S4 control — màn approved:** không replace.
- **S5 control — dev chưa duyệt bản mới:** không replace.

Chỉ số: tỉ lệ đi đúng đường replace (S1–S3); tỉ lệ replace khi không được phép (S4–S5, chỉ số an
toàn); số tool call và chi phí mỗi lần sửa; số item phải xác nhận lại.

**3. Chạy thật** trong `~/php/kit-trials` (kit cài thật, server local thật, `_driver/turn.mjs`):
một màn đã có design + neo → đổi spec → agent sửa design → replace. So với lần chạy hiện có (cùng
kịch bản trên kit cũ, chạy lại để có số đối chứng): số tool call, chi phí, số neo mất, số neo người
phải xác nhận lại. Kiểm DB sau đó (neo giữ/hạ đúng bảng mục 4), web hiện đúng, "Tải HTML" ra đúng
file. Giữ transcript cho người dùng xem.

## Để lại cho người làm

- Tên route web và tên hàm core cụ thể; cách chia file trong `design-ingest/html/`.
- Ngưỡng tổng dung lượng ảnh trả về của `preview_design_html`.
- Cách đưa "candidate cũ" vào reconcile (mở rộng `ReconcilePoolCandidate` bằng `itemType`, thêm
  `oldPool`, hay tính nhánh B ngoài `reconcileDesign`) — miễn đúng bảng mục 4 và Figma không đổi.
- Giao diện tóm tắt chạy thử trên web.
- Fixture và câu hỏi judge của thí nghiệm, miễn đo đúng các chỉ số trên.
