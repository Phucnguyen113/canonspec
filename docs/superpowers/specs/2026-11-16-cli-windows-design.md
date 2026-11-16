# Canonspec trên Windows: local mode và kết nối team

Ngày: 2026-11-16 · Trạng thái: đã duyệt design doc · Cỡ: project

## 1. Ý định và lý do

Người dùng không phải dev (BrSE, QA, PM) phần lớn dùng Windows, trong khi setup trên Windows lại là phần
cực nhất. Hiện `canonspec` chặn Windows hoàn toàn: `apps/cli/package.json` khai `"os": ["darwin", "linux"]`
(npm từ chối cài), `apps/cli/bin/canonspec.mjs` thoát ngay với `win32`, và skill `canonspec-setup` bảo
"on Windows, local mode is not available; offer the team setup". Quyết định "Windows sau" ở design CLI
(`2026-11-14-screen-spec-cli-design.md` §10) là Claude tự cắt phạm vi cho phase 1, không có lý do kỹ thuật
và chưa được cân với việc người dùng chính dùng Windows.

Các phụ thuộc nặng không cản Windows: `embedded-postgres` có `@embedded-postgres/windows-x64`, `sharp` và
`playwright-core` hỗ trợ Windows. Phần phải làm nằm trong code của chính CLI và kit, vốn giả định POSIX.

## 2. Mục tiêu

Một BrSE trên Windows 11 x64, máy chưa có Node, đã cài harness (Claude Code, Codex hoặc OpenCode), chạy skill
`canonspec-setup` và được dẫn tới chỗ dùng được, không phải hiểu Postgres hay PATH:

- **Dùng một mình (local):** cài Node nếu thiếu, cài `canonspec` vào `~/.canonspec`, harness tự bật server
  qua `canonspec mcp`, server tự tắt sau 30 phút rảnh, `canonspec ui --open` mở web UI đã đăng nhập, HTML
  design render được bằng Chromium local.
- **Trong team:** kết nối tới team server có sẵn bằng URL + API key, với hướng dẫn đặt biến môi trường đúng
  kiểu Windows.

Tiêu chí xong (chạy trên máy Windows thật của người dùng, máy sạch chưa có Node):
1. Setup local từ đầu tới cuối qua skill, trong Claude Code; tạo project, gọi MCP, mở UI, render HTML design.
2. Để server tự tắt sau 30 phút rảnh, gọi MCP lại: server bật lại và log Postgres **không** có crash recovery.
3. Khởi động lại máy, mở harness: mọi thứ vẫn chạy, dữ liệu còn nguyên.
4. `canonspec stop`, `upgrade`, `status`, `ui --open`, `project list/create` chạy đúng.
5. Gõ `cspec ui --open` trong một terminal mới (PowerShell và cmd) chạy được.
6. Setup team trên cùng máy: `list-projects` và `listProjects` qua MCP chạy được.
7. Không có cửa sổ console nào bật lên, không có hộp thoại firewall, không còn tiến trình mồ côi
   (`postgres.exe`, `node.exe`, `chrome.exe`) trong Task Manager sau khi stop.
8. Codex và OpenCode: ít nhất kết nối MCP local chạy được (kiểm tra trên cùng máy nếu có cài).
9. macOS và Linux không đổi hành vi; smoke CI hiện có vẫn xanh.

## 3. Ngoài phạm vi

- `canonspec serve` (team server) trên Windows: vẫn chỉ Linux (systemd, Caddy). Windows chỉ cần local và
  phía thành viên team.
- Windows ARM64: `embedded-postgres` không có binary. CLI báo rõ "Windows ARM chưa hỗ trợ local mode; dùng
  team setup" thay vì lỗi khó hiểu.
- Bộ cài `.exe` / Node SEA / bundle sẵn Node.
- WSL, Docker Desktop.
- Người không có harness nào (chỉ dùng web UI): không đổi gì.

## 4. Không được xảy ra (anti-goals)

Dù chạy được về kỹ thuật, các điều sau vẫn là hỏng:
- Cần quyền admin ở bất kỳ bước nào: không UAC, không "Run as administrator", không Developer Mode, không đổi
  chính sách hệ thống. Laptop công ty của BrSE/QA thường không có quyền admin.
