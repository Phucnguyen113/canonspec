# Realtime: hiện diện và cập nhật trực tiếp — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Người cùng project thấy nhau đang ở màn nào / chọn và sửa mục nào, màn tự cập nhật khi người hoặc agent sửa, và lưu spec từ UI không còn ghi đè thay đổi của người khác.

**Architecture:** Hàm ghi gọi `publishScreenEvent(tx, …)` → `pg_notify('screen_events')` trong transaction. Tiến trình `apps/web/realtime/server.ts` (`ws`) xác thực cookie next-auth, phân quyền bằng phần tra quyền thuần tách khỏi `project-access`, giữ hiện diện trong bộ nhớ, `LISTEN` và phát tới phòng. Client dùng `RealtimeProvider` → `router.refresh()` gộp 300 ms, toast, hiện diện. `Node.contentVersion` chặn ghi đè.

**Tech Stack:** Node 22, `ws` (mới), `pg`, Prisma/Postgres 17, Next.js 16, next-auth 4, vitest.

**Spec:** `docs/superpowers/specs/2026-10-22-realtime-presence-design.md` (đọc trước mọi task) · ADR `docs/adr/0006-realtime-qua-pg-notify-va-tien-trinh-ws-rieng.md`

## Global Constraints

- Kênh Postgres: `screen_events`. Payload < 7900 byte; `nodeIds` tối đa 50, quá → `kind: 'nodes.bulk'`, bỏ `nodeIds`.
- `ScreenEvent.kind` ∈ `node.updated | node.created | node.deleted | nodes.bulk | comment.changed | review.changed | design.changed | section.changed | ac.changed | fixture.changed | screen.changed`.
- Sự kiện không bao giờ chứa nội dung spec.
- Heartbeat client ~15 s; hết hạn hiện diện 45 s. Kiểm tra lại session + quyền 5 phút/lần.
- Giới hạn: ≤ 10 tin/giây/kết nối (vượt → đóng mã 1008), tin ≤ 2 KB, ≤ 10 kết nối/user, phát hiện diện ≤ 4 lần/giây/phòng.
- Client: gộp `event` 300 ms → một `router.refresh()`; chống dội gửi hiện diện 150 ms; backoff kết nối lại 1 s → 30 s; toast gộp cửa sổ 2 s, tự tắt 4 s, không toast thay đổi của chính user.
- Endpoint realtime nằm dưới basePath: `{basePath}/realtime` (cookie session có `path: basePath`).
- Cookie: `${'__Secure-' nếu NEXTAUTH_URL https}next-auth.session-token` — lấy từ cùng logic với `apps/web/src/lib/auth.ts:26-27,54-77`, không hard-code ở hai nơi.
- `Origin` phải khớp origin của `NEXTAUTH_URL`.
- `NEXT_PUBLIC_REALTIME_URL` trống → client không kết nối, app chạy như hiện nay.
- File chạy trong tiến trình realtime (và mọi thứ chúng import) dùng import tương đối, không `@/`, không `server-only`, không `react`/`next/*` (như `spec-write/fill-rule-numbers.ts`).
- UI chuỗi đủ vi/en/ja; màu dùng token `docs/design-system.md`.

**Quyết định của plan (ghi lại):**
- Sự kiện trong DB chỉ mang `actor: { userId, via }`; server realtime tra tên (cache) rồi phát `actor: { userId, name, via }` như spec — giữ payload nhỏ.
- `via = 'agent'` khi hàm ghi được gọi với `expectedFingerprint` hoặc `machineWrite` (đường MCP); AC dùng `author.via` sẵn có; hàm không có tín hiệu (vd. comment) nhận tham số `via` mặc định `'ui'`, MCP truyền `'agent'`.
- Hiện diện "đang sửa": board mở form ngay khi chọn mục, nên `editingNodeId = selectedNodeId` khi đang ở tab board và user có quyền sửa; ở tab AC `editingNodeId = null` (AC đã có chặn xung đột riêng).

## Review Focus

