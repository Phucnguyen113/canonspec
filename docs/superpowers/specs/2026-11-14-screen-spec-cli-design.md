# Screen-spec CLI: cài một lệnh, chạy local hoặc cho team

Ngày: 2026-11-14 · Trạng thái: đã duyệt design doc · Cỡ: project

## 1. Ý định và lý do

Agent kit cài được bằng một lệnh, nhưng Screen-spec server thì chưa. Hiện muốn có MCP cho agent phải:
clone repo, `docker compose up` (Postgres, renderer), copy và sửa `.env`, `pnpm build`, `pnpm start`,
rồi export API key vào shell. Lên EC2 còn thêm nginx, `basePath` ghi cứng lúc build, `NEXTAUTH_URL`
có `/api/auth`, `MCP_ALLOWED_HOSTS`, `MCP_TRUST_PROXY_HTTPS_HEADER`, systemd (`docs/deployment.md`).
Chính người làm ra Screen-spec cũng vất vả với việc này. Người dùng thật không làm nổi.

Người dùng thật là dev non tay về server, QA không biết code, BrSE "trang giấy trắng" về setup,
và vibe coder. Họ cần **bộ kit + đầy đủ khả năng của Screen-spec** để quản trị spec/design, bất kể làm
một mình hay trong team lớn nhỏ. Lý do: superpowers lo quy trình phát triển, Screen-spec vá đúng chỗ
còn thiếu là spec/design rõ ràng, hợp quy trình công ty làm với khách hàng. Sai design UI/UX là bug.
Nếu bước cài khiến họ bỏ cuộc, mục tiêu đó hỏng.

Hình mẫu là GitNexus: harness tự spawn MCP qua stdio, không ai phải bật server trước; web UI có nhưng
không bắt buộc, người dùng hỏi LLM và LLM dùng MCP để trả lời.

## 2. Mục tiêu

- **Local:** người dùng cài kit, chạy skill setup, chọn "chỉ máy này" là có Screen-spec chạy được.
  Không Docker, không `.env`, không `pnpm`, không API key phải cầm tay. Harness tự bật server khi cần.
- **Team:** người dựng server SSH lên một máy có domain, chạy một lệnh và trả lời vài câu hỏi là có
  server HTTPS chạy được. Không nginx, không `basePath`, không sửa env tay. Thành viên chỉ cần URL + key.
- Web UI vẫn đủ tính năng ở cả hai chế độ, mở khi người dùng muốn xem.
- Đường chuyển từ local lên team.

## 3. Ngoài phạm vi

- Screen-spec cloud do mình vận hành (cách 2, mục 6). Chế độ team của thiết kế này là nền cho việc đó sau.
- Đăng nhập không cần GitHub (link mời, email/password) cho team. Việc riêng, xem câu hỏi mở 13.1.
- Ghép **một project** từ local vào server team **đã có dữ liệu** (cần remap id, ghép user; ngoài
  phạm vi của instance backup hiện có, `2026-10-08-instance-backup-restore-design.md`).
- `serve` chạy dưới subpath (`cty.com/screen-spec`). Subpath đi đường chạy từ source (mục 9.10).
- Desktop app; lưu spec bằng file trong git.
- Agent tự sửa DNS, tạo GitHub OAuth App (GitHub không có API cho việc này).

## 4. Anti-goals (thất bại dù chạy được)

- Người dùng local vẫn phải đọc log, sửa env, hay biết Postgres là gì để dùng được.
- Chế độ local mở một lối vào mà trang web bất kỳ người dùng đang mở, hay process khác trên máy,
  dùng được để đọc/ghi spec với quyền admin local.
- Chế độ team chạy Chromium trên host để render HTML do nhiều người upload (bỏ lớp cách ly renderer
  mà người dùng coi là điều kiện release).
- Phải duy trì hai bản app khác nhau. CLI phải bọc **cùng** app, cùng migration, cùng env.
- Đường cũ (chạy từ source, deploy subpath sau nginx dùng chung) bị hỏng hoặc bị ép bỏ.
- API key đi qua agent hay bị ghi vào file trong repo (quy tắc hiện có của `screen-spec-setup`).
- Stdout của cầu nối có bất cứ thứ gì không phải JSON-RPC.

