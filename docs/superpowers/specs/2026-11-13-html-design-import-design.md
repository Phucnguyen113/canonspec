# Thiết kế từ file HTML

Ngày: 2026-11-13 · Trạng thái: đã duyệt design doc

## Bối cảnh

Hiện tại mọi **thiết kế** (`Design`) đều đến từ Figma (REST import hoặc plugin). Muốn có thiết kế
thì cần designer và seat Figma. Một dự án chỉ có một dev sẽ kẹt ngay ở bước đầu: không có thiết
kế thì không gắn neo được mục spec nào.

Mục tiêu dài hạn: X-Frame-Spec sẽ open source, để cộng đồng build sản phẩm đúng quy trình
(superpowers) với spec + thiết kế đi kèm, **không cần designer hay Figma**. Thiết kế từ HTML là
đường chính cho mục tiêu đó.

Agent sinh HTML giao diện khá tốt. Tính năng này cho phép dùng **một file HTML** làm nguồn thiết
kế: server render file bằng Chromium không giao diện, chụp thành PNG và đọc DOM ra danh sách gợi ý
(như `FigmaCandidate`). Từ đó trở đi thiết kế chạy y như thiết kế lấy từ Figma: gắn neo, viewer,
bản xuất, MCP `get_design_image`.

Lõi dữ liệu đã sẵn sàng: `Design` chỉ cần PNG + `width`/`height`; `figmaFileKey`/`figmaNodeId` cho
phép null (comment ở `schema.prisma` đã dự trù "manual-upload"); chế độ kéo khung tự do để gắn neo
đã có (`authoring-board.tsx`).

## Phạm vi đã chốt

- Người dùng upload **một file `.html`** trên web, hoặc agent gửi HTML qua **tool MCP**
  `create_design_from_html`. Cả hai đi qua cùng một lõi xử lý.
- **Một file nhiều thiết kế**: mỗi phần tử `[data-design="Nhãn"]` thành một thiết kế. File không
  có `data-design` nào → cả trang là một thiết kế.
- Render **trên server bằng Playwright + Chromium**, Chromium chạy trong **một container riêng**
  (renderer), không chạy trên host của app (không render ở trình duyệt người dùng).
- Danh sách gợi ý lấy từ DOM, lưu vào bảng candidate hiện có để picker click-chọn dùng lại nguyên.
- Kèm một đường **upload PNG/JPEG thường** (không gợi ý, gắn neo bằng kéo khung) -- chi phí thấp,
  dùng được cho mọi nguồn thiết kế khác.
- **Bảo mật là điều kiện xong**: nhiều lớp độc lập, lớp nào thấy file đáng ngờ thì **dừng cả lượt,
  không tạo gì** (fail-closed). Một app bị lộ secret / sập / mất dữ liệu là app hỏng, dù tính năng
  có tốt đến đâu.
- HTML được phép tải tài nguyên từ một **allowlist CDN cố định** (mặc định: Tailwind CDN v3/v4,
  Google Fonts, jsDelivr, unpkg), cấu hình bằng biến môi trường. Trình duyệt không tự đi mạng:
  app tải hộ tài nguyên trong allowlist rồi trả vào trang (§4 lớp 2).

## Ngoài phạm vi

- Cập nhật thiết kế HTML từ file mới, cảnh báo lệch (drift), so sánh phiên bản.
- Hiển thị HTML sống trong viewer/bản xuất (luôn là PNG).
- Tải lại file HTML gốc qua giao diện (file được lưu nhưng không có route phục vụ).
- Tool MCP cho upload PNG thường.
- Đổi tên `FigmaSnapshot`/`FigmaCandidate` thành tên trung lập (nợ đặt tên, ghi nhận, để sau).
- Gỡ bỏ các tính năng Figma: **không gỡ**. Figma là luồng phụ cho team còn designer + Figma; solo
  dev dùng HTML. Hai nguồn tồn tại song song.
- Dockerize app, tài liệu triển khai, cấu hình reverse proxy: làm sau, riêng.