1. **Đang gõ dở trong form spec thì người khác lưu** — bản nháp không được mất khi `router.refresh()` mang dữ liệu mới (hiện editor logic có `key` chứa text → remount). Test: Task 10.
2. **User mở 2 tab** — một avatar (gộp theo `userId`), không toast thay đổi của chính mình, nhưng tab kia vẫn tự refresh. Test: Task 2, Task 9.
3. **Bị thu quyền hoặc vô hiệu hoá khi đang kết nối** — bị đẩy khỏi phòng trong ≤ 5 phút. Test: Task 8.
4. **Server realtime khởi động lại / mạng chập chờn** — client tự nối lại, `join` lại phòng và gửi lại hiện diện; app vẫn dùng được khi đang mất kết nối. Test: Task 9 (logic kết nối lại), Task 7.
5. **Agent ghi lô 50+ mục** — một sự kiện `nodes.bulk`, một toast gộp. Test: Task 1, Task 9.

---

### Task 1: Giao thức realtime (kiểu, kiểm tra, dựng sự kiện)

**Files:**
- Create: `apps/web/src/lib/realtime/protocol.ts`
- Test: `apps/web/tests/unit/realtime/protocol.test.ts`

**Interfaces:**
- Produces:
  - `type EventKind` (các giá trị ở Global Constraints), `type ActorRef = { userId: string; via: 'ui' | 'agent' }`
  - `type StoredScreenEvent = { projectId: string; screenId: string | null; kind: EventKind; nodeIds?: string[]; actor: ActorRef }` (payload `pg_notify`)
  - `type ScreenEvent = Omit<StoredScreenEvent, 'actor'> & { actor: ActorRef & { name: string } }` (gửi client)
  - `type PresenceState = { tab: 'board' | 'ac'; selectedNodeId: string | null; editingNodeId: string | null }`
  - `type ClientMessage` (join/leave/presence/ping như spec §1), `type ServerMessage` (presence/event/resync/error)
  - `buildStoredEvent(input: StoredScreenEvent): string` — JSON; > 50 `nodeIds` hoặc ≥ 7900 byte → `kind: 'nodes.bulk'`, bỏ `nodeIds`
  - `parseClientMessage(raw: string): ClientMessage | null` — null khi > 2048 byte, JSON sai, `t` lạ, `room` không khớp `^(screen|project):[A-Za-z0-9_-]{1,64}$`, `presence` ở phòng project, `state` sai dạng
  - `parseStoredEvent(raw: string): StoredScreenEvent | null`

- [ ] **Step 1: Test hỏng** — `buildStoredEvent` 51 nodeIds → `kind 'nodes.bulk'`, không `nodeIds`; payload luôn < 7900 byte (thử `projectId` 64 ký tự + 50 nodeIds dài); `parseClientMessage` chấp nhận 4 dạng hợp lệ, từ chối: 2049 byte, `room: 'screen:'`, `room: 'x:1'`, `presence` ở `project:…`, `state.tab: 'viewer'`, JSON hỏng; `parseStoredEvent` round-trip
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web exec vitest run tests/unit/realtime/protocol.test.ts`
- [ ] **Step 3: Cài đặt** (không import gì ngoài TS thuần)
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(realtime): protocol types, message validation, event builder`

---

### Task 2: Kho hiện diện (thuần)

**Files:**
- Create: `apps/web/realtime/presence-store.ts`
- Test: `apps/web/tests/unit/realtime/presence-store.test.ts`

**Interfaces:**
- Consumes: `PresenceState` (Task 1)
- Produces:
  - `class PresenceStore` với `join(room, conn: { connectionId; userId; name; image: string | null }, now: number)`, `leave(room, connectionId)`, `leaveAll(connectionId)`, `setState(room, connectionId, state: PresenceState, now)`, `touch(connectionId, now)`, `expire(now): string[]` (trả các phòng thay đổi; hết hạn 45 000 ms), `members(room): PresenceMember[]`, `projectSummary(projectId, screenRoomsOfProject: string[]): Record<string, PresenceMember[]>`
  - `userColor(userId: string): string` — chọn ổn định từ một bảng màu cố định 12 màu (hex) đủ tương phản trên `surface`, dùng chung client (export từ `apps/web/src/lib/realtime/user-color.ts`, file này import vào store)