## 5. Ràng buộc đã biết (từ code hiện tại)

- **`basePath` ghi cứng lúc build** (`next.config.ts`, `NEXT_PUBLIC_BASE_PATH`). Package build sẵn chỉ
  có `basePath` rỗng, nên `serve` chỉ chạy ở root domain/subdomain.
- **`NEXT_PUBLIC_REALTIME_URL` ghi cứng lúc build** (`components/realtime/*-realtime.tsx`,
  `lib/realtime/client-logic.ts`); rỗng nghĩa là trình duyệt không bao giờ kết nối realtime. Package
  build sẵn không biết origin của local hay domain team, nên **app phải sửa** để lấy origin lúc chạy.
- Realtime là process riêng (`realtime/server.ts`, cổng `REALTIME_PORT`), nghe `LISTEN screen_events`
  (`pg_notify` từ `lib/realtime/publish.ts`), xác thực bằng cookie session DB của next-auth
  (`realtime/auth.ts`).
- Đăng nhập UI: next-auth v4, chỉ GitHub, session lưu DB (PrismaAdapter). Mọi entry point đi qua
  `lib/auth-guard.ts`. Đã có lối dev `ALLOW_DEV_AUTH_FALLBACK` (chỉ khi `NODE_ENV=development`).
- MCP: `/api/mcp` kiểm Host, Origin, HTTPS cho host không phải loopback, rồi API key
  (`app/api/mcp/route.ts`). Loopback được phép sẵn.
- App dùng tính năng riêng của Postgres: `pg_notify`, `SELECT ... FOR UPDATE`, `pg_advisory_xact_lock`
  (`screen-editable.ts`, `design-ingest/resync.ts`, `realtime/publish.ts`).
- Renderer: app chỉ `chromium.connect(RENDERER_WS_URL)`, không bao giờ `launch`
  (`design-ingest/html/render.ts`); endpoint renderer không có xác thực, phải giữ ở loopback. Khi renderer
  không có, app ném `renderer_unavailable` và phần còn lại vẫn chạy.
- Uploads theo `UPLOADS_DIR` (`lib/uploads-path.ts`).
- Instance backup cần `pg_dump`/`psql` và chỉ khôi phục vào DB trống (hoặc `--force` ghi đè).
- Kit: installer không ghi MCP config (README kit hứa vậy). `screen-spec-setup` ghi `.screen-spec.json`
  (`server`, `keyEnv`, `projects`) và MCP config dạng HTTP qua `scripts/config.mjs`; key không bao giờ
  qua agent. Lệnh cài kit (`npx github:...`) đã cần Node ≥ 22.

## 6. Các cách đã cân nhắc

| Cách | Mô tả | Đánh đổi | Kết luận |
|---|---|---|---|
| **1. Một package CLI, hai chế độ** | npm package bọc app không đổi; local qua cầu nối stdio, team qua `serve` | Công lớn nhất: đóng gói, DB nhúng, chế độ auth local, test hai chế độ | **Chọn** |
| 2. Screen-spec cloud | Mình host, ai cũng chỉ đăng nhập | Phải vận hành dịch vụ; spec là tài liệu khách hàng, NDA nhiều khả năng cấm để ở cloud bên thứ ba | Để sau; chế độ team của cách 1 là nền |
| 3. Chỉ làm gọn Docker | Image build sẵn, compose có Caddy, wizard | Ít việc nhất nhưng vẫn cần Docker Desktop (license khi công ty > 250 người) và server vẫn phải bật trước harness, đúng nỗi khổ hiện tại | Loại |
| Lưu spec bằng file trong git | — | BrSE/QA không dùng git, mất review/comment/realtime | Loại |
| Desktop app | — | Nặng, vẫn không giải quyết làm theo team | Loại |

Người dùng chọn cách 1.

## 7. Kết quả spike (2026-11-14, code bỏ đi, không commit)