- Cửa sổ console đen bật lên khi harness spawn MCP hoặc server tự bật/tắt.
- Hộp thoại Windows Defender Firewall khi server mở cổng.
- Sửa PATH hoặc biến môi trường của người dùng mà không nói trước và không được đồng ý.
- Postgres bị kill cứng ở mỗi lần tự tắt.
- Thay đổi làm hỏng hoặc đổi hành vi trên macOS/Linux.

## 5. Ràng buộc

- Node 22.12 trở lên (giữ nguyên `engines`).
- Chỉ Windows x64.
- Tên sau rename: `canonspec`/`cspec`, `CANONSPEC_*`, `~/.canonspec`, skill `canonspec-setup`. Test
  `apps/cli/tests/repo-product-name.test.mjs` chặn tên cũ.
- Người dùng có máy Windows thật để kiểm tra thủ công; Claude không có. CI dùng runner `windows-latest`.
- Một tarball npm dùng chung mọi nền tảng như hiện nay: bản build đã tách gói native (`sharp`,
  `playwright-core`) ra để npm cài theo nền tảng (`lib/externals.mjs`); Windows dùng chung cơ chế đó.
- Không lock người dùng vào một cách: lệnh tay (`npx canonspec init`) vẫn phải chạy được, không chỉ qua skill.

## 6. Cách làm

Đã cân ba hướng:

| Hướng | Đánh đổi | Kết luận |
|---|---|---|
| **Port CLI chạy trực tiếp trên Windows**, giữ embedded Postgres, thêm nhánh Windows cho các chỗ giả định POSIX | Phải sửa nhiều điểm nhỏ trong CLI và kit; cần máy Windows thật để kiểm | **Chọn** |
| WSL2 | Cần bật ảo hoá, quyền admin, có khi phải khởi động lại máy; đường dẫn file giữa hai hệ gây rối | Loại: chính là kiểu setup cực mà mục tiêu muốn tránh |
| Docker Desktop | Nặng, cần admin, công ty lớn phải mua license | Loại |

Cho chuyện Node: đã cân thêm việc đóng gói `.exe` tự chạy (không cần Node). Loại vì không có chữ ký số thì
SmartScreen cảnh báo "Windows protected your PC", đáng sợ hơn bước cài Node với người không phải dev, và tốn
công build/ký riêng.

Đã cân thêm việc Canonspec tự mang một bản Node riêng (`~/.canonspec/node`) để miễn nhiễm với việc người dùng
đổi phiên bản Node. Người dùng loại: làm như các công cụ npm khác (GitNexus khai `engines`, không tự cài Node,
người dùng tự dùng đúng phiên bản), chỉ cài Node khi máy chưa có, còn người dùng tự đổi phiên bản thì báo lỗi rõ
là đủ.

Người dùng chọn: port trực tiếp; phạm vi gồm cả local lẫn team; Node bắt buộc; máy chưa có Node thì agent cài
hộ, **cài riêng cho user không cần admin** (bản zip chính thức, không `winget`/MSI) và **phải cấu hình PATH** để
`node`/`npm`/`npx` chạy được sau đó; người dùng tự đổi phiên bản Node thì chỉ cần báo lỗi rõ.

## 7. Thiết kế

### 7.1 Cài Node và PATH (trong skill `canonspec-setup`)

Người dùng nhấn mạnh: cài Node xong mà không cấu hình PATH thì `node`, `npm`, `npx` báo lỗi. Có hai lớp vấn đề:
bộ cài có thể không thêm PATH (cài user-scope, hoặc PATH đã bị sửa), và kể cả khi có thì harness đang chạy và
mọi lệnh nó spawn vẫn giữ PATH cũ cho tới khi khởi động lại.

