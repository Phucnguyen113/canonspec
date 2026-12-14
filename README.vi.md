<div align="center">

<img src="docs/images/readme/logo.svg" width="72" height="72" alt="Logo Canonspec">

# Canonspec

**Một nơi cho spec màn hình: mục spec ghim vào thiết kế, quy tắc nghiệp vụ, tiêu chí nghiệm thu, lịch sử và việc duyệt. Agent làm việc trên chúng cùng bạn.**

[![npm](https://img.shields.io/npm/v/canonspec?color=10b981&label=npm)](https://www.npmjs.com/package/canonspec)
[![CI](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml/badge.svg)](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981)](LICENSE)
![Node 22.12+](https://img.shields.io/badge/node-%E2%89%A522.12-339933)
![macOS | Linux | Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)

[Vì sao](#vì-sao-có-canonspec) · [Bắt đầu nhanh](#bắt-đầu-nhanh) · [Skill](#skill-cho-agent) · [Web app](#trong-web-app) · [Server cho nhóm](#server-cho-nhóm) · [Tài liệu](#tài-liệu) · [English](README.md)

<img src="docs/images/readme/viewer-vi.png" alt="Bấm vào ô mật khẩu của màn đăng ký thì spec của nó hiện ra: bắt buộc, 8 đến 72 ký tự, các thông báo lỗi. Phần còn lại của màn bị làm mờ." width="900">

</div>

## Vì sao có Canonspec

### Làm cho khách hàng thì sự thật nằm ngoài repo

Ở công ty làm phần mềm cho khách hàng, các quyết định về cách sản phẩm chạy đã có từ trước khi developer vào việc. Khách hàng đã duyệt một bộ màn hình. Mỗi màn có spec ghi rõ từng trường: bắt buộc hay không, giới hạn bao nhiêu, thông báo lỗi là gì, bấm vào thì chuyện gì xảy ra. Developer code theo spec đó, QA test theo spec đó, và khách nghiệm thu bằng cách đối chiếu hai bên.

Spec đó thường nằm trong file Excel để cạnh file thiết kế. Dòng 14 ghi "Mật khẩu: bắt buộc, 8 đến 72 ký tự", người đọc phải tự dò xem đó là ô nào trên màn nào, các bản sao lệch nhau dần mỗi khi spec thay đổi, và sau này không ai nói được vì sao một màn đã duyệt lại bị sửa.

### Sản phẩm của chính bạn: quy tắc nằm trong đoạn chat

Không phải ai cũng làm cho khách hàng. Khi bạn tự xây sản phẩm của mình cùng agent, bạn là người quyết định nó chạy thế nào, và các quyết định đó chồng lên nhau qua từng tuần: ai được huỷ lịch và huỷ trước bao lâu, form cần những trường nào, danh sách rỗng thì hiện gì. Chúng được chốt trong đoạn chat, trong tài liệu thiết kế hoặc chỉ trong đầu bạn, và phiên làm việc mới bắt đầu mà không có chúng. Một tháng sau, agent thêm tính năng mới không có cách nào biết nó đang phá một quy tắc bạn đã chốt từ tuần đầu, và bạn chỉ phát hiện khi thứ tưởng đã xong bỗng không chạy nữa.

### Canonspec là nơi duy nhất giữ spec

Dù quyết định đến từ khách hàng hay từ chính bạn, Canonspec giữ chúng ở một chỗ. Mỗi mục spec được ghim vào đúng phần thiết kế nó mô tả, viết bằng các ngôn ngữ của project (tiếng Anh, tiếng Việt, tiếng Nhật và nhiều ngôn ngữ khác), và duyệt theo từng màn. Thay đổi trên màn đã duyệt đi qua một change request, và mọi phiên bản đều được giữ lại. Khách hàng mở chính bản spec đó dưới dạng file HTML và bấm vào để xem. Một agent LLM (Claude Code, Codex CLI, OpenCode) làm việc trên spec cùng bạn qua các tool MCP, CLI `canonspec` và bảy skill: viết và sửa mục spec, ghi câu hỏi cho khách, viết test case và ghi kết quả test.

| Người đọc | Nhận được gì |
|---|---|
| 🧑‍💻 **Bạn, khi tự xây sản phẩm của mình** | Các quy tắc bạn đã chốt, giữ theo từng màn, kèm lịch sử. Một lệnh trên máy bạn, không cần tài khoản |
| 🧑‍💼 **Nhóm viết spec** (BrSE, PM, BA, designer) | Web app để ghim mục spec lên thiết kế, viết bằng một hoặc nhiều ngôn ngữ và duyệt theo từng màn |
| 📨 **Khách hàng** | Mỗi màn một file HTML, hoặc cả project trong một file ZIP, mở được bằng trình duyệt bất kỳ khi không có mạng |
| 🤖 **Agent LLM** (Claude Code, Codex CLI, OpenCode) | MCP server và CLI với đúng các spec và thiết kế đó, cùng bảy skill cho spec, change request, Q&A với khách và QA |

## Cho team offshore

Trong dự án làm cho khách, tài liệu chính là hợp đồng: khách duyệt tài liệu đặc tả màn hình, hỏi đáp qua bảng Q&A, và nghiệm thu dựa trên đặc tả kiểm thử. Tất cả nằm trong Excel. Canonspec giữ chúng ở một chỗ, còn agent làm phần giấy tờ:

| Tài liệu | Canonspec làm gì |
|---|---|
| 画面設計書 (đặc tả màn hình) | Một workbook gồm danh sách màn; mỗi màn một sheet với ảnh thiết kế có đánh số, mọi mục spec (đúng cột của chức năng import, nên nhập lại được), quy tắc nghiệp vụ; cuối cùng là lịch sử thay đổi. Lệnh `canonspec excel --kind spec`. |
| 質問管理表 (bảng Q&A) | Khi viết spec, agent ghi những điểm yêu cầu còn bỏ ngỏ thành câu hỏi (Q-n) thay vì tự đoán. Gửi các câu còn mở bằng Excel (`canonspec excel --kind qa --open-only`), rồi nhập lại file khách đã điền (`canonspec qa-import <file>`). Agent áp từng câu trả lời vào spec rồi đóng câu hỏi. Câu hỏi còn mở hiện trên danh sách màn và trong spec mà agent đọc, với ghi chú "chưa chốt". |
| テスト仕様書 (đặc tả kiểm thử) | Mỗi tiêu chí nghiệm thu là một dòng, có cột kết quả, ngày test, người test, mã bug, kèm sheet tổng hợp tự tính (`canonspec excel --kind test`). Kết quả của QA nhập ngược lại được (`canonspec test-import <file>`). Case NG hiện trên danh sách màn và trong spec mà agent đọc. Tiêu chí nào viết trước khi spec của mục nó kiểm tra bị đổi thì được đánh dấu cần xem lại. |

Các file này cũng tải được từ trang export và trang Q&A của dự án. Chữ trong file theo ngôn ngữ chính của dự án (Nhật, Việt hoặc Anh).

## Tóm tắt

<table>
<tr>
<td width="50%" valign="top">

### 📍 Spec nằm ngay trên thiết kế
Bấm vào một ô, quy tắc của nó mở ra bên cạnh, phần còn lại của màn mờ đi. Quy tắc thuộc về cả màn là quy tắc nghiệp vụ (`BR-n`), còn quy tắc dùng trên nhiều màn chỉ viết một lần thành spec dùng chung (`CS-xx`).

</td>
<td width="50%" valign="top">

### 🤖 Agent làm việc trên spec
Agent viết mục spec và thiết kế HTML, ghi câu hỏi cho khách, viết và chạy test case, ghi kết quả. Màn đã duyệt bị khoá: muốn sửa phải qua một change request do con người duyệt.

</td>
</tr>
<tr>
<td valign="top">

### 🎨 Không cần designer
Agent có thể phác thảo một màn bằng file HTML ngay trong repo. Sau khi bạn duyệt, Canonspec render nó và các mục spec được ghim lên. Khung Figma và ảnh thường cũng dùng được.

</td>
<td valign="top">

### 📦 Gửi khách một file là đủ
Mỗi file xuất tự mang theo viewer, mọi ngôn ngữ của project và ảnh thiết kế, nên khách mở thẳng từ file đính kèm email, không cần server nào.

</td>
</tr>
<tr>
<td valign="top">

### ⚡ Một lệnh trên máy cá nhân
Trên macOS, Linux hay Windows đều chỉ cần Node.js: không Docker, không phải cài database, không tạo tài khoản. Dữ liệu nằm trong `~/.canonspec/` (trên Windows là `%USERPROFILE%\.canonspec`), mọi cổng chỉ lắng nghe trên `127.0.0.1`.

</td>
<td valign="top">

### 👥 Một lệnh cho server của nhóm
`canonspec serve` cài HTTPS, đăng nhập GitHub và service systemd trên một máy Linux, để cả nhóm duyệt và bình luận ở cùng một chỗ.

</td>
</tr>
</table>

## Cách hoạt động

```mermaid
flowchart LR
    D["Thiết kế<br/>file HTML · khung Figma · ảnh"] --> S["Mục spec<br/>ghim vào từng vùng<br/>bằng các ngôn ngữ của project"]
    S --> R{"Duyệt<br/>nháp → đã duyệt"}
    R --> E["File HTML<br/>gửi khách hàng"]
    R --> M["MCP server"]
    M <--> A["Agent LLM<br/>skill Canonspec · CLI"]
    A -. "phác thảo thiết kế HTML,<br/>viết mục spec" .-> S
```

## Bắt đầu nhanh

Cần macOS, Linux hoặc Windows x64, [Node.js](https://nodejs.org) 22.12 trở lên, và Claude Code, Codex CLI hoặc OpenCode. Windows ARM64 chỉ dùng được cài đặt cho nhóm. Server của nhóm (`canonspec serve`) chỉ chạy trên Linux.

**1. Cài skill Canonspec**, mỗi máy một lần, theo cách của agent bạn dùng (ba cách này cũng có ở phần [Skill cho agent](#skill-cho-agent)):

```text
/plugin marketplace add Phucnguyen113/canonspec     # Claude Code
/plugin install canonspec@canonspec
```

```bash
codex plugin marketplace add Phucnguyen113/canonspec    # Codex
codex plugin add canonspec@canonspec

npx -y canonspec-sync skills install --agent opencode --global   # OpenCode (thư mục của user; --agent agents cho agent không dùng plugin)
```

**Máy Windows chưa có Node?** Bước setup (bước 2) sẽ tự cài Node 22 cho user Windows của bạn, không cần quyền administrator.

**2. Mở dự án trong agent và nhờ:**

> Set up Canonspec for this repo.

Khi agent hỏi *"this machine only, or your team's server?"*, trả lời **this machine only** (chỉ máy này). Agent sẽ cài lệnh `canonspec`, chạy nó, nhờ bạn chọn hoặc đặt tên project, rồi tự kết nối. Lần đầu phải tải vài trăm MB nên sẽ mất vài phút.

**3. Mở một phiên mới của agent** (với Claude Code: thoát rồi chạy lại `claude`, hoặc chạy `/clear`) và nhờ chạy setup thêm lần nữa. Lần này agent kiểm tra kết nối đã hoạt động chưa. Sáu skill còn lại chỉ nạp trong repo có `.canonspec.json`, file mà setup vừa tạo, nên phiên mới mới có chúng.

**4. Mở web app:**

```bash
cspec ui --open
```

`cspec` là tên ngắn của `canonspec`. Nếu shell chưa tìm thấy lệnh, dùng đường dẫn đầy đủ `~/.canonspec/runtime/node_modules/.bin/canonspec`. Trên Windows, hãy mở một cửa sổ PowerShell hoặc Command Prompt mới trước: setup đặt `cspec` và `canonspec` vào `%APPDATA%\npm`, và các cửa sổ mở từ trước không thấy hai lệnh này. Link này tự đăng nhập cho trình duyệt, nên không có mật khẩu nào phải nhớ. Canonspec tự chạy khi agent cần và tự dừng sau 30 phút không dùng.

Không muốn dùng agent? Chạy `npx canonspec init` để cài và khởi động trực tiếp. Toàn bộ lệnh, cách sao lưu và gỡ cài đặt có trong [`apps/cli/README.md`](apps/cli/README.md) (tiếng Anh).

## Skill cho agent

Bảy skill dạy agent cách làm việc trên một spec Canonspec. Sáu skill chỉ nạp trong repo có file `.canonspec.json`; `setup` nạp ở bất cứ đâu và tạo file này, và bên dưới agent dùng tool MCP hoặc CLI `canonspec`. Skill nào công việc không cần thì không được nạp.

| Skill | Làm gì |
|---|---|
| `spec` | Viết và mở rộng spec của các màn (tổng quan, luồng, mục spec, quy tắc nghiệp vụ, tiêu chí nghiệm thu), phác thảo thiết kế HTML và ghim mục spec vào đó, đưa app hoặc file spec có sẵn vào Canonspec |
| `change-request` | Sửa spec đã duyệt: mở lại các màn, sửa, rồi gửi duyệt lại thành một change request |
| `client-qa` | Q&A với khách hàng: ghi câu hỏi, ghi nhận và áp dụng câu trả lời, gửi bảng Q&A |
| `test-cases` | Viết test case và checklist theo template của chính team (hoặc template mặc định) |
| `test-run` | Chạy các dòng của checklist trên trình duyệt thật và ghi kết quả từng dòng vào checklist |
| `test-results` | Nhập kết quả QA gửi về, đối chiếu với tiêu chí nghiệm thu và theo dõi các ca lỗi |
| `setup` | Kết nối repo với Canonspec, trên máy này hoặc trên server của nhóm, và kiểm tra kết nối |

Cài theo cách của agent bạn dùng:

| Agent | Lệnh |
|---|---|
| Claude Code | `/plugin marketplace add Phucnguyen113/canonspec`, rồi `/plugin install canonspec@canonspec` |
| Codex | `codex plugin marketplace add Phucnguyen113/canonspec`, rồi `codex plugin add canonspec@canonspec` |
| OpenCode và agent khác đọc thư mục skill | `canonspec skills install --agent opencode` hoặc `--agent agents`, thêm `--global` để cài vào thư mục của user. Không có CLI đầy đủ: `npx -y canonspec-sync skills install --agent opencode` |

Chi tiết và các tuỳ chọn khác: [`apps/skills/README.md`](apps/skills/README.md) và [`apps/cli/README.md`](apps/cli/README.md#skills-for-opencode-and-other-agents) (tiếng Anh).

Vài quy tắc áp dụng ở mọi skill:

- Màn đang chờ duyệt hoặc đã duyệt thì bị khoá. Agent không ghi gì vào đó mà để lại bình luận, hoặc mở một change request.
- Spec dùng chung không bao giờ bị sửa từ một màn.
- Các vị trí ghim do agent xác nhận được gắn nhãn "Agent xác nhận" để người kiểm tra lại trước khi duyệt.
- Nội dung spec viết bằng ngôn ngữ gốc của project, và agent không bao giờ dịch đè lên nội dung có sẵn.

Kiểm thử trên trình duyệt cần một công cụ điều khiển trình duyệt trong harness, cài một lần; lần đầu cần, `test-run` sẽ đề nghị thêm Playwright MCP.

<details>
<summary><b>MCP server</b>: những gì mọi MCP client làm được</summary>

<br>

Canonspec cung cấp MCP ở `/api/mcp` trên server nhóm, hoặc qua `canonspec mcp` trên máy cá nhân. Các tool gồm:

| Nhóm | Tool |
|---|---|
| Đọc | `list_projects`, `list_screens`, `get_screen_spec`, `search_spec`, `get_related_specs`, `get_project_overview`, `list_flows`, `get_flow`, `list_acceptance_criteria`, `export_spec_files` |
| Thiết kế | `get_design_image`, `get_design_image_annotated`, `create_design_from_html`, `replace_design_html`, `get_design_html`, `list_design_candidates`, `confirm_anchors` |
| Lịch sử | `list_screen_versions`, `list_design_revisions`, `diff_design_revisions`, `diff_screen_spec` |
| Ghi | `create_screen`, `create_spec_item`, `update_spec_item`, `create_shared_spec`, `link_shared_spec`, `create_flow`, `set_flow_steps`, `create_acceptance_criteria`, `add_node_comment` |

Mỗi thay đổi spec được lưu thành một phiên bản của màn (các thay đổi của cùng một người, cùng một công cụ trong 10 phút được gộp lại); `get_screen_spec` với `version` hoặc `at` trả về màn như lúc đó. Thay thiết kế thì các mục spec vẫn giữ vị trí ghim, và tool báo lại mục nào bị dời hoặc cần xem lại. Thao tác ghi cần quyền editor và bị từ chối trên màn đã duyệt. Tự kết nối một client: [`docs/agent-access.md`](docs/agent-access.md) (tiếng Anh). `export_spec_files` chỉ đọc; để giữ một bản spec trong repository, chạy `canonspec sync` (chi tiết trong [`apps/cli/README.md`](apps/cli/README.md)).

</details>

## Trong web app

<img src="docs/images/readme/curate-vi.png" alt="Trang ghim spec: thiết kế màn đăng ký với các vùng được đánh số bên trái, danh sách mục spec và trạng thái bên phải." width="100%">

<p align="center"><sub>Ghim mục spec lên một thiết kế HTML. Các tab phía trên là các trạng thái của màn: form doanh nghiệp, link mời, các ca lỗi.</sub></p>

**Viết spec**
- Ghim một mục bằng cách bấm vào thiết kế, hoặc tự vẽ vùng. Mục không có chỗ để chỉ vào thì thuộc về cả màn.
- Một màn có nhiều thiết kế cho các trạng thái của nó: popup, tooltip, ca lỗi.
- Thiết kế từ file HTML, khung Figma hoặc ảnh upload.
- Tiêu chí nghiệm thu cho từng mục, và luồng nối các màn theo thứ tự.
- Import hàng loạt từ Excel, tự khớp với thiết kế.
- Mỗi project tự chọn ngôn ngữ viết spec: mặc định là tiếng Anh, thêm được tiếng Việt, tiếng Nhật, tiếng Hàn, tiếng Trung, tiếng Thái, tiếng Indonesia, tiếng Pháp, tiếng Đức hoặc tiếng Tây Ban Nha.

**Thiết kế và lịch sử**
- Thay file HTML mới thì các mục đã ghim vẫn giữ nguyên vị trí.
- Mỗi lần thay file hoặc đồng bộ lại từ Figma đều lưu một phiên bản. So sánh hai phiên bản cạnh nhau, xem những gì đã đổi từ lúc màn được duyệt, và khôi phục thiết kế HTML cũ.

**Duyệt**
- Mỗi màn đi qua nháp → chờ duyệt → đã duyệt; duyệt xong thì spec bị khoá.
- Luồng bình luận trên từng mục, lịch sử phiên bản nội dung spec có diff và khôi phục.
- Thấy ai đang mở cùng màn. Chỉnh sửa nào sẽ ghi đè thay đổi của người khác thì bị chặn lại.

**Đọc và chia sẻ**
- Chế độ khám phá (bấm trên thiết kế) hoặc chế độ bảng (đọc như tài liệu), bằng bất kỳ ngôn ngữ nào của project.
- Màn nào cũng có nút chuyển Curate | View, từ chỗ sửa sang xem kết quả chỉ một cú bấm.
- Xuất một màn, hoặc cả project thành file ZIP có trang mục lục và liên kết qua lại giữa các màn.
- Mặc định giao diện tối, có thêm giao diện sáng và theo hệ thống. Giao diện app có tiếng Anh, tiếng Việt và tiếng Nhật.

<img src="docs/images/readme/table-vi.png" alt="Chế độ bảng: thiết kế bên trái, toàn bộ mục spec của màn bên phải với loại, bắt buộc, giới hạn và thông báo lỗi." width="100%">

## Server cho nhóm

Một người cài trên máy Linux có systemd và Node.js 22.12+. Cần một domain trỏ về máy đó, mở cổng 80 và 443, và một GitHub OAuth App để đăng nhập. Chạy bằng user thường có `sudo`, không dùng root:

```bash
npm install --prefix ~/.canonspec/runtime canonspec@latest
~/.canonspec/runtime/node_modules/.bin/canonspec serve --domain spec.example.com
```

Trình hướng dẫn cài HTTPS, đăng nhập, database và một service tự chạy lại sau khi khởi động máy. Thiết kế HTML cần có Docker trên server. Bạn cũng có thể nhờ agent làm cùng qua skill `setup`; agent không bao giờ hỏi GitHub client secret, bạn tự gõ nó vào trình hướng dẫn.

Sau đó mỗi thành viên làm theo phần [bắt đầu nhanh](#bắt-đầu-nhanh), trả lời **your team's server** và nhập địa chỉ server. Thành viên dùng macOS, Linux hay Windows đều được, kể cả Windows ARM64; chỉ riêng server cần Linux. Hướng dẫn đầy đủ, kể cả khi chạy sau nginx của bạn: [`docs/deployment.md`](docs/deployment.md) (tiếng Anh).

## Chạy từ mã nguồn

<details>
<summary>Dành cho việc phát triển Canonspec, hoặc cách triển khai mà CLI chưa hỗ trợ (đường dẫn con sau proxy của bạn, server không có systemd)</summary>

<br>

Yêu cầu: Node.js 22+, pnpm 11+, Docker kèm Docker Compose, Git.

```bash
pnpm install
docker compose up -d
cd apps/web && cp .env.example .env && pnpm prisma migrate dev && pnpm prisma db seed
cd ../..
pnpm dev
```

App chạy tại `http://localhost:3000`: trình duyệt dùng tiếng Việt hoặc tiếng Nhật sẽ vào đúng ngôn ngữ đó, còn lại vào tiếng Anh (`/en`). Để đăng nhập bằng GitHub, điền `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` và `ADMIN_GITHUB_LOGINS` trong `apps/web/.env`.

Thiết kế HTML cần container renderer:

```bash
docker compose up -d --build renderer   # lắng nghe ở 127.0.0.1:3100
```

> [!WARNING]
> Không để lộ cổng của renderer. Endpoint WebSocket của nó không có xác thực, và bất cứ thứ gì kết nối được đều truy cập được mạng từ bên trong container. Chỉ mở nó trên loopback hoặc trong mạng nội bộ mà chỉ app truy cập được. Xem [`apps/renderer/README.md`](apps/renderer/README.md).

Test:

```bash
pnpm test        # typecheck, rồi unit test của mọi package (không cần database)
pnpm test:mcp    # test MCP endpoint (cần Docker và database canonspec_test)
pnpm test:render # test renderer (cần renderer đang chạy và có Internet)
pnpm lint
pnpm build
```

Người không chuyên kỹ thuật nên đọc [`docs/huong-dan-cai-dat.md`](docs/huong-dan-cai-dat.md). Developer xem [`docs/getting-started.md`](docs/getting-started.md) (tiếng Anh), có cả phần Figma và các lỗi phụ thuộc đã biết.

</details>

## Cấu trúc repo

| Đường dẫn | Là gì |
|---|---|
| [`apps/web`](apps/web) | App Next.js: biên soạn, duyệt, viewer, xuất file, MCP endpoint ở `/api/mcp` |
| [`apps/cli`](apps/cli) | Package npm `canonspec`: chế độ chạy trên máy và server cho nhóm |
| [`apps/skills`](apps/skills) | Plugin Canonspec (bảy skill) cho Claude Code và Codex, và cùng các skill đó cho agent khác |
| [`apps/renderer`](apps/renderer) | Container Chromium cách ly để render thiết kế HTML |
| [`apps/figma-plugin`](apps/figma-plugin) | Figma plugin |
| [`packages/shared`](packages/shared) | Hợp đồng `SpecBundle` và logic spec thuần, có test |
| [`packages/viewer`](packages/viewer) | Viewer viết bằng Preact, dùng trong app và trong mọi file xuất |

## Tài liệu

Tiếng Việt:

| | |
|---|---|
| [Tổng quan dự án](docs/tong-quan-du-an.md) | Cho người mới, đọc khoảng 30 phút |
| [Hướng dẫn cài đặt](docs/huong-dan-cai-dat.md) | Cho người không chuyên kỹ thuật |
| [Quy ước viết spec](docs/quy-uoc-viet-spec.md) | Cách viết một mục spec cho đúng |
| [Bảng thuật ngữ](CONTEXT.md) | Tên gọi thống nhất cho từng khái niệm |

Tiếng Anh:

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Môi trường phát triển |
| [Deployment](docs/deployment.md) | Server cho nhóm bằng `canonspec serve`, hoặc từ mã nguồn |
| [Agent access (MCP)](docs/agent-access.md) | Kết nối Claude Code, Codex CLI hoặc OpenCode bằng tay |
| [System architecture](docs/system-architecture.md) | Cấu trúc code, mô hình dữ liệu, `SpecBundle` |
| [Codebase summary](docs/codebase-summary.md) · [Code standards](docs/code-standards.md) | File nào ở đâu, code viết theo quy ước nào |
| [Design system](docs/design-system.md) | Typography, màu, component |
| [Quyết định kiến trúc](docs/adr) | Các ADR (một số viết bằng tiếng Việt) |

## Phát hành

<details>
<summary>Dành cho maintainer: push commit không phát hành gì, push tag mới phát hành</summary>

<br>

| Tag | Phát hành | Cần |
|---|---|---|
| `cli-v<version>` | Package npm `canonspec` và image renderer `ghcr.io/phucnguyen113/canonspec-renderer:<version>` | `version` trong `apps/cli/package.json` trùng với tag, và secret `NPM_TOKEN` |

Thứ tự: phát hành CLI (và `canonspec-sync`) lên npm trước, rồi mới merge thay đổi skill nào cần lệnh CLI mới hoặc nâng `cliVersion` trong `apps/skills/plugin/skills/setup/config.json`. Người dùng marketplace lấy skill thẳng từ master.

Từng bước: [CLI](apps/cli/README.md#releasing-maintainers).

</details>

## Giấy phép

Canonspec phát hành theo [giấy phép MIT](LICENSE).