Đi trọn đường local trên macOS arm64: tắt hết server, chạy `claude -p` headless với MCP config duy nhất
là `node bridge.mjs`. Cầu nối tự bật Postgres nhúng + Next standalone, Claude gọi `create_project` rồi
`list_projects` thành công, cả lượt ~7,6 giây kể cả thời gian model. Server sống tiếp sau khi Claude thoát.

- `embedded-postgres` (Postgres thật 18.x từ npm): cả 34 migration (nay 36) chạy không sửa gì. Khởi tạo
  lần đầu ~5,5 giây, khởi động sau ~60–110 ms. **Nặng ~325 MB giải nén** trên darwin-arm64, trong đó
  `libicudata` 61 MB bị nhân ba vì symlink giải ra thành bản sao. **Không có `pg_dump`/`psql`** trong
  binary đi kèm (chỉ `initdb`, `pg_ctl`, `postgres`).
- Next `output: 'standalone'`: build 15 giây, ~94 MB, chạy ngoài repo được. **File tracing bỏ sót**
  thư viện native của `sharp` (`@img/sharp-libvips-*` 1.3.2) và một phần `playwright-core`; vá tay thì chạy.
- MCP qua HTTP trả `text/event-stream`; cầu nối phải đọc SSE lẫn JSON.
- Chưa thử: web UI ở chế độ local, renderer Chromium local, Linux, Windows, phát hành npm thật.

## 8. Tổng quan

```
Local:
  Phiên Claude A ─stdio─▶ screen-spec mcp ─┐
  Phiên Claude B ─stdio─▶ screen-spec mcp ─┼─HTTP 127.0.0.1─▶ server local ─▶ Postgres nhúng
  Trình duyệt ─────────────────────────────┘                  (app Next + realtime + renderer)
                                                              dữ liệu: ~/.screen-spec/

Team:
  Claude ─HTTPS─▶ https://spec.cty.com/api/mcp ─▶ screen-spec serve (systemd) ─▶ Postgres nhúng
  Trình duyệt ─HTTPS─┘                              ├─ Caddy (HTTPS) hoặc nginx có sẵn (--behind-proxy)
                                                    └─ renderer trong Docker nếu có
```

Hai cách kết nối MCP (HTTP, stdio) đi tới **cùng** `/api/mcp`. Stdio không phải MCP server thứ hai:
cầu nối chỉ thêm việc bật server và lo key.

## 9. Những gì đã chốt

### 9.1 Một package CLI bọc app không đổi

- Một npm package chứa: bản build standalone của `apps/web`, process realtime, migration, launcher, cầu
  nối stdio. Người dùng không build gì.
- Launcher là "quản lý process": bật Postgres, đặt env, chạy migration, bật Next, realtime, renderer.
  Nó làm thay đúng các bước người vận hành đang làm tay, dùng **cùng biến môi trường** và **cùng bảng
  `_prisma_migrations`**. Nghĩa là cùng schema và cùng sổ migration, không phải dùng chung thư mục data
  (Postgres nhúng là 18.x, compose là 17). Dữ liệu đi qua lại giữa hai đường bằng backup/restore (9.7).
- Sửa trong app giới hạn ở: chế độ đăng nhập local (9.5), realtime URL lấy lúc chạy (9.6), thông báo
  "HTML design tắt trên server này" (9.8), `output: 'standalone'`.
- Phát hành lên npm (khác kit đang cài từ GitHub vì package này chứa app build sẵn và nặng).

### 9.2 Chế độ local: các thành phần

| Thành phần | Hiện nay | Local |
|---|---|---|
| Postgres | container Docker | Postgres nhúng do launcher chạy, cổng loopback trống bất kỳ |
| Next | `pnpm build` + `start` | bản standalone trong package |
| Realtime | process riêng, systemd | process con của launcher |
| Renderer | container Chromium | Playwright server chạy trên máy (9.8) |
| Uploads | `apps/web/uploads` | `~/.screen-spec/uploads` qua `UPLOADS_DIR` |
| Đăng nhập | GitHub OAuth | một user admin local (9.5) |
| MCP | HTTP + key trong env | cầu nối stdio (9.3), key tự quản |

