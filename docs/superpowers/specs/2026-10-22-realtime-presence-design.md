# Realtime: hiện diện và cập nhật trực tiếp (sub-project A)

Ngày: 2026-10-22 · Trạng thái: đã duyệt thiết kế, chờ review spec

## Bối cảnh

Team review và soạn spec trên cùng một màn, nhưng app chưa có realtime: ghi xong chỉ
`revalidatePath`, người khác phải tải lại mới thấy. Không biết ai đang mở màn nào, ai đang sửa
item nào. Tệ hơn, **lưu spec từ UI không kiểm tra xung đột** (`spec-detail-core.ts:47`: "every UI
call skips the fingerprint gate") — hai người sửa cùng item thì người lưu sau âm thầm ghi đè.
Realtime làm việc song song phổ biến hơn, nên chặn ghi đè là một phần của thiết kế này.

Mục tiêu dài hạn "review như Figma" được tách làm hai sub-project:

- **A (spec này):** hạ tầng realtime, hiện diện (presence), cập nhật trực tiếp, chặn ghi đè.
- **B (spec sau):** phiên review — comment ghim vào điểm trên ảnh, theo dõi người trình bày, con
  trỏ trực tiếp. Dùng lại đường truyền của A.

## Đã chốt

- Phục vụ cả họp review đồng bộ lẫn làm việc song song.
- Dùng WebSocket: thêm một tiến trình chạy cạnh app và sửa nginx dùng chung.
- Presence hiện **trong màn** và **ngoài trang project** (danh sách màn).
- Thay đổi do **agent qua MCP** được phát như người sửa (cập nhật + toast).
- Hai người cùng sửa một item: **cảnh báo + chặn ghi đè** (không khoá).

## Ngoài phạm vi

- Con trỏ trực tiếp, theo dõi người trình bày, comment ghim trên ảnh (sub-project B).
- Cùng gõ một đoạn (CRDT/Yjs).
- Chạy nhiều instance (presence trong bộ nhớ; sau này chuyển Redis).
- Realtime trong viewer (`/view`) và bản xuất HTML.
- Kiểm tra xung đột cho các form khác ngoài nội dung mục spec (section, design, flow…).

## 1. Kiến trúc

```
Trình duyệt ──WS {basePath}/realtime──▶ nginx ──▶ screen-spec-realtime (systemd, 127.0.0.1:REALTIME_PORT)
                                                     │  xác thực cookie session (bảng Session)
                                                     │  phân quyền xem project (lib/project-access)
                                                     │  presence trong bộ nhớ
                                                     └─ LISTEN screen_events ◀── pg_notify trong transaction ── app Next.js
```

### Server realtime

- Entry `apps/web/realtime/server.ts`, thư viện `ws`, chạy bằng `node` sau khi build
  (`tsx` khi dev). Nằm trong `apps/web` để dùng lại Prisma client và `project-access`.
- Một kết nối `pg` riêng `LISTEN screen_events`; tự kết nối lại khi mất, và khi kết nối lại thì
  phát cho mọi phòng một sự kiện `resync` để client tự `router.refresh()`.
- `GET /healthz` → 200 khi đang `LISTEN`. `SIGTERM` → đóng các socket với mã 1001 rồi thoát.

### Phòng và thông điệp

Phòng: `screen:<screenDbId>` và `project:<projectId>`.

Client → server (JSON, ≤ 2 KB):

```ts
{ t: 'join', room: `screen:${id}` | `project:${id}` }
{ t: 'leave', room }
{ t: 'presence', room, state: { tab: 'board' | 'ac'; selectedNodeId: string | null; editingNodeId: string | null } } // chỉ phòng screen
{ t: 'ping' }                                                // heartbeat ~15 s
```

Server → client:

```ts
{ t: 'presence', room, members: PresenceMember[] }          // toàn bộ danh sách, đã gộp
{ t: 'event', room, event: ScreenEvent }
{ t: 'resync' }
{ t: 'error', code: 'forbidden' | 'bad_message' | 'rate_limited' }

type PresenceMember = {
  connectionId: string; userId: string; name: string; image: string | null; color: string;
  state?: { tab; selectedNodeId; editingNodeId }              // chỉ có ở phòng screen
};
// phòng project: members gom theo màn → { screens: Record<screenDbId, PresenceMember[]> }
```

- Presence chỉ trong bộ nhớ. Không thấy `ping`/tin nào trong 45 s → coi như rời. Server khởi
  động lại → presence trống, client tự kết nối lại và gửi lại `join` + `presence`.
- Phòng project nhận tóm tắt "ai ở màn nào" từ các phòng screen cùng project (không cần client
  gửi riêng).
- Một user mở nhiều tab = nhiều `connectionId`; UI gộp theo `userId` khi vẽ avatar.

### Sự kiện thay đổi

```ts
type ScreenEvent = {
  projectId: string;
  screenId: string | null;               // null = thay đổi cấp project (vd. màn mới)
  kind: 'node.updated' | 'node.created' | 'node.deleted' | 'nodes.bulk'
      | 'comment.changed' | 'review.changed' | 'design.changed' | 'section.changed'
      | 'ac.changed' | 'fixture.changed' | 'screen.changed';
  nodeIds?: string[];                    // tối đa 50; nhiều hơn → kind 'nodes.bulk', bỏ nodeIds
  actor: { userId: string; name: string; via: 'ui' | 'agent' };
};
```

- Helper `publishScreenEvent(tx, event)` chạy `SELECT pg_notify('screen_events', $1)` **trong
  transaction** của hàm ghi. Postgres chỉ gửi khi commit, nên rollback thì không phát. Postgres
  gộp các notify trùng nội dung trong một transaction.
- Payload không chứa nội dung spec; kiểm tra < 7900 byte, quá thì rút còn `kind: 'nodes.bulk'`.
- `via: 'agent'` khi hàm ghi được gọi từ MCP (các core đã phân biệt UI/MCP qua tham số; nơi nào
  chưa có thì thêm).
- Hàm ghi không chạy trong transaction (nếu có) gọi `publishScreenEvent(prisma, event)` sau khi
  ghi thành công.

### Chặn ghi đè nội dung mục spec

- Thêm `Node.contentVersion Int @default(0)`; tăng 1 trong cùng transaction ở mọi đường ghi nội
  dung mục spec (`saveSpecDetailCore`, tạo item, Excel re-import, khôi phục revision, đồng bộ spec
  dùng chung xuống các mục tiêu thụ, chuyển mã gõ tay thành tham chiếu).
- `saveSpecDetail` (UI) nhận `expectedContentVersion`; lệch → lỗi `SPEC_CONFLICT`, không ghi gì.
  MCP vẫn dùng fingerprint như hiện nay (không đổi hợp đồng agent).
- Form mở item ghi nhận `contentVersion` lúc mở; gửi kèm khi lưu.

### Client

- Hook `useRealtime()` trong một provider bọc trang authoring và trang project, nối
  `NEXT_PUBLIC_REALTIME_URL` (trống → tắt realtime, app chạy như cũ). Tự kết nối lại với backoff
  1 s → 30 s.
- Nhận `event`: gộp trong 300 ms rồi `router.refresh()` một lần; bỏ qua sự kiện của chính user
  hiện tại (mọi tab) cho phần toast, nhưng vẫn refresh nếu đến từ tab khác.
- Nhận `resync`: `router.refresh()`.
- Gửi `presence` khi đổi tab/chọn item/mở-đóng form; chống dội 150 ms.

## 2. Giao diện

**Trong màn (trang authoring):**

- **Thanh avatar** cạnh tiêu đề màn: người đang mở màn (trừ chính bạn), màu cố định theo
  `userId`, tối đa 5 + `+n`. Rê vào → tên, tab (Board/AC), item đang chọn.
- **Trên ảnh và danh sách item:** item người khác **chọn** → viền mảnh màu người đó + chấm avatar ở
  góc badge; item người khác **đang sửa** → viền đậm + nhãn "Lan đang sửa". Nhiều người → tối đa
  3 chấm + `+n`.
- **Panel spec của item đang mở:**
  - Người khác cũng đang sửa → dải vàng "Lan đang sửa mục này".
  - Người khác vừa lưu mục này → dải "Lan vừa lưu mục này" + nút **"Xem bản mới"**: tải nội dung
    mới, bản nháp của bạn chuyển vào một ô riêng để copy lại.
  - Lưu với version cũ → thông báo xung đột, không ghi đè, bản nháp giữ nguyên.
- **Toast** góc dưới: "Lan vừa sửa #12 Nút xác nhận"; sửa nhiều mục trong 2 s hoặc do agent →
  gộp "Agent của Lan vừa sửa 12 mục". Tự tắt sau 4 s. Không toast cho thay đổi của chính bạn.
- **Trạng thái kết nối:** chấm cạnh thanh avatar — xanh: trực tuyến; xám + "Đang kết nối lại…".

**Trang project (danh sách màn):** mỗi màn có người mở → tối đa 3 avatar nhỏ + `+n`, rê vào xem
tên. Danh sách tự cập nhật khi màn đổi trạng thái hoặc có màn mới.

Chuỗi giao diện có đủ vi/en/ja.

## 3. Bảo mật, giới hạn, vận hành

**Xác thực/phân quyền**

- Lúc upgrade: đọc cookie session đúng theo cấu hình `cookies` trong `apps/web/src/lib/auth.ts`
  (next-auth 4; mặc định `next-auth.session-token`, tiền tố `__Secure-` khi HTTPS — lấy tên từ
  chính cấu hình đó, không hard-code), tra `Session` (chưa hết hạn), user chưa bị vô hiệu hoá. Sai →
  từ chối upgrade (401).
- Cookie session bị giới hạn `path` theo `basePath` (`auth.ts:55`), nên endpoint realtime **phải
  nằm dưới basePath** (`{basePath}/realtime`) để trình duyệt gửi cookie.
- **Kiểm tra `Origin`** khớp origin của `NEXTAUTH_URL` (đọc qua `lib/app-url.ts`; dev:
  `http://localhost:3000`). Sai → 403.
- `join` phòng: kiểm tra quyền xem project bằng `project-access`. Không có quyền → `error forbidden`.
- Kiểm tra lại session + quyền mọi kết nối mỗi 5 phút; mất quyền → rời phòng / đóng kết nối.
- Sự kiện chỉ có id, loại, tên người sửa; dữ liệu thật lấy qua render có kiểm tra quyền.

**Giới hạn**

- Mỗi kết nối ≤ 10 tin/giây (vượt → đóng, mã 1008), tin ≤ 2 KB, ≤ 10 kết nối/user.
- Presence phát cho phòng tối đa 4 lần/giây (gộp).

**Vận hành**

- systemd `screen-spec-realtime`, `127.0.0.1:REALTIME_PORT`.
- nginx: `location /screen-spec/realtime` với `proxy_http_version 1.1`, `Upgrade $http_upgrade`,
  `Connection "upgrade"`, `proxy_read_timeout 3600s`.
- Biến môi trường: `REALTIME_PORT`, `NEXT_PUBLIC_REALTIME_URL`; dùng lại `NEXTAUTH_URL`,
  `NEXT_PUBLIC_BASE_PATH`, `DATABASE_URL` (đã có). `docs/deployment.md`
  thêm mục realtime; `docs/getting-started.md` thêm cách chạy dev.
- Dev: `pnpm dev` chạy kèm server realtime (`tsx watch`); client nối thẳng
  `ws://localhost:REALTIME_PORT{basePath}/realtime` (cookie trên localhost dùng chung giữa các cổng).

## Kiểm thử

**Hàm thuần:** kho presence (join/leave/ping/hết hạn 45 s, gộp theo user, tóm tắt cho phòng
project); gộp toast (cửa sổ 2 s, agent); màu theo user (ổn định, phân biệt); kiểm tra thông điệp
client (dạng, kích thước); dựng sự kiện (≤ 50 nodeIds, rút gọn khi quá dài).

**Unit có DB:**
- Mọi đường ghi nội dung tăng `contentVersion`; `saveSpecDetail` với version cũ → `SPEC_CONFLICT`,
  không ghi.
- `publishScreenEvent` trong transaction rollback → không có notify (kiểm bằng một kết nối
  `LISTEN` trong test).
- **Test chặn bỏ sót:** quét tĩnh các hàm ghi dữ liệu thuộc màn (spec, item, comment, review,
  design, section, AC, fixture, màn) — mỗi hàm phải gọi `publishScreenEvent` (giống
  `registry-drift`).

**Integration (server realtime thật + client `ws` + DB test):**
- Từ chối: không cookie, session hết hạn, user bị vô hiệu hoá, không quyền project, `Origin` lạ.
- Hai client cùng phòng thấy presence của nhau; client rời/hết heartbeat → biến mất.
- Ghi qua core → client trong phòng nhận `event`; ghi qua MCP → `via: 'agent'`; client ở phòng
  màn khác không nhận.
- Vượt giới hạn tin → bị đóng.

## Rủi ro

- **Sót đường ghi** → người khác không thấy cập nhật: chặn bằng test quét tĩnh.
- **Refresh khi đang gõ:** `router.refresh()` giữ state client, nhưng form nào khởi tạo từ props
  theo `key` có thể reset — kiểm tra form spec và form AC không bị remount khi refresh.
- **Một instance:** presence mất khi khởi động lại (chấp nhận, client tự nối lại).