## Các hướng đã cân nhắc

| Hướng | Ưu | Nhược | Kết luận |
|---|---|---|---|
| A. Agent tự render ở máy dev (Playwright local), đẩy PNG + gợi ý qua MCP | Server không cần Chromium, không SSRF | Chỉ dùng được qua agent; người không phải dev không biết setup | Loại |
| B. Server render bằng Playwright + Chromium | Ai cũng dùng được (web + MCP), độ giống thật cao nhất, một lõi cho cả hai đường | Thêm một container Chromium; phải chặn SSRF/DoS nghiêm ngặt | **Chọn** |
| C. `html-to-image` trong trình duyệt người dùng | Không Chromium server, không SSRF | Độ giống thật kém (CORS, Safari); MCP không render được vì không có trình duyệt | Loại |

## 1. Định dạng file đầu vào

- Một file, UTF-8, đuôi `.html`/`.htm`, **≤ 5MB**.
- `[data-design="Nhãn"]`: mỗi phần tử là một thiết kế, nhãn lấy từ giá trị thuộc tính (cắt khoảng
  trắng; rỗng → "Thiết kế n"). **Tối đa 20** section/file.
- `[data-design]` lồng trong `[data-design]` khác → lỗi kiểm tra (từ chối, chỉ rõ section nào).
- Không có `[data-design]` nào → cả trang (`<body>`) là một thiết kế, nhãn = `<title>` hoặc tên
  file (MCP: `<title>` hoặc "HTML design").
- Khổ rộng viewport: chọn ở form (1440 mặc định, 390, hoặc nhập 320-2560). Một section có thể
  ghi đè bằng `data-width="390"`. Server gom section theo khổ rộng và render từng nhóm.
- Chú thích tuỳ chọn cho agent:
  - `data-spec-name="..."`: tên gợi ý (thay cho text tự đọc).
  - `data-spec-type="Button"`: loại item, phải thuộc `ITEM_TYPES`; giá trị lạ → bỏ qua + cảnh báo.
  - `data-spec-ignore`: bỏ phần tử và toàn bộ con khỏi danh sách gợi ý.
- Nhãn trùng nhau: cho phép (như Figma), có cảnh báo ở bước phân tích.

## 2. Luồng trên web

Trong khu quản lý thiết kế của màn (`design-manager.tsx`), nguồn thêm thiết kế có 3 lựa chọn:
**Figma** (như cũ) · **HTML** · **Ảnh**. Đường HTML hỗ trợ cả hai đích như Figma: thêm vào màn
đang mở, hoặc tạo màn mới (mã + tên) -- `CreateDesignTarget` đã có cả hai kiểu.

```
Thêm thiết kế   [Figma] [HTML] [Ảnh]
  File:  [ login.html ]   Khổ rộng: [1440 ▾]        [Phân tích]
  ─────────────────────────────────────────────
  Tìm thấy 3 thiết kế:
   ☑ Màn chính (1440)   ☑ Popup xác nhận (1440)   ☑ Lỗi đăng nhập (390)
   ⚠ 2 thiết kế trùng nhãn "Màn chính"
                                         [Tạo thiết kế]
```

0. Upload đi qua **route handler riêng** (`POST /api/screens/[screenId]/designs/html` và
   `.../designs/image`, cùng kiểu cho đích màn mới), không qua Server Action: `bodySizeLimit` của
   Server Action là toàn cục (mặc định 1MB), nới nó là nới cho mọi action. *(Quyết định của Claude.)*
1. **Phân tích** (không mở Chromium): kiểm tra kích thước, mã hoá, quét tĩnh bảo mật (§4 lớp 1),
   liệt kê section. File bị từ chối → hiện danh sách lý do kèm số dòng và cách sửa; không có nút
   Tạo.
2. **Tạo thiết kế**: upload lại file (server không giữ trạng thái giữa hai bước) + danh sách
   section đã tick. Server chạy lại toàn bộ kiểm tra (không tin kết quả bước 1), render, lưu.
   **Tất cả hoặc không**: một section lỗi thì không tạo thiết kế nào.