Mọi thứ của local nằm trong `~/.screen-spec/`: dữ liệu Postgres, uploads, `logs/`, `server.json`
(cổng, pid, key, phiên bản; quyền 0600). Xóa thư mục đó là gỡ sạch.

### 9.3 Cầu nối stdio `screen-spec mcp`

- Harness spawn nó theo MCP config. Khi khởi động: đọc `server.json`, gọi thử server; sống thì dùng,
  không thì bật launcher ở chế độ nền (detached) và chờ đến khi server trả lời.
- Mỗi dòng JSON-RPC từ stdin được POST lên `/api/mcp` với key local; trả về stdout, đọc được cả JSON
  lẫn SSE; giữ `mcp-session-id` nếu server trả. Notification (202, không body) thì không ghi gì.
- **Stdout chỉ có JSON-RPC.** Mọi log ra stderr hoặc file trong `logs/`.
- Lỗi khi bật server thì trả lỗi JSON-RPC có lời nhắn người thường đọc được, không treo.
- Không ai được bật hai server cho cùng `~/.screen-spec/`: cần khóa để hai cầu nối khởi động cùng lúc
  không cùng bật launcher.

### 9.4 Vòng đời server local

- Bật theo nhu cầu (cầu nối, hoặc lệnh `screen-spec ui` / `start`). Sống tiếp sau khi harness đóng để
  UI còn mở được.
- Tự tắt sau 30 phút không có request nào (quyết định của Claude, 10).
- Lệnh: `screen-spec status`, `stop`, `logs`, `ui` (in/mở link localhost).
- Mỗi lần khởi động chạy migration; DB do phiên bản mới hơn tạo thì từ chối chạy, báo rõ.
- **Phiên bản thuộc về cả máy, không thuộc từng repo** (quyết định của Claude sau builder check). CLI
  được cài một lần cho máy (vd. vào `~/.screen-spec/`), MCP config của mọi repo gọi cùng lệnh
  `screen-spec mcp` không ghim phiên bản. Nâng cấp bằng `screen-spec upgrade` (hoặc skill setup) cho cả
  máy. Vì thế không có chuyện repo A ghim bản cũ gặp DB đã bị repo B migrate lên, và npx cache không giữ
  nhiều bản 500 MB. Cầu nối thấy server đang chạy khác phiên bản với chính nó (vừa nâng cấp) thì dừng
  server cũ và bật bản mới.

### 9.5 Đăng nhập ở chế độ local

- Một user admin local, tạo lúc khởi tạo. Không OAuth, không màn đăng nhập.
- Chế độ này chỉ bật khi launcher đặt cờ local **và** server chỉ nghe trên `127.0.0.1`. Ở chế độ team hay
  bản build chạy từ source không có cờ đó, nó trơ hoàn toàn (giống tinh thần gác hai điều kiện của
  `ALLOW_DEV_AUTH_FALLBACK`).
- Phải giữ được next-auth và realtime chạy không đổi, nghĩa là người dùng local vẫn có session DB
  hợp lệ để `getServerSession` và `realtime/auth.ts` nhận ra.
- Anti-goal 2: trang web khác người dùng đang mở không được dùng phiên local. Kiểm Host/Origin như MCP
  đang làm phải áp cho lối đăng nhập local; lối đó không được kích hoạt được từ trang khác origin.
- **Mức bảo vệ** (quyết định của Claude sau builder check): chống trang web khác origin và chống user
  hệ điều hành khác trên cùng máy (file 0600, chỉ nghe loopback). Process chạy **cùng user** thì không
  chống: nó đọc được mọi file của người dùng, kể cả chính dữ liệu Postgres. Đây cũng là mức của mọi
  công cụ dev local (GitNexus, `next dev`).
- Cơ chế cụ thể để builder chọn (11).

### 9.6 Realtime URL lấy lúc chạy