Trên Windows, skill:
1. Kiểm tra `node --version`.
   - **Không có Node** → nói sẽ cài gì, được đồng ý thì tải bản zip Node LTS (22.x trở lên) chính thức từ
     nodejs.org, kiểm tra checksum với `SHASUMS256.txt`, giải nén vào `%LOCALAPPDATA%\Programs\nodejs`. Không cần
     admin, không UAC. Việc tải chạy bằng PowerShell (máy chưa có Node).
   - **Có Node nhưng dưới 22.12** → không tự cài. Báo phiên bản đang có, đường dẫn của nó, và yêu cầu 22.12 trở
     lên; nếu nhận ra trình quản lý phiên bản (nvm-windows, fnm, Volta) thì gợi ý lệnh của nó. Không cài thêm Node:
     PATH cấp máy (Node MSI) luôn đứng trước PATH cấp user, nên bản cài thêm không bao giờ là `node` (sửa khi viết plan,
     người dùng đồng ý 2026-11-16).
2. Đảm bảo PATH (chỉ khi agent vừa cài): thêm `%LOCALAPPDATA%\Programs\nodejs` (có `node.exe`, `npm.cmd`,
   `npx.cmd`) và `%APPDATA%\npm` vào PATH **cấp user** bằng `[Environment]::SetEnvironmentVariable('Path', …,
   'User')` trong PowerShell, nối vào chứ không ghi đè, nói trước cho người dùng. Không dùng `setx` (cắt PATH
   dài quá 1024 ký tự).
3. Trong phiên hiện tại harness vẫn giữ PATH cũ: dùng đường dẫn tuyệt đối của `node.exe`/`npm.cmd` cho các bước
   còn lại, để setup chạy tiếp không cần khởi động lại giữa chừng.
4. Cuối setup, nhắc người dùng thoát hẳn và mở lại harness (và terminal hoặc VS Code đã mở harness), để PATH mới
   có hiệu lực. Bước kiểm tra cuối (MCP chạy được) chỉ làm sau lần mở lại đó.

**Đổi phiên bản Node về sau** (nvm, fnm, Volta, gỡ hoặc nâng Node): Canonspec không tự xử lý, chỉ báo lỗi rõ
(§7.2). Đây cũng là cách GitNexus làm: khai `engines`, MCP config trỏ vào lệnh chạy bằng `node` trên PATH.

### 7.2 Gói và lệnh `canonspec`

- `package.json`: `"os"` thêm `win32`. `bin/canonspec.mjs`: cho Windows x64 chạy; Windows ARM64 báo câu riêng
  ở §3.
- Cài vào `~/.canonspec/runtime` như cũ (`%USERPROFILE%\.canonspec`).
- **MCP config trên Windows**: `command` là `node` (tìm theo PATH, giống macOS/Linux đang chạy `.bin/canonspec`
  với `#!/usr/bin/env node`), `args` là đường dẫn tuyệt đối tới `bin/canonspec.mjs` trong runtime, rồi `mcp`.
  Không ghi đường dẫn tuyệt đối của một bản Node cụ thể (người dùng đổi hoặc gỡ phiên bản là hỏng), không qua
  `.cmd` (harness spawn `.cmd` cần `cmd /c` và hay lỗi). macOS/Linux giữ nguyên `.bin/canonspec`.
- **Báo lỗi phiên bản Node rõ** (mọi nền tảng): câu chặn ở `bin/canonspec.mjs` hiện chỉ nói "supports macOS and
  Linux with Node 22.12 or newer". Đổi thành câu nói phiên bản đang chạy, đường dẫn `process.execPath`, yêu cầu
  22.12 trở lên, và cách sửa (chuyển phiên bản rồi mở lại harness, hoặc chạy lại skill `canonspec-setup`). Khi
  chạy dưới `canonspec mcp`, câu này ra stderr, harness ghi vào log MCP; bước kiểm tra của skill
  `canonspec-setup` phải nhận ra trường hợp này (MCP không kết nối được) và chạy `node --version` để chỉ ra nguyên
  nhân. Không có `node` trên PATH thì harness báo không spawn được; skill cũng nhận ra trường hợp này.
- **Lệnh gõ tay (`canonspec`, `cspec`):** thay cho symlink, ghi shim `canonspec.cmd`, `cspec.cmd` (và bản
  không đuôi cho Git Bash nếu cần) vào một thư mục đã có trong PATH của user, ưu tiên `%APPDATA%\npm` (có sau
  §7.1). Giữ quy tắc hiện có của `lib/shortcuts.mjs`: không tạo thư mục mới trên PATH, không đè lệnh của thứ
  khác, báo tên nào bị bỏ qua.