3. Thành công → danh sách thiết kế mới xuất hiện như sau import Figma, kèm số gợi ý mỗi thiết kế.
   Thiết kế có 0 gợi ý vẫn được tạo, kèm cảnh báo "gắn neo bằng kéo khung".

Mỗi thiết kế hiển thị nhãn nguồn nhỏ ("HTML" / "Ảnh") cạnh tên. Các nút chỉ có nghĩa với Figma
("Update from Figma", kiểm tra lệch) không hiện cho thiết kế không phải Figma.

## 3. Render và trích gợi ý

Một lượt render (một file, nhiều section):

1. Kết nối tới container renderer (§7), mở **một Chromium mới** cho lượt này (cờ khởi chạy ở §4
   lớp 2), context mới, không cookie/
   storage, `deviceScaleFactor: 2` (khớp `IMAGE_SCALE = 2` của Figma).
2. Với mỗi nhóm khổ rộng: đặt viewport, `page.setContent(html)` (origin `about:blank`, không
   bao giờ `file://` hay URL), chờ `load` + `document.fonts.ready` + tối đa 1 giây cho DOM ổn định.
3. Với mỗi section: `locator.screenshot()` ra PNG; chiều cao section > **8.000 CSS px** (=16.000px
   ở 2x -- quá ~16.384px thiết bị Chromium chụp không ổn định, và `sharp` giải mã ảnh 32.000px tốn
   ~650MB RAM) hoặc kích thước 0 → lỗi cả lượt, gợi ý chia thành nhiều section. *(Quyết định của
   Claude.)*
4. Trích gợi ý trong section, toạ độ đổi ra `BBoxPercent` theo hộp của section:
   - Lấy: `button`, `[role=button]`, `a[href]`→Link, `input` (theo `type`: checkbox→Checkbox,
     radio→Radio, date/datetime-local→Datepicker, còn lại→Textbox), `textarea`→Textbox,
     `select`→Dropdown, `img`→Image, `svg`→Icon, `[role=tab]`→Tab, `[role=switch]`→Switch,
     phần tử có text node trực tiếp không rỗng→Text. `data-spec-type` ghi đè.
   - Bỏ: không hiển thị (`display:none`, `visibility:hidden`, `opacity:0`, kích thước 0), nằm
     ngoài hộp section, trong `[data-spec-ignore]`.
   - `figmaName` = `data-spec-name` → `aria-label` → text (cắt 200 ký tự) → tên thẻ.
     `textContent` = text hiển thị (cắt 2.000 ký tự).
   - `figmaNodeId` = `html:` + đường dẫn chỉ số DOM tính từ section (vd `html:0.3.1`). Chỉ duy
     nhất trong một snapshot; không ổn định giữa các lần upload (không cần, vì không có update).
   - `nestedInFigmaId`: cùng quy tắc ≥85% chồng lấp như `packages/shared/extract.ts`
     (tái dùng `area`/`overlapRatio`). `zOrder` = thứ tự DOM; `badge` = thứ tự đọc
     (trên→dưới, trái→phải). Không gom nhóm lặp (collapse) ở đợt này.
   - Tối đa **500 gợi ý/thiết kế**; vượt → lấy 500 theo thứ tự đọc + cảnh báo.
5. Đóng Chromium (kể cả khi lỗi, kể cả khi quá giờ -- kill tiến trình).

PNG ra khỏi Chromium được `sharp` giải mã và encode lại thành PNG trước khi lưu; `width`/`height`
của `Design` là kích thước pixel thật của PNG đó.

## 4. Bảo mật -- các lớp độc lập, fail-closed

Nguyên tắc: **mỗi lớp tự đủ để chặn đường tấn công của nó**, không lớp nào dựa vào lớp trước đã
chạy. Bất kỳ lớp nào kích hoạt → huỷ cả lượt, không ghi gì vào DB/đĩa, trả lỗi có lý do, ghi log
(userId, projectId, screenId, lý do, nguồn web/MCP).