Package build sẵn không có `NEXT_PUBLIC_REALTIME_URL` đúng. Trình duyệt phải suy ra endpoint realtime
từ origin hiện tại (`ws`/`wss` theo trang) khi app được chạy bởi CLI, và server phải phục vụ `/realtime`
trên **cùng cổng** với app: launcher local đứng trước Next và realtime trên một cổng; ở team, Caddy hoặc
nginx định tuyến `/realtime`. Đường chạy từ source giữ hành vi cũ (biến rỗng thì không kết nối).

### 9.7 Chế độ team: `screen-spec serve`

- Chạy trên máy chủ (EC2/VPS) đã có domain trỏ về và mở cổng 80/443:
  `screen-spec serve --domain spec.cty.com`. Wizard hỏi: GitHub login của admin, Client ID/Secret của
  GitHub OAuth App (in sẵn callback URL để dán). Tự điền `NEXTAUTH_URL`, `MCP_ALLOWED_HOSTS`, secret,
  khóa mã hóa Figma; cài dịch vụ systemd tự chạy lại khi reboot.
- HTTPS: Caddy đi kèm tự lấy chứng chỉ. `--behind-proxy`: không chạy Caddy, chỉ nghe cổng nội bộ, HTTPS
  do nginx có sẵn lo (khi đó bật `MCP_TRUST_PROXY_HTTPS_HEADER` theo hướng dẫn).
- Chỉ root domain/subdomain (ràng buộc `basePath`, mục 5).
- Cũng Postgres nhúng như local, dữ liệu ở thư mục data trên server. Tùy chọn `--database-url` để dùng
  Postgres ngoài (RDS, Postgres có sẵn) thay vì nhúng (quyết định của Claude).
- **Backup/restore đi cùng giai đoạn 2** (quyết định của Claude sau builder check): server team chứa
  spec khách hàng thì không được ra mắt khi chưa có đường backup. `screen-spec backup` / `restore` dùng
  đúng định dạng instance backup hiện có (DB + ảnh, một file), nên cũng là đường chuyển một deploy chạy
  từ source sang `serve` và ngược lại. Cần công cụ dump vì Postgres nhúng không có `pg_dump` (11).
- `screen-spec upgrade`: cập nhật package, chạy migration, khởi động lại dịch vụ.
- Đăng nhập: GitHub OAuth như hiện tại; admin thêm thành viên ở `/admin/users` như hiện tại.
- Thành viên kết nối MCP qua HTTP + API key (luồng hiện có). Giai đoạn sau: MCP OAuth, mở trình duyệt
  đăng nhập, không còn key để copy.

### 9.8 Renderer

- **Tải Chromium ở chế độ nền** (người dùng chốt): `init` xong ngay khi có app và Postgres, rồi tải
  Chromium ở chế độ nền. Design HTML là đường chính của dev solo nên gần như ai cũng cần nó sớm; không hoãn
  tới lần tạo design đầu tiên, vì khi đó tải ~100 MB sẽ rơi vào giữa một lời gọi MCP và có thể timeout.
  Gọi tới lúc chưa tải xong thì app báo rõ "đang tải renderer, thử lại sau ít phút", không treo.
- **Local:** Chromium chạy trên máy người dùng qua Playwright server do launcher bật; app vẫn
  `chromium.connect`. Chặn mạng như hiện tại (route interception, chỉ host trong danh sách cho phép).
  HTML là của chính người dùng trên máy của họ.
- **Team:** có Docker thì launcher kéo image renderer và chạy như hiện tại (loopback, cách ly). Không có
  Docker thì **tắt riêng design HTML**: app báo rõ "design HTML tắt trên server này vì chưa có renderer
  cách ly", phần khác chạy bình thường. Không bao giờ chạy Chromium trên host của server team.

### 9.9 Agent kit