- Gọi `npm` từ CLI (`init` tự cài, `upgrade`): trên Windows `npm` là `npm.cmd`, Node mới không cho spawn `.cmd`
  thiếu `shell`. Gọi được npm một cách an toàn trên Windows.

### 7.3 Vòng đời tiến trình

Windows không có signal POSIX; `process.kill()` là tắt cứng.

- **Dừng launcher** (`canonspec stop`, `upgrade`, tự tắt sau 30 phút): phải chạy đường dọn dẹp bình thường của
  launcher (dừng realtime, Next, renderer; tắt sạch Postgres; xoá pid/port trong `server.json`; nhả lock).
  Cần một kênh dừng không dựa vào SIGTERM.
- **Postgres:** trên Windows `embedded-postgres` tắt bằng `taskkill /f /t` (kill cứng, mỗi lần tự tắt sẽ gây
  crash recovery). Phải tắt sạch, ví dụ `pg_ctl stop -m fast`. Ngoài ra `postgres.exe` từ chối chạy khi tiến
  trình mang quyền admin (terminal "Run as administrator", hoặc UAC tắt); `pg_ctl start` tự hạ quyền nên tránh
  được. Builder kiểm tra gói Windows của embedded-postgres có `pg_ctl.exe` không và chọn cách bật/tắt.
- **Postgres mồ côi** (launcher bị kill cứng): hiện nhận diện bằng `/proc` hoặc `lsof` (cwd của tiến trình).
  Trên Windows cần cách khác để chắc pid trong `postmaster.pid` đúng là postmaster của thư mục dữ liệu này
  trước khi tắt nó.
- **Lock và nhận diện tiến trình** (`lib/state.mjs`): hard link dùng được trên NTFS. Nhận diện tiến trình hiện
  dùng `ps -o lstart` hoặc `/proc`; Windows cần cách đọc thời điểm tiến trình bắt đầu (hoặc tương đương) để
  không nhầm pid bị dùng lại. Thiếu được thì code hiện đã có nhánh "chỉ dựa vào pid còn sống".
- **Không cửa sổ console:** mọi spawn (bridge → launcher detached, launcher → children, renderer) dùng
  `windowsHide`.
- **Không mồ côi:** sau khi dừng không còn `postgres.exe`, `node.exe`, `chrome.exe` của Canonspec.

### 7.4 Bản build app và symlink

`lib/externals.mjs` dựng lại các symlink của cây pnpm trong Next standalone mỗi lần launcher bật. Symlink trên
Windows cần Developer Mode hoặc admin (vi phạm §4). Dùng junction cho thư mục (không cần quyền). Đường dẫn
trong manifest đang ghi kiểu POSIX; phải đổi đúng sang đường dẫn Windows.

Cây `node_modules` của pnpm rất sâu; builder đo đường dẫn dài nhất dưới
`C:\Users\<tên dài>\.canonspec\runtime\…` và xử lý nếu vượt giới hạn 260 ký tự ở bất kỳ bước nào (npm giải nén,
Next, Chromium).

### 7.5 Các điểm nhỏ khác

- Mở trình duyệt (`lib/commands.mjs`, `ui --open`): dùng cách mở file của Windows thay cho `open`/`xdg-open`,
  token vẫn chỉ nằm trong file `open-ui.html`, không ra argv.
- Quyền file (`0o600`/`0o700`): bị bỏ qua trên Windows. `%USERPROFILE%` mặc định chỉ user đó (và
  SYSTEM/Administrators) đọc được; chấp nhận, ghi rõ trong code.
- Mọi cổng local chỉ bind `127.0.0.1` (tránh hộp thoại firewall); builder xác nhận cả Postgres, Next, realtime,
  renderer, front proxy.
- Tải Chromium vào `~/.canonspec/browsers` chạy được trên Windows.

### 7.6 Skill `canonspec-setup` và `config.mjs`

- Bỏ câu "there is no Windows support"; thêm nhánh Windows cho phần local (§7.1, §7.2) và phần team.
- Lệnh trong skill hiện viết cho bash (`~`, `$HOME`). Claude Code trên Windows chạy lệnh qua Git Bash, Codex qua
  PowerShell. Lệnh phải chạy được ở cả hai, hoặc chuyển phần phụ thuộc shell vào script Node của skill.