**Lớp 0 -- Cổng vào.** Quyền `editor` trên project (`authorize`/`mcpAuthorize`), màn chưa duyệt
(`assertScreenEditable`). Kiểm tra trước khi đọc nội dung file. Dung lượng ≤ 5MB, UTF-8 hợp lệ.
Giới hạn tần suất: **10 lượt render / 10 phút / người dùng**, **luôn chặn thật** -- không đi qua
`RATE_LIMIT_MODE` của `lib/rate-limit.ts` (mặc định `log`, chỉ ghi log). Đây là lớp chống DoS, không
được phụ thuộc cấu hình. *(Quyết định của Claude.)*

**Lớp 1 -- Quét tĩnh (trước khi render).** Parse HTML bằng parser chuẩn (đề xuất `parse5`), từ
chối nếu gặp bất kỳ điều nào dưới đây. Quét tĩnh là heuristic, có thể bị lách bằng làm rối mã --
vì vậy nó là một lớp, không phải bảo đảm; chấp nhận báo nhầm (file sạch bị từ chối) để đổi lấy an
toàn. Thông báo lỗi phải nói rõ cách sửa để agent tự sửa được.
- Thẻ cấm: `iframe`, `frame`, `frameset`, `object`, `embed`, `applet`, `portal`, `base`,
  `meta[http-equiv=refresh]`, `form[action]`, `link` có `rel` ngoài `stylesheet`/`preconnect`/`icon`.
- Mọi URL (thuộc tính `src`, `href`, `srcset`, `poster`, `action`, `formaction`, `data`,
  `background`, `xlink:href`; `url(...)` và `@import` trong `style`/`<style>`): chỉ cho `data:`,
  `#fragment`, hoặc `https://` tới host trong allowlist. Từ chối: `http:`, `file:`, `javascript:`,
  scheme lạ, IP literal (v4/v6), `localhost`, host không có dấu chấm, `.local`/`.internal`.
  URL tương đối: cảnh báo (sẽ không tải được), không từ chối.
- `<script src>` chỉ tới allowlist.
- Script inline và giá trị thuộc tính `on*`: từ chối nếu chứa `fetch`, `XMLHttpRequest`,
  `WebSocket`, `EventSource`, `RTCPeerConnection`, `sendBeacon`, `serviceWorker`, `Worker`,
  `importScripts`, `import(`, `eval`, `Function(`, `document.write`, `window.open`, `location`,
  `atob`, `fromCharCode`, chuỗi kiểu `\x`/`\u` dày đặc (dấu hiệu làm rối).
- Giới hạn cấu trúc: ≤ 20.000 phần tử, độ sâu ≤ 256.

**Lớp 2 -- Khoá trình duyệt.**
- **Chromium chỉ chạy trong container renderer** (§7), bằng user không phải root (`pwuser` của
  image Playwright). Container không mount mã nguồn, `.env` hay `uploads/` của app: nếu Chromium bị
  khai thác, kẻ tấn công kẹt trong container không có secret nào. Sandbox riêng của Chromium bên
  trong container là lớp cộng thêm (bật bằng seccomp profile Playwright khuyến nghị nếu được); lưu
  ý Playwright tự thêm `--no-sandbox` trừ khi truyền `chromiumSandbox: true`. **Không bao giờ chạy
  Chromium trực tiếp trên host của app.**
- **Trình duyệt không có mạng**: `--host-resolver-rules="MAP * ~NOTFOUND"` (không ngoại lệ). Mọi
  request đi qua `context.route`; request tới allowlist (HTTPS) được **app tải hộ** bằng Node
  (giới hạn 5MB/response, 5 giây, không theo redirect ra ngoài allowlist) rồi `route.fulfill` vào
  trang; còn lại abort + bẫy. Nhờ vậy dù lớp route bị lách, trình duyệt cũng không phân giải được
  tên miền nào.
- Tắt WebRTC rò IP/UDP (`--force-webrtc-ip-handling-policy=disable_non_proxied_udp`,
  `--webrtc-ip-handling-policy=disable_non_proxied_udp`); `serviceWorkers: 'block'`;
  `acceptDownloads: false`; không cấp permission nào.