- **`screen-spec-setup`** thêm câu hỏi đầu: "Chỉ máy này hay server của team?"
  - Local: skill cài CLI cho máy nếu chưa có rồi chạy `screen-spec init` (tải, khởi tạo, bật server,
    tạo user và key local; chạy lúc setup vì lần tải đầu vài trăm MB, để lúc harness spawn thì sẽ
    timeout), tạo project qua `create_project` nếu chưa có (người dùng chỉ đặt tên), ghi cấu hình kết nối
    và MCP config stdio gọi `screen-spec mcp` (9.4). Không key nào qua người dùng hay agent.
  - **Cấu hình local là riêng của máy** (quyết định của Claude sau builder check; sửa lúc lên plan):
    project id local chỉ có nghĩa trên máy này, và repo có thể đang được người khác dùng ở chế độ team.
    Chế độ local ghi **`.screen-spec.json` cùng tên** với dạng `{"version": 1, "mode": "local",
    "projects": [...]}` và thêm nó vào `.git/info/exclude` (không vào `.gitignore` vì file đó được
    commit). Giữ cùng tên vì 17 skill của kit dùng tên này làm dấu bật; đổi tên thì phải sửa và thử lại
    cả 17 skill. Repo đã **commit** `.screen-spec.json` (cấu hình team) thì setup từ chối chế độ local
    và nói rõ lý do. MCP config ở phạm vi riêng (Claude Code scope `local`, Codex/OpenCode scope user).
  - Team: giữ luồng hiện tại (URL, key trong env var). Chọn project từ `list_projects` sau khi đã kết
    nối, thay vì bắt người dùng copy id.
  - Đoạn "No server yet → Quick Start, docker compose up" thay bằng nhánh local.
- **`spec-driver`** phải hiểu dạng local (`mode: "local"`, không `server` URL, không `keyEnv`) bên cạnh
  dạng team hiện có. Các skill khác chỉ kiểm file có tồn tại hay không, nên không phải sửa.
- **Skill mới `screen-spec-server`** cho người dựng server team: chạy lệnh qua SSH khi máy có SSH vào
  server, mỗi lệnh hỏi xác nhận trước; mở cổng qua `aws` CLI nếu có, không thì hướng dẫn; DNS và GitHub
  OAuth App thì hướng dẫn với giá trị đúng rồi kiểm tra (`dig`, `curl`). Setup gợi ý skill này khi người
  dùng chọn team mà chưa có server.
- **Installer của kit** giữ nguyên lời hứa không ghi MCP config.
- Phiên bản: CLI cài cho cả máy (9.4); skill setup biết phiên bản CLI tối thiểu tương thích với kit và
  đề nghị nâng cấp khi máy đang có bản cũ hơn.

### 9.10 Đường cũ giữ nguyên

Chạy từ source (`pnpm dev`, `docker compose`, `.env`, `docs/deployment.md`) vẫn chạy và được giữ cho
contributor và deploy tùy biến (subpath sau nginx dùng chung, như EC2 hiện tại của người dùng). Docs
chuyển sang mục "nâng cao". README và `docs/getting-started.md` dẫn người dùng mới vào CLI trước.

### 9.11 Chuyển local lên team

- Giai đoạn đầu: chuyển **toàn bộ** instance local vào server team **còn trống**, dựa trên định dạng
  instance backup hiện có. Cần công cụ dump vì Postgres nhúng không có `pg_dump` (11).
- User local (admin local) phải được ánh xạ sang một user thật trên team (vd. người chạy lệnh).
- Ghép vào server đã có dữ liệu: ngoài phạm vi (3).

### 9.12 Figma plugin

Quyết định của Claude sau builder check: plugin hiện ghi cứng URL server lúc build
(`FIGMA_PLUGIN_SERVER_URL`, `apps/figma-plugin/scripts/build.mjs`; manifest chỉ cho
`http://localhost:3000`) và app phát bản build qua `/api/figma-plugin/download`.

- **Team: hỗ trợ.** Team công ty có designer là người dùng Figma chính. Manifest và URL server của bản
  plugin tải về phải sinh lúc chạy theo domain của server.
- **Local: hỗ trợ theo cổng thật** đang chạy. Cổng lùi sang số khác thì plugin đã tải phải tải lại;
  UI nói rõ điều này. Figma là đường phụ ở local (người dùng chính là dev solo dùng design HTML).

### 9.13 Giai đoạn