- [ ] **Step 1: Test hỏng** — join/leave; cùng user 2 kết nối → `members` vẫn 2 bản ghi khác `connectionId` (gộp theo user là việc của UI) ; `expire` sau 45 001 ms bỏ kết nối không `touch`, giữ kết nối có `touch`; `setState` phòng project bị bỏ qua; `projectSummary` gom theo màn; `userColor` ổn định và 2 id khác nhau thường khác màu (kiểm trên 100 id: ≥ 10 màu khác nhau được dùng)
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(realtime): in-memory presence store and user colours`

---

### Task 3: Tra quyền project không phụ thuộc Next

**Files:**
- Create: `apps/web/src/lib/project-access-core.ts` (không `server-only`, không `react`, không `next/*`, import tương đối)
- Modify: `apps/web/src/lib/project-access.ts` (`loadProjectAccess` :83 dùng hàm mới, vẫn bọc `cache`)
- Test: `apps/web/tests/unit/access/project-access-core.test.ts`

**Interfaces:**
- Produces: `loadProjectAccessFor(db: PrismaClient, userId: string, globalRole: string, projectId: string): Promise<ProjectAccess | null>` — cùng kết quả với `getProjectAccess` hiện tại; dùng `resolveProjectRoles` từ `@screen-spec/shared` (import tương đối tới `packages/shared` nếu alias không chạy dưới tsx — xem cách `fill-rule-numbers.ts` làm)

- [ ] **Step 1: Test hỏng** — editor/reviewer/viewer/không thành viên/admin toàn cục/quyền qua team cho cùng kết quả với `getProjectAccess` (gọi cả hai, so sánh)
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Tách hàm; `project-access.ts` gọi lại** (hành vi không đổi)
- [ ] **Step 4: Chạy** `pnpm --filter web test:unit` + `tsc` → PASS (trừ `registry-drift` đã biết)
- [ ] **Step 5: Commit** — `refactor(web): Node-safe project access loader`

---

### Task 4: `publishScreenEvent` và `Node.contentVersion`

**Files:**
- Create: `apps/web/src/lib/realtime/publish.ts`
- Modify: `apps/web/prisma/schema.prisma` (`Node.contentVersion Int @default(0)`) + migration `<ts>_node_content_version` (`--create-only` rồi `migrate dev`)
- Modify: `apps/web/src/lib/spec-write/spec-detail-core.ts` (`SaveSpecDetailCoreOptions` thêm `expectedContentVersion?: number`; tăng `contentVersion` khi ghi nội dung; lệch → `SPEC_CONFLICT`), `spec-items-core.ts` (`createSpecItemCore` tạo với 0), `excel/import.ts`, `shared-spec-core.ts` (fan-out tăng version của mục tiêu thụ), `actions/spec-detail.ts` (`saveSpecDetail` nhận và chuyển `expectedContentVersion`), `node-dto.ts` (`NodeDTO.contentVersion`)
- Create: hằng `SPEC_CONFLICT` trong `apps/web/src/lib/spec-write/errors.ts`
- Test: `apps/web/tests/unit/realtime/publish.test.ts`, `apps/web/tests/unit/spec-write/content-version.test.ts`

**Interfaces:**
- Consumes: `buildStoredEvent` (Task 1)
- Produces:
  - `publishScreenEvent(db: { $executeRaw: … } /* tx hoặc prisma */, event: StoredScreenEvent): Promise<void>` — `SELECT pg_notify('screen_events', ${buildStoredEvent(event)})`
  - `viaOf(options: { expectedFingerprint?: string; machineWrite?: boolean }): 'ui' | 'agent'`
  - `NodeDTO.contentVersion: number`; `SPEC_CONFLICT = 'SPEC_CONFLICT'`

- [ ] **Step 1: Test hỏng** (`publish.test.ts`, mở một `pg.Client` riêng `LISTEN screen_events` tới DB unit test)
  - `publishScreenEvent` trong transaction commit → nhận đúng 1 notify, payload parse được
  - trong transaction rollback (ném lỗi sau publish) → không nhận gì trong 300 ms
  - `viaOf({})` → `'ui'`; `viaOf({ expectedFingerprint: 'x' })`, `viaOf({ machineWrite: true })` → `'agent'`
- [ ] **Step 2: Test hỏng** (`content-version.test.ts`) — `saveSpecDetailCore` tăng `contentVersion` 0→1→2; với `expectedContentVersion: 0` khi đang 1 → `SPEC_CONFLICT`, không ghi, không revision; không truyền `expectedContentVersion` → ghi bình thường (MCP); cập nhật spec dùng chung tăng version của mọi mục tiêu thụ; Excel re-import tăng version mục bị đổi
- [ ] **Step 3: Chạy, thấy hỏng**
- [ ] **Step 4: Cài đặt**
- [ ] **Step 5: Chạy** web unit + `tsc` → PASS
- [ ] **Step 6: Commit** — `feat(web): publishScreenEvent helper and spec content versions`

---

### Task 5: Phát sự kiện ở các đường ghi mục spec và spec dùng chung

**Files:**
- Modify: `spec-detail-core.ts` (`saveSpecDetailCore` → `node.updated`), `spec-items-core.ts` (`createSpecItemCore` → `node.created`; `deleteSpecItemCore` → `node.deleted`; `reAnchorSpecItemCore`, `unanchorSpecItemCore`, `setSpecScopeCore` → `node.updated`/`nodes.bulk`), `actions/spec-items.ts` (`confirmAnchor`, `bulkConfirmAnchors`, `bulkSetSpecItemStatus`), `excel/import.ts` (`importParsedItems` → `nodes.bulk`), `shared-spec-core.ts` (`linkSpecToSharedCore`, `unlinkSpecCore`, `updateSharedSpecCore` (mỗi màn có mục tiêu thụ một sự kiện), `bulkLinkNodesCore`), `ac/ac-write-core.ts` (mọi hàm ghi → `ac.changed`; `setFixtureCore` → `fixture.changed`)
- Test: `apps/web/tests/unit/realtime/publish-paths.test.ts`

**Interfaces:**
- Consumes: `publishScreenEvent`, `viaOf` (Task 4)

Mọi lời gọi nằm **trong** transaction sẵn có của hàm (dùng `tx`). `actor.userId` = user thực hiện; `via` theo quyết định ở Global Constraints.

- [ ] **Step 1: Test hỏng** — với một `LISTEN` client: mỗi hàm trên (gọi trực tiếp core/action-core với fixture DB) phát đúng `kind`, `screenId`, `nodeIds`, `actor.via` (`saveSpecDetailCore` với `machineWrite: true` → `'agent'`); `updateSharedSpecCore` với mục tiêu thụ ở 2 màn → 2 sự kiện khác `screenId`; core trả lỗi nghiệp vụ → không phát
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** web unit + `tsc` → PASS
- [ ] **Step 5: Commit** — `feat(web): publish screen events from spec item, shared spec and AC writes`

---

### Task 6: Phát sự kiện ở các đường ghi còn lại + test chặn bỏ sót

**Files:**
- Modify: `comments-core.ts` (`createCommentCore`, `resolveCommentCore` — thêm tham số `via: 'ui' | 'agent' = 'ui'`, MCP truyền `'agent'`; không có transaction → gọi sau khi ghi thành công với `prisma`), `review-core.ts`/`review-subject-core.ts` (`review.changed`), `sections-core.ts` (`section.changed`), `screens-core.ts` (`createScreenCore` và `updateScreenCore` → `screen.changed` với `screenId` = id màn; server phát cả phòng project), `actions/designs.ts` (`deleteDesign`, `updateDesignLabel`, `moveDesign` → `design.changed`), `design-ingest/create.ts`, `design-ingest/resync.ts` (`design.changed` + `nodes.bulk` khi đổi neo), các chỗ gọi comment từ MCP
- Create: `apps/web/tests/unit/realtime/publish-coverage.test.ts` (quét tĩnh, mẫu `tests/unit/usage/registry-drift.test.ts`)
- Test: bổ sung `publish-paths.test.ts`

**Interfaces:**
- Consumes: Task 4–5

Test quét tĩnh: danh sách file ghi (`spec-write/*-core.ts`, `ac/ac-write-core.ts`, `actions/spec-items.ts`, `actions/designs.ts`, `design-ingest/{create,resync}.ts`, `excel/import.ts`). Mọi `export (async )?function (\w+)` trong các file đó phải nằm trong **một trong hai** danh sách khai báo trong test: `WRITES` (thân hàm — từ khai báo tới `export` kế tiếp — phải chứa `publishScreenEvent(`) hoặc `NOT_SCREEN_WRITES` (đọc, hoặc ghi không thuộc màn — vd. `createSharedSpecCore`, `deleteSharedSpecCore`, project/flow/overview cores — mỗi mục kèm lý do ở comment). Hàm mới chưa phân loại → test đỏ.

- [ ] **Step 1: Test hỏng** — `publish-coverage.test.ts` liệt kê đủ và đỏ cho các hàm Task 6; `publish-paths.test.ts` thêm: comment tạo/resolve (UI `via:'ui'`, MCP `via:'agent'`), review transition, section, screen create/update, design delete/label/move/create/resync
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** web unit + `tsc` + `pnpm lint` → PASS
- [ ] **Step 5: Commit** — `feat(web): publish events from every screen write path, coverage guard`

---

### Task 7: Server realtime — xác thực, phòng, hiện diện

**Files:**
- Modify: `apps/web/package.json` (thêm `ws`, `@types/ws`; script `"realtime": "tsx realtime/server.ts"`, `"dev:realtime": "tsx watch realtime/server.ts"`)
- Create: `apps/web/realtime/server.ts` (khởi động), `apps/web/realtime/app.ts` (`createRealtimeServer(opts)` để test tạo/đóng được), `apps/web/realtime/auth.ts`, `apps/web/src/lib/auth-cookie.ts` (tên cookie + `secure` dùng chung với `lib/auth.ts`; `lib/auth.ts` sửa để dùng nó)
- Test: `apps/web/tests/unit/realtime/server.test.ts` (server thật trên cổng ngẫu nhiên + client `ws` + DB unit test)

**Interfaces:**
- Consumes: Task 1 (`parseClientMessage`, `ServerMessage`), Task 2 (`PresenceStore`, `userColor`), Task 3 (`loadProjectAccessFor`)
- Produces:
  - `sessionCookieName(nextAuthUrl: string, basePath: string | undefined): string` trong `auth-cookie.ts`
  - `createRealtimeServer(opts: { port: number; db: PrismaClient; nextAuthUrl: string; basePath?: string; now?: () => number }): Promise<{ port: number; close(): Promise<void>; store: PresenceStore }>`
  - HTTP `GET {basePath}/realtime/healthz` → 200 `{ ok: true, listening: boolean }`; upgrade ở `{basePath}/realtime`

Hành vi: upgrade → kiểm `Origin` (403), cookie → `Session` chưa hết hạn → `User.deactivatedAt` null (401); `join` → `loadProjectAccessFor` (screen room: tra `Screen.projectId`) → không quyền → `error forbidden`; vào phòng → phát `presence` cho cả phòng (gộp ≤ 4 lần/giây); `presence` → cập nhật + phát; `ping`/bất kỳ tin → `touch`; mỗi 5 s `expire`; > 10 tin/giây → đóng 1008; > 10 kết nối/user → từ chối kết nối mới (1008); tin không hợp lệ → `error bad_message`; `SIGTERM` (ở `server.ts`) → đóng 1001.

- [ ] **Step 1: Test hỏng** (tạo `User` + `Session` bằng Prisma, cookie `next-auth.session-token=<token>`, `Origin` = `NEXTAUTH_URL` test)
  - không cookie → 401; session hết hạn → 401; user `deactivatedAt` → 401; `Origin` lạ → 403
  - join phòng màn của project không có quyền → `error forbidden`
  - 2 client cùng phòng screen → mỗi bên nhận `presence` có người kia + `state` sau khi gửi `presence`
  - client đóng → người kia nhận `presence` không còn họ; không `ping` 45 s (giả lập bằng `now`) → biến mất
  - phòng project nhận tóm tắt màn có người
  - 11 tin trong 1 giây → bị đóng mã 1008; tin 3 KB → `error bad_message`; kết nối thứ 11 cùng user → bị từ chối
  - `healthz` → 200
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** test + `tsc` + lint → PASS
- [ ] **Step 5: Commit** — `feat(realtime): websocket server with auth, rooms and presence`

---

### Task 8: Server realtime — sự kiện, resync, kiểm tra lại quyền

**Files:**
- Create: `apps/web/realtime/listener.ts` (`LISTEN screen_events` bằng `pg.Client`, tự nối lại với backoff, gọi callback `onEvent`, `onReconnect`)
- Modify: `apps/web/realtime/app.ts`
- Test: bổ sung `server.test.ts`

**Interfaces:**
- Consumes: `parseStoredEvent` (Task 1), `publishScreenEvent` (Task 4)
- Produces: `createRealtimeServer` thêm `opts.databaseUrl` cho listener; `healthz.listening` phản ánh trạng thái

Sự kiện → tra tên user (cache trong bộ nhớ, hết hạn 10 phút) → `{ t:'event', room: 'screen:<id>', event }` cho phòng màn; kèm phòng `project:<projectId>` khi `kind` ∈ `review.changed | screen.changed`. Nối lại `LISTEN` → gửi `{ t:'resync' }` cho mọi kết nối. Mỗi 5 phút kiểm tra lại session + quyền từng kết nối: hết hạn/bị vô hiệu hoá → đóng 4401; mất quyền phòng → rời phòng + `error forbidden`.

- [ ] **Step 1: Test hỏng**
  - client ở phòng màn A; `publishScreenEvent` (commit) cho màn A → nhận `event` có `actor.name`; màn B → không nhận
  - `review.changed` → client ở phòng project cũng nhận
  - ngắt kết nối listener (đóng `pg` client nội bộ qua hook test) → sau khi nối lại, client nhận `resync`
  - thu quyền project rồi kích hoạt lượt kiểm tra (hook test thay vì chờ 5 phút) → client nhận `forbidden` và không còn trong `presence`; xoá session → kết nối bị đóng 4401 — Review Focus 3
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(realtime): fan out screen events, resync and periodic re-authorization`

---

### Task 9: Client — `RealtimeProvider`, kết nối, sự kiện, toast

**Files:**
- Create: `apps/web/src/components/realtime/realtime-provider.tsx` (`'use client'`), `apps/web/src/lib/realtime/client-logic.ts` (thuần)
- Modify: `apps/web/src/components/ui/toast.tsx` (thêm `tone: 'info'` nếu chưa có)
- Modify: `apps/web/messages/{vi,en,ja}.json` (namespace `Realtime`)
- Test: `apps/web/tests/unit/realtime/client-logic.test.ts`

**Interfaces:**
- Consumes: Task 1 types
- Produces:
  - `<RealtimeProvider url={string | undefined} room={`screen:${id}` | `project:${id}`} selfUserId={string} describeNode?={(nodeId: string) => string | null}>` + `useRealtime(): { status: 'off' | 'connecting' | 'online' | 'reconnecting'; members: PresenceMember[]; projectScreens: Record<string, PresenceMember[]>; sendPresence(state: PresenceState): void; lastSaveBy(nodeId: string): { userId; name; at: number } | null; selfUserId: string }`
  - Thuần: `nextBackoff(attempt: number): number` (1000·2^n, trần 30 000); `coalesceToasts(events: ScreenEvent[], selfUserId: string, windowMs = 2000): ToastSpec[]`; `groupMembersByUser(members, selfUserId): { userId; name; image; color; connections: PresenceMember[] }[]` (bỏ chính mình); `createRefreshScheduler(refresh: () => void, delayMs = 300)`

Hành vi: URL trống → `status 'off'`, không kết nối. Mở → `join` phòng, gửi lại hiện diện gần nhất; `ping` 15 s; đóng bất thường → backoff; `event` → scheduler refresh (kể cả của chính mình từ tab khác), toast qua `coalesceToasts` (bỏ của chính mình), ghi `lastSaveBy` cho `node.updated`; `resync` → refresh ngay.

Toast (vi/en/ja): một mục → "{name} vừa sửa {item}" với `item = describeNode(nodeId)` (trang màn truyền hàm trả `#12 Nút xác nhận` / `BR-6 Hạn thêm…`; null → "1 mục"); nhiều mục → "{name} vừa sửa {n} mục"; agent → "Agent của {name} vừa sửa {n} mục"; `review.changed` → "{name} vừa đổi trạng thái duyệt"; `comment.changed` → "{name} vừa bình luận". `coalesceToasts` nhận thêm `describeNode` để dựng chuỗi một mục.

- [ ] **Step 1: Test hỏng** — `nextBackoff(0..6)` = 1000, 2000, 4000, 8000, 16000, 30000, 30000; `coalesceToasts`: 3 sự kiện của Lan trong 1 s → 1 toast "3 mục"; sự kiện của chính mình → không toast; agent 60 mục (`nodes.bulk`) → 1 toast agent — Review Focus 5; 2 người → 2 toast; `groupMembersByUser`: 2 kết nối cùng user → 1 mục, chính mình bị bỏ — Review Focus 2; scheduler: 5 lần gọi trong 300 ms → refresh 1 lần
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** test + `tsc` + lint → PASS
- [ ] **Step 5: Commit** — `feat(web): realtime client provider, reconnect, refresh and toasts`

---

### Task 10: Trang màn — thanh hiện diện, viền mục, dải cảnh báo, chặn ghi đè, giữ bản nháp

**Files:**
- Modify: `curate/page.tsx` (bọc `RealtimeProvider` phòng `screen:<id>` với `describeNode` từ danh sách mục của màn; thanh avatar cạnh `<h1>` :237; truyền `contentVersion`), `authoring-board.tsx` (gửi hiện diện khi đổi `selectedItemId`/tab; viền mục trên canvas :1396 và hàng danh sách :1214; `handleSaveDetail` :1066 gửi `expectedContentVersion`, xử lý `SPEC_CONFLICT`), `spec-form-modal.tsx` (dải "đang sửa"/"vừa lưu" + "Xem bản mới"; **key editor logic không chứa text** :687 — dùng `node.id + loadedVersion`; form giữ `loadedVersion` lúc mở và chỉ đổi khi bấm "Xem bản mới"), `ac-panel.tsx` (gửi hiện diện tab `'ac'`)
- Create: `apps/web/src/components/realtime/presence-bar.tsx`, `presence-dots.tsx`, `connection-dot.tsx`
- Create/Modify: `apps/web/src/lib/realtime/client-logic.ts` (thêm hàm thuần dưới đây)
- Modify: messages vi/en/ja
- Test: `client-logic.test.ts`

**Interfaces:**
- Consumes: Task 9 `useRealtime`, Task 4 `contentVersion`/`SPEC_CONFLICT`
- Produces (thuần):
  - `presenceOnNode(members, nodeId, selfUserId): { selecting: Member[]; editing: Member[] }`
  - `formSnapshot(nodeId: string, openedVersion: number, currentVersion: number): { key: string; stale: boolean }` — `key = ${nodeId}:${openedVersion}`; `stale = currentVersion > openedVersion`
  - `editingNodeIdFor(tab, selectedItemId, canEdit): string | null`

Hành vi UI theo spec §2 "Trong màn". "Xem bản mới": chép bản nháp hiện tại (logic + tên ở mọi ngôn ngữ đang sửa) vào một `<textarea readOnly>` "Bản nháp của bạn" để copy, rồi đặt `openedVersion = currentVersion` (form remount với dữ liệu mới). `SPEC_CONFLICT` khi lưu → thông báo xung đột + nút "Xem bản mới", không đóng form, không mất nháp.

- [ ] **Step 1: Test hỏng** — `formSnapshot('n1', 3, 3)` → key `'n1:3'`, `stale:false`; `(…, 3, 4)` → key vẫn `'n1:3'` (không remount khi dữ liệu mới đến) và `stale:true` — Review Focus 1; `presenceOnNode` tách chọn/sửa, bỏ chính mình; `editingNodeIdFor('board','n1',true)` → `'n1'`, `('ac','n1',true)` → null, `('board','n1',false)` → null
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** test + `tsc` + lint → PASS
- [ ] **Step 5: Kiểm bằng mắt** (best-effort, cần OAuth + server realtime): 2 trình duyệt, chọn/sửa cùng mục, lưu xung đột, gõ dở khi người kia lưu
- [ ] **Step 6: Commit** — `feat(web): presence and conflict-safe editing on the screen page`

---

### Task 11: Trang project — avatar theo màn, tự cập nhật

**Files:**
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/page.tsx` (:178 bọc `RealtimeProvider` phòng `project:<id>`), `apps/web/src/components/screen-list.tsx` (hàng :217-220 thêm tối đa 3 avatar + `+n`)
- Test: `client-logic.test.ts` (`avatarsForScreen(projectScreens, screenId, selfUserId, max = 3): { shown; more }`)

- [ ] **Step 1: Test hỏng** — 5 người ở màn A → 3 + `more: 2`; chính mình bị bỏ; 2 tab cùng user → 1
- [ ] **Step 2: Chạy, thấy hỏng**
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy** → PASS
- [ ] **Step 5: Commit** — `feat(web): who is on which screen in the project list`

---

### Task 12: Vận hành, tài liệu, kiểm toàn nhánh

**Files:**
- Modify: root `package.json` `dev` → chạy song song `web dev` và `web dev:realtime` (dùng `pnpm --filter web --parallel run "/^dev(:realtime)?$/"` hoặc tương đương đã kiểm chạy được; viewer build trước như hiện tại)
- Modify: `apps/web/.env.example` (`REALTIME_PORT=3401`, `NEXT_PUBLIC_REALTIME_URL=` kèm comment dev: `ws://localhost:3401`)
- Modify: `docs/deployment.md` (service systemd `screen-spec-realtime` + `ExecStart` `pnpm --filter web realtime`; nginx `location /screen-spec/realtime` với `proxy_http_version 1.1`, `proxy_set_header Upgrade $http_upgrade`, `proxy_set_header Connection "upgrade"`, `proxy_read_timeout 3600s`, đặt **trước** `location /screen-spec/`; kiểm `curl …/realtime/healthz`), `docs/getting-started.md` (chạy dev), `CONTEXT.md` (3 mục "Cộng tác thời gian thực": bỏ "code chưa có", `_Code_ (dự kiến)` → `_Code_`)
- Test: không thêm

- [ ] **Step 1:** Cập nhật script + tài liệu
- [ ] **Step 2:** `pnpm dev` ở môi trường sạch khởi động cả hai tiến trình (ghi output vào báo cáo; không đụng `next dev` đang chạy của người dùng — kiểm trong worktree riêng dưới `.superpowers/` với cổng khác nếu cần)
- [ ] **Step 3: Toàn nhánh** (build và MCP trong worktree riêng như các nhánh trước) — `pnpm --filter @screen-spec/viewer build && pnpm test && pnpm --filter web test:unit && pnpm test:mcp && pnpm lint && pnpm build` → PASS (trừ `registry-drift` đã biết)
- [ ] **Step 4: Commit** — `docs+chore: run and deploy the realtime service`