- Chèn **CSP** vào đầu `<head>` trước khi `setContent`:
  `default-src 'none'; script-src 'unsafe-inline' <allowlist script>; style-src 'unsafe-inline'
  <allowlist style>; font-src data: <allowlist font>; img-src data: <allowlist img>;
  connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`.
  CSP của file (nếu có) vẫn được giữ -- trình duyệt áp cả hai, lấy giao.

**Lớp 3 -- Bẫy lúc chạy.** Tất cả dưới đây kích hoạt → huỷ lượt ngay:
- `context.route('**')`: request tới URL ngoài `data:`/`blob:`/allowlist (bị abort, và đánh dấu
  lượt là đáng ngờ). Lý do liệt kê URL bị chặn.
- ~~`context.routeWebSocket('**')`: mọi WebSocket.~~ **Đã bỏ (ruling R17):** `routeWebSocket` (như
  `exposeBinding`/`exposeFunction`) gắn binding `__playwright__binding__` của Playwright vào mọi
  frame, mà Playwright server trong renderer `JSON.parse` dữ liệu trang gửi lên ngoài mọi `try` --
  một lời gọi xấu từ trang làm sập renderer. Họ WebSocket vẫn bị chặn bởi: khoá constructor trong
  init script (`WebSocket`, `WebSocketStream`, `WebTransport` -- R18), CSP `connect-src 'none'`
  (vi phạm bắt qua CDP Log), và trình duyệt không có mạng (không DNS, proxy chết; sau này thêm chặn
  egress ở lớp 7).
- **Bẫy trong trang (tripwire-script.ts):** init script khoá `window.open`, `WebSocket`,
  `WebSocketStream`, `WebTransport`, `EventSource`, `RTCPeerConnection`,
  `serviceWorker.register` thành bẫy. Nó báo về qua một **raw CDP binding** (`Runtime.addBinding`)
  đặt tên ngẫu nhiên, kèm secret riêng từng trang -- không phải binding của Playwright, nên trang
  không gọi tới Playwright server được; trang tự gọi kênh đó (sai secret) cũng là bẫy. Trang mà
  script không trả về `TRIPWIRE_INSTALLED` thì không được thu thập/chụp (fail-closed).
- Vi phạm CSP: request bị CSP chặn **không** tới `context.route`, nên phải bắt riêng. Nguồn chính:
  CDP session `Log.enable` + `Log.entryAdded` (phía trình duyệt, JS trong trang không giả/che được).
  Nguồn phụ: init script nghe sự kiện DOM `securitypolicyviolation`, báo qua raw CDP binding ở
  trên (không dùng `exposeBinding`, xem R17). Builder phải
  kiểm chứng nguồn chính bắt được vi phạm CSP trên Chromium bản đang dùng.
- `popup`, `download`, main frame điều hướng sau `setContent`, frame con bất kỳ.

**Lớp 4 -- Giới hạn tài nguyên.**
- Tổng thời gian một lượt **20 giây**; quá → kill tiến trình Chromium, lỗi "quá thời gian".
- Một lượt render tại một thời điểm trên toàn server; hàng đợi tối đa 3; đầy → "server đang bận,
  thử lại sau".
- `--js-flags=--max-old-space-size=256`; giới hạn chiều cao, số section, số gợi ý như §1, §3.

**Lớp 5 -- Kiểm tra đầu ra.** Dữ liệu trích từ trang là **không tin cậy** (JS trong trang có thể
sửa `getBoundingClientRect`, v.v.): validate bằng zod (bbox là số hữu hạn trong [-1, 2], chuỗi đã
cắt độ dài, `itemType` thuộc `ITEM_TYPES`, số lượng trong giới hạn). PNG được `sharp` giải mã và
encode lại (§3).

**Lớp 6 -- Lưu và phục vụ.** HTML gốc không bao giờ được trả về với `text/html` từ origin của app
(không có route phục vụ nó ở đợt này). Người xem chỉ nhận PNG qua route background hiện có.