1. **Local**: package, launcher, cầu nối, đăng nhập local, realtime URL lúc chạy, renderer local,
   Figma plugin theo cổng, nhánh local của `screen-spec-setup`, phát hành npm.
2. **Team**: `serve` (Caddy, `--behind-proxy`, systemd, wizard, `upgrade`, `--database-url`),
   backup/restore, renderer Docker hoặc tắt, Figma plugin theo domain, skill `screen-spec-server`.
3. **MCP OAuth** cho team.
4. **Chuyển local lên team** (`push`).

## 10. Quyết định của Claude (người dùng có thể sửa)

- Tên package: `screen-spec` (còn trống trên npm ngày 2026-11-14), để `npx screen-spec` gõ ngắn nhất; nếu bị lấy mất thì `@screen-spec/cli`. Lệnh vẫn là `screen-spec`.
- Thư mục dữ liệu local: `~/.screen-spec/`, một instance cho cả máy (không phải mỗi repo một DB); nhiều
  repo dùng nhiều project trong cùng instance.
- Tự tắt sau 30 phút không có request.
- Hệ điều hành giai đoạn 1: macOS (arm64, x64) và Linux (x64, arm64). Windows sau (đã thêm Windows x64 bởi `2026-11-16-cli-windows-design.md`).
- Postgres: `embedded-postgres` (Postgres thật, không phải sửa SQL nào; người dùng đồng ý sau khi xem số
  đo ở 13.2). PGlite (~3 MB) bị loại: một kết nối, chạy trong process, nên process realtime riêng không
  nghe được `pg_notify` và phần realtime (presence, cập nhật trực tiếp, chặn ghi đè) phải làm lại.
- Cổng local: cố định một cổng mặc định để link UI dễ nhớ, lùi sang cổng trống nếu đã bị chiếm; ghi vào
  `server.json`.

## 11. Để lại cho builder

- Cách đóng gói phụ thuộc native (`sharp`, `playwright-core`, Postgres) để một `npx` chạy đúng trên
  mọi nền tảng ở mục 10: khai làm dependency thật của package để npm cài theo nền tảng, hay
  `outputFileTracingIncludes`, hay build theo nền tảng trên CI. Bắt buộc có test chạy package đã
  đóng gói ngoài repo.
- Chạy migration không cần cả Prisma CLI trong package (hoặc kèm nó), miễn ghi đúng `_prisma_migrations`.
- Cơ chế đăng nhập local cụ thể trong ràng buộc 9.5.
- Cách đứng trước Next + realtime trên một cổng ở local (9.6).
- Khóa chống bật hai server, phát hiện lệch phiên bản giữa cầu nối và server.
- Công cụ dump/restore khi không có `pg_dump` (9.11): kèm binary, hay xuất logic bằng Prisma.
- Giảm dung lượng Postgres (symlink giải ra thành bản sao).
- Dịch vụ systemd, Caddy (kèm binary hay tải lúc `serve`).
- Thông báo lỗi người thường đọc được ở mọi chỗ hỏng: tải thất bại, cổng bị chiếm, thiếu Node.

### Đã quyết ở giai đoạn 2