- `writeLocalMcpConfigs`: nhận được cặp `node.exe` + script trên Windows thay cho một `cliPath`. Gọi `claude mcp
  add-json` phải chạy được cả khi `claude` là `claude.exe` (native installer) lẫn `claude.cmd` (cài qua npm);
  không được thì dùng snippet dự phòng như hiện có.
- **Team trên Windows:** thay dòng `export NAME=…` bằng hướng dẫn Windows mà người dùng tự làm (key không qua
  agent, giữ quy tắc hiện có): giao diện "Edit environment variables for your account", hoặc một dòng PowerShell
  đặt biến cấp user. Sau đó thoát hẳn và mở lại harness (và terminal/VS Code đã mở nó).

### 7.7 CI

Thêm `windows-latest` (x64) vào ma trận smoke của `cli-release.yml`, có tải Chromium và render HTML design
như các máy khác. Unit test của `apps/cli` chạy được trên Windows ở những phần có nhánh Windows.

## 8. Rủi ro

- Không có máy Windows trong vòng làm việc của Claude: mọi hành vi "thật" (UAC, console, Defender, harness
  spawn) chỉ kiểm được trên máy người dùng. Plan phải có checklist kiểm tra thủ công theo §2.
- Windows Defender quét vài trăm MB khi cài lần đầu có thể làm `npm install` rất chậm; skill phải chờ đủ lâu như
  hiện đã dặn.
- MCP chạy bằng `node` trên PATH của harness, nên PATH lúc harness khởi động quyết định phiên bản (mở harness từ
  một terminal đã `nvm use 18` là lỗi). Chấp nhận, vì người dùng chọn báo lỗi rõ thay vì tự xử lý; lỗi đó chỉ
  thấy được trong log MCP, nên skill phải chẩn đoán được.

## 9. Quyết định của Claude (người dùng có thể sửa)

- Đặt PATH bằng API của PowerShell ở cấp user, không dùng `setx`, không sửa PATH cấp máy.
- MCP config trên Windows dùng `node` trên PATH + đường dẫn tuyệt đối tới script; macOS/Linux không đổi.
- Node có sẵn nhưng quá cũ: chỉ báo lỗi kèm cách nâng cấp, không cài thêm (xem §7.1).
- Shim `.cmd` đặt ở `%APPDATA%\npm` (đã có trên PATH sau §7.1, hoặc do bộ cài Node chính thức thêm sẵn); shim
  chạy `node` trên PATH như MCP config. Không có thư mục phù hợp thì in gợi ý như `lib/shortcuts.mjs` hiện làm.
- Thử trên máy Windows trước khi publish: build tarball, cài bằng `CANONSPEC_INSTALL_SPEC` (biến test đã có), kit
  lấy từ bản clone repo. Gói npm chưa publish lần nào, nên Windows có từ bản phát hành đầu tiên.
- Postgres phải tắt sạch trên Windows (không chấp nhận kill cứng của embedded-postgres).
- Chỉ Windows x64; ARM64 báo rõ và gợi ý team setup.
- Kiểm tra thủ công chính bằng Claude Code; Codex/OpenCode kiểm nếu máy có cài.

## 10. Để lại cho builder

- Kênh dừng launcher không dùng signal (HTTP nội bộ có xác thực, file yêu cầu dừng, IPC…).
- Cách bật/tắt Postgres trên Windows (pg_ctl hay cách khác) và cách nhận diện postmaster mồ côi.
- Cách đọc định danh tiến trình trên Windows cho lock.
- Cách gọi `npm` và `claude` (`.cmd`) an toàn từ Node.
- Junction và chuyển đổi đường dẫn trong `externals.mjs`; xử lý đường dẫn dài nếu đo thấy vượt.
- Shim cho Git Bash (file không đuôi) có cần không.
- Cách viết lệnh trong skill để chạy được trong cả Git Bash lẫn PowerShell.
- Thứ tự làm. Gợi ý: phần team (nhỏ, chỉ skill) và cài Node/PATH trước, rồi local mode.