**Lớp 7 -- Mạng của container.** Container renderer **không được tự mở kết nối ra ngoài** -- nó
không cần, vì app tải hộ tài nguyên CDN (lớp 2). Trong `docker-compose.yml` dev hiện tại, renderer
publish cổng trên `127.0.0.1`; chặn hẳn egress (mạng `internal`) là yêu cầu cho đợt dockerize sau,
khi app cũng vào Docker và hai bên chung một mạng nội bộ. Ghi chú cho người vận hành trên cloud:
bật IMDSv2 là lớp cộng thêm, không bắt buộc. Cập nhật image Playwright định kỳ (lỗ hổng Chromium).

**Bộ test bảo mật -- điều kiện xong.** Mỗi đường tấn công có một file HTML độc hại mẫu trong
`tests/fixtures/html-malicious/`: iframe IMDS, `<img src="http://127.0.0.1:...">`, `fetch`
localhost, `fetch` làm rối (`window['fe'+'tch']`), WebSocket, `file://`, `meta refresh`, `<base>`,
vòng lặp vô hạn, trang cao vô tận, service worker, WebRTC, popup. Mỗi file phải bị từ chối:
1. với pipeline đầy đủ; **và**
2. với lớp 1 tắt (cờ chỉ dùng trong test) -- chứng minh các lớp trình duyệt tự chặn được, không
   dựa vào quét tĩnh.

Không lượt nào trong test được tạo `Design`, file trên đĩa, hay gửi request ra ngoài allowlist.

## 5. Dữ liệu

```prisma
model Design {
  // ... như cũ
  source     String  @default("figma") // 'figma' | 'html' | 'image'
  sourceHash String? // sha256 của file HTML gốc; null với figma/image
}

model FigmaSnapshot {
  // ... như cũ, hai cột dưới thành nullable cho source='html'
  fileKey     String?
  frameNodeId String?
}
```

- Thiết kế HTML có một `FigmaSnapshot` (fileKey/frameNodeId null, hash null) để chứa các
  `FigmaCandidate` -- picker, Excel auto-match và mọi chỗ đọc gợi ý dùng lại nguyên.
- Thiết kế ảnh không có snapshot.
- `source` là tín hiệu duy nhất để biết tính năng Figma có áp dụng hay không. **Mọi đường chỉ dành
  cho Figma phải lọc `source = 'figma'`**: drift check, resync, plugin sync/preview, "Update from
  Figma", và bất kỳ chỗ nào đọc `figmaSnapshot.fileKey`. Hiện có ~19 file (ngoài `src/generated`) đọc
  `figmaSnapshot`, cộng vài file đọc `Design.figmaFileKey` (vd `api/plugin/files/[fileKey]/designs`)
  -- builder grep cả hai và rà hết. Đặc biệt
  `design-manager.tsx` đang suy "có thể diff" từ việc có snapshot; phải đổi sang `source`.
- Migration: cột mới có default `'figma'` nên mọi thiết kế cũ đúng ngay, không cần backfill.
- Ingest Figma (`prepareFrame`) từ chối frame 0 gợi ý; HTML cho phép 0 gợi ý -- phần lưu dùng chung
  không được kế thừa phép từ chối đó.
- File HTML gốc lưu **một lần theo nội dung**: `uploads/<screenId>/html/<sha256>.html`. Xoá
  thiết kế → nếu không còn thiết kế nào trên màn trỏ tới hash đó thì xoá file. Bản sao lưu instance đã
  duyệt cả cây `uploads/` (`lib/instance-backup/images.ts`) nên tự mang theo các file này.
- Ghi đĩa trước transaction, xoá nếu transaction lỗi -- giữ đúng thứ tự như
  `design-ingest/create.ts`.

## 6. Lõi xử lý và các cửa vào