- **D1 Backup định dạng 2 là xuất logic, không dùng `pg_dump`:** mỗi bảng một file `COPY` kèm danh sách cột, đọc trong một snapshot `REPEATABLE READ`; vì Postgres nhúng không có `pg_dump` và bản dump Postgres 18 không đọc được bằng `pg_restore` 17. `instance:import` đọc định dạng 1 và 2, CLI chỉ đọc 2.
- **D2 Caddy do `serve` tải về, không đóng kèm:** một phiên bản Caddy 2 cố định, `linux-amd64`/`linux-arm64`, SHA-512 ghi sẵn trong source, cất ở `<home>/bin/caddy-<version>/caddy`.
- **D3 Chế độ team là cùng thư mục data cộng `team.json`:** dịch vụ systemd chạy bằng chính user đó, có `CAP_NET_BIND_SERVICE` để Caddy nghe 80/443; có `team.json` thì các lệnh chỉ dành cho local từ chối.
- **D4 `serve` chỉ chạy trên Linux có systemd;** nơi khác từ chối bằng một câu.
- **D5 Image renderer** `ghcr.io/phucnguyen113/screen-spec-renderer:<phiên bản CLI>`, build từ `apps/renderer` khi phát hành; tag trùng phiên bản CLI vì client và server Playwright phải khớp đúng; `team.json.rendererImage` ghi đè được.
- **D6 Restore cần server đã dừng** và giữ khóa launcher suốt lúc chạy, để không server nào bật giữa chừng.
- **D7 Client secret GitHub OAuth không bao giờ là tham số dòng lệnh** (argv ai trên máy cũng đọc được): nhập ẩn trên terminal hoặc `--github-client-secret-file <path>`.
- **D8 Cổng phía trước của team cố định** (`team.json.port`, mặc định 3911) vì Caddy/nginx trỏ vào nó; cổng bị chiếm là lỗi, không lùi sang cổng khác.
- **D9 `serve` tự cài vào `<home>/runtime`** khi chạy từ chỗ khác (ví dụ `npx`) rồi chạy lại từ đó, để dịch vụ không trỏ vào cache của npx.
- Caddy chuyển `Host` không kèm cổng (`header_up Host {host}`), vì front proxy từ chối `Host` có cổng.
- Chạy lại `serve` giữ proxy đang dùng; `--caddy` / `--behind-proxy` để đổi.
- Các kiểm tra không có tác dụng phụ chạy trước bước tự cài, để máy không nhận được `serve` thì không phải chạy npm.
- Caddy hết giờ chờ health: wizard thử loopback; nếu server khỏe thì thoát 0 kèm cảnh báo domain không trả lời từ chính server.
- Có `--database-url-file` vì argv thì user khác trên máy nhìn thấy được.
- Renderer của team chỉ kéo image khi máy chưa có (tag là phiên bản CLI, không đổi nội dung).
- Workflow phát hành từ chối tag không khớp `package.json` hoặc phiên bản đã có trên npm.
- Không có Docker dùng được thì design HTML tắt (trạng thái renderer `disabled`), phần còn lại chạy bình thường.

## 12. Kiểm thử bắt buộc

- Chạy package đã đóng gói (không phải từ repo) trên mỗi nền tảng ở mục 10: khởi động nguội, harness
  thật (Claude Code headless) gọi được tool đọc và ghi qua cầu nối, server bật lại khi đã tắt.
- Web UI ở chế độ local: vào được không cần đăng nhập, realtime chạy, trang khác origin không dùng
  được phiên local.
- Cờ local trơ khi chạy `serve` và khi chạy từ source.
- `serve` trên một máy Linux sạch có domain: HTTPS, GitHub login, MCP qua HTTPS với key.
- Renderer: local render được; team có Docker render được; team không Docker báo tắt rõ ràng.
- Bộ test hiện có vẫn qua.

## 13. Câu hỏi đã trả lời

1. **Đăng nhập team:** BrSE/QA ở công ty có sẵn tài khoản GitHub, nên giữ GitHub OAuth cho team. Khách
   hàng đăng nhập xem spec chưa nằm trong kế hoạch; khi cần thì là việc riêng (mục 3).
2. **Dung lượng tải lần đầu:** đo trên darwin-arm64: app ~37 MB tải / ~94 MB trên đĩa, Postgres ~128 MB /
   ~325 MB, Chromium ~100 MB (ước lượng) / ~200 MB; tổng ~265 MB tải, ~620 MB trên đĩa, một lần cho mỗi
   máy. Giữ Postgres nhúng; `init` chờ ~165 MB, Chromium tải ở chế độ nền (9.8).
3. **Hạ tầng phát hành:** người dùng đồng ý image renderer đặt trên GitHub Container Registry và CI dùng
   runner macOS/Linux của GitHub Actions. Tên npm: `screen-spec` (còn trống ngày 2026-11-14), phát hành
   từ tài khoản npm của người dùng; nên giữ chỗ tên sớm.