- Lõi mới trong `lib/design-ingest/` (vd `html/`): `analyzeHtml(html)` (lớp 0-1, liệt kê section,
  không Chromium) và `createDesignsFromHtml({ target, html, width, sections, fileName })`
  (chạy lại mọi kiểm tra → render → validate → lưu trong một transaction).
  `createDesignFromFrame` được tách để phần lưu `Design` + snapshot + candidate dùng chung.
- **Web**: route handler (§2 bước 0) cho phân tích và tạo, nhận `multipart/form-data`.
- **MCP**: cùng giới hạn 5MB như web. Reverse proxy phía trước (nếu có) phải cho body đủ lớn -- việc
  của đợt dockerize.
- **MCP** `create_design_from_html`: input `{ screenId, html (≤5MB), width?, sections?: string[] }`
  (`sections` = danh sách nhãn muốn tạo, mặc định tất cả); chỉ đích màn đã có; quyền `editor`.
  Trả `{ designs: [{ id, label, width, height, candidateCount }], warnings }`. Bị từ chối →
  `businessError` liệt kê lý do và cách sửa. Mô tả tool phải hướng dẫn agent: dùng
  `data-design`, chỉ dùng CDN trong allowlist (liệt kê), không `fetch`/iframe.
- **Upload ảnh** (web): PNG/JPEG ≤ 10MB, cạnh dài ≤ 16.384px, `sharp` giải mã và encode lại PNG,
  `source='image'`, không snapshot. Đích như HTML.

## 7. Container renderer

- Thêm service `renderer` vào `docker-compose.yml` (cạnh `postgres`): image Playwright chính thức
  (`mcr.microsoft.com/playwright:v<x.y.z>-noble`), **cùng phiên bản chính xác** với
  `playwright-core` trong `apps/web` (client và server Playwright phải khớp phiên bản). Publish cổng
  trên `127.0.0.1` (vd `127.0.0.1:3100`), không mount gì của app.
- Trong container chạy một script nhỏ (thư mục mới, vd `apps/renderer/`) mở Playwright server với
  cờ khởi chạy ở §4 lớp 2. App dùng `chromium.connect(RENDERER_WS_URL)`. Yêu cầu: **mỗi lượt render
  một trình duyệt mới** (hoặc tối thiểu một context mới, nếu builder chứng minh được cờ khởi chạy và
  cô lập vẫn giữ); quá giờ → app đóng kết nối và phía server phải đóng trình duyệt của kết nối đó.
- `apps/web` thêm `playwright-core` làm dependency chạy thật (Next 16 đã tự coi nó và `sharp` là
  server external). Đọc `node_modules/next/dist/docs/` trước khi viết route handler -- bản Next này
  có thay đổi API.
- Biến môi trường của app: `RENDERER_WS_URL`, `HTML_DESIGN_ALLOWED_HOSTS` (mặc định
  `cdn.tailwindcss.com,fonts.googleapis.com,fonts.gstatic.com,cdn.jsdelivr.net,unpkg.com`),
  `HTML_DESIGN_RENDER_TIMEOUT_MS` (mặc định 20000).
- Renderer không chạy / không kết nối được → đường HTML trả lỗi rõ ("trình render chưa chạy"), phần
  còn lại của app (kể cả upload ảnh) không ảnh hưởng.
- Test render và bộ test bảo mật chạy với container renderer thật (`docker compose up renderer`);
  README hướng dẫn bước này.
- Chuỗi giao diện thêm vào `messages/` cho mọi ngôn ngữ giao diện hiện có.

## Để builder quyết

- Thư viện parser cho lớp 1 (đề xuất `parse5`) và cách tính số dòng trong thông báo lỗi.
- Cách hiện thực hàng đợi render (trong tiến trình là đủ; app chạy một tiến trình).
- Cơ chế cụ thể để mở Playwright server trong container (`launchServer` hay `run-server`) miễn
  đạt yêu cầu ở §7.
- Bố cục chi tiết của form HTML/Ảnh, miễn theo `docs/design-system.md`.
- Heuristic "phần tử có text trực tiếp" chi tiết (vd bỏ `<span>` chỉ chứa khoảng trắng).
