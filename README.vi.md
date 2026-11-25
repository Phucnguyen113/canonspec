<div align="center">

<img src="docs/images/readme/logo.svg" width="72" height="72" alt="Logo Canonspec">

# Canonspec

**Bản spec sống của sản phẩm, ghim lên từng màn hình, đọc được bởi cả team lẫn coding agent của bạn.**

[![npm](https://img.shields.io/npm/v/canonspec?color=10b981&label=npm)](https://www.npmjs.com/package/canonspec)
[![CI](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml/badge.svg)](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981)](LICENSE)
![Node 22.12+](https://img.shields.io/badge/node-%E2%89%A522.12-339933)
![macOS | Linux | Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)

[Vì sao](#vì-sao-có-canonspec) · [Bắt đầu nhanh](#bắt-đầu-nhanh) · [Cho agent](#với-agent-lập-trình) · [Web app](#trong-web-app) · [Server cho nhóm](#server-cho-nhóm) · [Tài liệu](#tài-liệu) · [English](README.md)

<img src="docs/images/readme/viewer-vi.png" alt="Bấm vào ô mật khẩu của màn đăng ký thì spec của nó hiện ra: bắt buộc, 8 đến 72 ký tự, các thông báo lỗi. Phần còn lại của màn bị làm mờ." width="900">

</div>

## Vì sao có Canonspec

### superpowers cho agent một quy trình làm việc

[superpowers](https://github.com/obra/superpowers) của Jesse Vincent dạy agent lập trình làm việc như một kỹ sư cẩn thận. Các skill của nó tự kích hoạt, theo thứ tự:

1. **brainstorming** hỏi bạn muốn gì và vì sao, nhắc lại những gì nó hiểu để bạn sửa, rồi viết tài liệu thiết kế.
2. **using-git-worktrees** mở một branch riêng và kiểm tra test đang chạy đúng trước khi sửa gì.
3. **writing-plans** chia việc thành các task vài phút, ghi rõ file, code và cách kiểm tra.
4. **subagent-driven-development** giao mỗi task cho một subagent mới và review kết quả trước khi sang task sau.
5. **test-driven-development** bắt mọi thay đổi bắt đầu từ một test đang fail.
6. **requesting-code-review** review công việc so với kế hoạch giữa các task.
7. **finishing-a-development-branch** chạy lại test rồi đề xuất merge, mở PR hoặc bỏ.

Kết quả là code làm đúng những gì developer và agent đã thống nhất trong lúc trao đổi.

### Làm cho khách hàng thì sự thật nằm ngoài repo

superpowers đi theo hướng code-first. Tài liệu thiết kế sau bước brainstorming mô tả code cần viết, và người duyệt nó là developer. Ở công ty làm phần mềm cho khách hàng, phần lớn các quyết định đó đã có từ trước khi developer vào việc. Khách hàng đã duyệt một bộ màn hình. Mỗi màn có spec ghi rõ từng trường: bắt buộc hay không, giới hạn bao nhiêu, thông báo lỗi là gì, bấm vào thì chuyện gì xảy ra. Developer code theo spec đó, QA test theo spec đó, và khách nghiệm thu bằng cách đối chiếu hai bên.

superpowers không hề biết những tài liệu đó tồn tại. Một tính năng có thể được lên kế hoạch kỹ, test đầy đủ mà vẫn trái với màn hình khách đã duyệt, và người phát hiện đầu tiên là QA hoặc chính khách hàng. Bản thân spec cũng khó đối chiếu. Nó thường nằm trong file Excel để cạnh file thiết kế: dòng 14 ghi "Mật khẩu: bắt buộc, 8 đến 72 ký tự", người đọc phải tự dò xem đó là ô nào trên màn nào, và các bản sao lệch nhau dần mỗi khi spec thay đổi.

### Sản phẩm của chính bạn: quy tắc nằm trong đoạn chat

Không phải ai cũng làm cho khách hàng. Khi bạn tự xây sản phẩm của mình cùng agent, bạn là người quyết định nó chạy thế nào, và các quyết định đó chồng lên nhau qua từng tuần: ai được huỷ lịch và huỷ trước bao lâu, form cần những trường nào, danh sách rỗng thì hiện gì. Chúng được chốt trong đoạn chat, trong tài liệu thiết kế hoặc chỉ trong đầu bạn, và phiên làm việc mới bắt đầu mà không có chúng. Một tháng sau, agent thêm tính năng mới không có cách nào biết nó đang phá một quy tắc bạn đã chốt từ tuần đầu, và bạn chỉ phát hiện khi thứ tưởng đã xong bỗng không chạy nữa.

### Canonspec là nơi duy nhất giữ spec

Dù quyết định đến từ khách hàng hay từ chính bạn, Canonspec giữ chúng ở một chỗ. Mỗi mục spec được ghim vào đúng phần thiết kế nó mô tả, viết bằng các ngôn ngữ của project (tiếng Anh, tiếng Việt, tiếng Nhật và nhiều ngôn ngữ khác), và duyệt theo từng màn. Khách hàng mở chính bản spec đó dưới dạng file HTML và bấm vào để xem. Canonspec Kit gắn Canonspec vào từng bước trong quy trình superpowers: agent đọc spec trước khi lên kế hoạch, dừng lại khi một thay đổi sẽ trái với spec, và kiểm tra branch so với spec trước khi bạn merge.

| Người đọc | Nhận được gì |
|---|---|
| 🧑‍💻 **Bạn, khi tự xây sản phẩm của mình** | Các quy tắc bạn đã chốt, giữ theo từng màn, được agent đọc trước mỗi thay đổi. Một lệnh trên máy bạn, không cần tài khoản |
| 🧑‍💼 **Nhóm viết spec** (BrSE, PM, BA, designer) | Web app để ghim mục spec lên thiết kế, viết bằng một hoặc nhiều ngôn ngữ và duyệt theo từng màn |
| 📨 **Khách hàng** | Mỗi màn một file HTML, hoặc cả project trong một file ZIP, mở được bằng trình duyệt bất kỳ khi không có mạng |
| 🤖 **Agent lập trình** (Claude Code, Codex CLI, OpenCode) | MCP server với đúng các spec và thiết kế đó, cùng các skill đối chiếu kế hoạch và branch của agent với spec |

## Cho team offshore

Trong dự án làm cho khách, tài liệu chính là hợp đồng: khách duyệt tài liệu đặc tả màn hình, hỏi đáp qua bảng Q&A, và nghiệm thu dựa trên đặc tả kiểm thử. Tất cả nằm trong Excel. Canonspec giữ chúng ở một chỗ, còn agent làm phần giấy tờ:

| Tài liệu | Canonspec làm gì |
|---|---|
| 画面設計書 (đặc tả màn hình) | Một workbook gồm danh sách màn; mỗi màn một sheet với ảnh thiết kế có đánh số, mọi mục spec (đúng cột của chức năng import, nên nhập lại được), quy tắc nghiệp vụ; cuối cùng là lịch sử thay đổi. Lệnh `canonspec excel --kind spec`. |
| 質問管理表 (bảng Q&A) | Khi viết spec, agent ghi những điểm yêu cầu còn bỏ ngỏ thành câu hỏi (Q-n) thay vì tự đoán. Gửi các câu còn mở bằng Excel (`canonspec excel --kind qa --open-only`), rồi nhập lại file khách đã điền (`canonspec qa-import <file>`). Agent áp từng câu trả lời vào spec rồi đóng câu hỏi. Câu hỏi còn mở hiện trên danh sách màn và trong spec mà agent lập trình đọc, với ghi chú "chưa chốt". |
| テスト仕様書 (đặc tả kiểm thử) | Mỗi tiêu chí nghiệm thu là một dòng, có cột kết quả, ngày test, người test, mã bug, kèm sheet tổng hợp tự tính (`canonspec excel --kind test`). Kết quả của QA nhập ngược lại được (`canonspec test-import <file>`). Case NG hiện trên danh sách màn và trong spec mà agent lập trình đọc. Tiêu chí nào viết trước khi spec của mục nó kiểm tra bị đổi thì được đánh dấu cần xem lại. |

Các file này cũng tải được từ trang export và trang Q&A của dự án. Chữ trong file theo ngôn ngữ chính của dự án (Nhật, Việt hoặc Anh).

## Tóm tắt

<table>
<tr>
<td width="50%" valign="top">

### 📍 Spec nằm ngay trên thiết kế
Bấm vào một ô, quy tắc của nó mở ra bên cạnh, phần còn lại của màn mờ đi. Quy tắc thuộc về cả màn là quy tắc nghiệp vụ (`BR-n`), còn quy tắc dùng trên nhiều màn chỉ viết một lần thành spec dùng chung (`CS-xx`).

</td>
<td width="50%" valign="top">

### 🤖 Agent làm theo spec đã duyệt
Agent đọc spec của màn trước khi lên kế hoạch, dừng lại trước khi code trái với spec, và kiểm tra branch trước khi merge. Agent không bao giờ tự cho rằng spec sai.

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
    M <--> A["Agent lập trình<br/>skill Canonspec (+ superpowers cho code)"]
    A -. "phác thảo thiết kế HTML,<br/>viết mục spec" .-> S
```

## Bắt đầu nhanh

Cần macOS, Linux hoặc Windows x64, [Node.js](https://nodejs.org) 22.12 trở lên, và Claude Code, Codex CLI hoặc OpenCode. Windows ARM64 chỉ dùng được cài đặt cho nhóm. Server của nhóm (`canonspec serve`) chỉ chạy trên Linux.

**1. Cài Canonspec Kit**, mỗi máy một lần. Trình cài đặt hỏi "Bạn có dùng agent để viết code không?": Không thì chỉ cài plugin `canonspec` (setup, spec, thiết kế, QA); Có thì cài thêm `canonspec-dev` (đọc spec trước khi lên kế hoạch, dừng khi lệch spec, kiểm tra trước khi merge) bên cạnh superpowers của bạn, và cài superpowers nếu máy chưa có. Nó cho biết sẽ cài gì và hỏi trước khi cài vào từng agent nó tìm thấy. `--dev` / `--no-dev` trả lời sẵn câu hỏi cho script.

```bash
npx github:Phucnguyen113/canonspec-kit
```

**Máy Windows chưa có Node?** Cài bản LTS từ [nodejs.org](https://nodejs.org) rồi chạy lệnh trên. Hoặc nếu dùng Claude Code, cài kit ngay trong app:

```text
/plugin marketplace add Phucnguyen113/canonspec-kit
/plugin install canonspec@canonspec-kit
/plugin install canonspec-dev@canonspec-kit   # chỉ khi agent viết code ở đây
```

Cài theo cách này thì không có gì cài kèm superpowers, nên nếu chưa có superpowers, hãy cài nó trước khi cài `canonspec-dev` (xem [README của superpowers](https://github.com/obra/superpowers)). Bước setup (bước 2) sẽ tự cài Node 22 cho user Windows của bạn, không cần quyền administrator.

**2. Mở dự án trong agent và nhờ:**

> Set up Canonspec for this repo.

Khi agent hỏi *"this machine only, or your team's server?"*, trả lời **this machine only** (chỉ máy này). Agent sẽ cài lệnh `canonspec`, chạy nó, nhờ bạn chọn hoặc đặt tên project, rồi tự kết nối. Lần đầu phải tải vài trăm MB nên sẽ mất vài phút.

**3. Mở một phiên mới của agent** (với Claude Code: thoát rồi chạy lại `claude`, hoặc chạy `/clear`) và nhờ chạy setup thêm lần nữa. Lần này agent kiểm tra kết nối đã hoạt động chưa. Đừng dùng `claude --continue` hay `/mcp` cho bước này: chúng giữ phiên cũ, phiên đó bắt đầu khi repo chưa có `.canonspec.json` nên chạy mà không có các bước của Canonspec.

**4. Mở web app:**

```bash
cspec ui --open
```

`cspec` là tên ngắn của `canonspec`. Nếu shell chưa tìm thấy lệnh, dùng đường dẫn đầy đủ `~/.canonspec/runtime/node_modules/.bin/canonspec`. Trên Windows, hãy mở một cửa sổ PowerShell hoặc Command Prompt mới trước: setup đặt `cspec` và `canonspec` vào `%APPDATA%\npm`, và các cửa sổ mở từ trước không thấy hai lệnh này. Link này tự đăng nhập cho trình duyệt, nên không có mật khẩu nào phải nhớ. Canonspec tự chạy khi agent cần và tự dừng sau 30 phút không dùng.

Không muốn dùng agent? Chạy `npx canonspec init` để cài và khởi động trực tiếp. Toàn bộ lệnh, cách sao lưu và gỡ cài đặt có trong [`apps/cli/README.md`](apps/cli/README.md) (tiếng Anh).

## Với agent lập trình

Giữ superpowers của bạn, thêm Canonspec. Canonspec Kit gồm hai plugin. Plugin `canonspec` không cần gì khác: nó mang theo các skill setup, spec, thiết kế và QA. Plugin `canonspec-dev` cần `canonspec` và [superpowers](https://github.com/obra/superpowers): trong repo có file `.canonspec.json` (bước setup sẽ tạo file này) thì nó thêm các bước của Canonspec vào các skill superpowers khi bắt đầu mỗi phiên (phiên mới, `/clear` hoặc `/compact`; phiên được resume giữ nguyên những gì nó có lúc bắt đầu). Quy trình vẫn như cũ, chỉ là giờ bước nào cũng nhìn vào màn hình. Ngoài repo có `.canonspec.json` thì không có gì thay đổi: superpowers chạy như thể chưa cài kit.

| Bước trong superpowers | Agent làm thêm gì |
|---|---|
| **brainstorming**, **writing-plans** | `spec-grounding` đọc spec của mọi màn mà công việc đụng tới, cho bạn biết spec đã quyết những gì và chỉ hỏi những chỗ còn bỏ ngỏ. Câu trả lời của bạn được ghi lại vào Canonspec thành mục spec nháp. Chỗ còn thiếu trên màn đang chờ duyệt thì thành bình luận trên mục đó và một rủi ro ghi trong kế hoạch. |
| Sản phẩm hoặc tính năng chưa có spec | `spec-authoring` phác thảo phạm vi, actor, luồng và danh sách màn, đọc lại cho bạn và không ghi gì trước khi bạn đồng ý. Sau đó nó hỏi giao diện nên theo thiết kế hay đi code-first. |
| App hoặc file spec đã có sẵn | `spec-adopt` đọc code và file spec, phác thảo các màn và luồng, đọc lại cho bạn và không ghi gì trước khi bạn đồng ý. |
| Màn chưa có thiết kế | `spec-design` viết màn đó thành file HTML trong repo (`design/screens/<mã màn>.html`), cho bạn xem trước, và chỉ đẩy lên khi bạn duyệt. Server ghim các mục spec lên thiết kế, rồi một reviewer với ngữ cảnh mới kiểm tra các vị trí ghim trước khi xác nhận. |
| **subagent-driven-development**, **test-driven-development**, debug, yêu cầu thường | `spec-drift-guard` chạy trước khi code làm thay đổi hành vi của một màn. Nó so kết quả với spec của màn, và nếu hai bên khác nhau thì dừng lại trước khi sửa bất cứ thứ gì. |
| **requesting-code-review**, **finishing-a-development-branch** | `spec-audit` so code của mọi màn mà branch đã đụng tới với spec của chúng. Nó chỉ để tham khảo, không bao giờ chặn merge, và bắt được những gì lọt qua bước trên: sửa tay, phiên làm việc không kết nối server, code cũ. |

Khi phát hiện xung đột, agent hiện khung này và chờ bạn chọn:

```text
⚠ This request drifts from the spec of AUTH-02 (Sign up):
  Spec [6. Mật khẩu (ứng viên)]: Bắt buộc, 8 đến 72 ký tự, có ít nhất một chữ cái và một chữ số
  Request                      : cho phép mật khẩu 6 ký tự
→ (1) Do the request and update the spec
  (2) Follow the spec, drop the request
  (3) Stop and ask BrSE/PM first
```

Developer là người chọn, còn spec do BrSE hoặc PM quyết qua bước duyệt. Vài quy tắc áp dụng ở mọi nơi:

- Màn đang chờ duyệt hoặc đã duyệt thì bị khoá. Agent không ghi gì vào đó mà để lại bình luận.
- Spec dùng chung không bao giờ bị sửa từ một màn.
- Các vị trí ghim do agent xác nhận được gắn nhãn "Agent xác nhận" để người kiểm tra lại trước khi duyệt.
- Nội dung spec viết bằng ngôn ngữ gốc của project, và agent không bao giờ dịch đè lên nội dung có sẵn.

<details>
<summary><b>MCP server</b>: những gì mọi MCP client làm được, có hoặc không có kit</summary>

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

### Các skill trong kit

| Skill | Làm gì |
|---|---|
| `canonspec-setup` | Kết nối repo với Canonspec trên máy này hoặc trên server của nhóm |
| `canonspec-server` | Hướng dẫn cài server cho nhóm, hiện từng lệnh trước khi chạy |
| `spec-grounding` | Đọc spec của các màn mà kế hoạch đụng tới, trước khi brainstorm hay lên kế hoạch |
| `spec-authoring` | Xây dựng chính bộ spec: tổng quan, actor, luồng, màn, mục spec |
| `spec-adopt` | Dựng lại spec của app đã có từ code và file spec |
| `spec-design` | Phác thảo thiết kế HTML cho màn chưa có thiết kế, hoặc cho một trạng thái khác của màn |
| `spec-drift-guard` | Đối chiếu một thay đổi hành vi với spec của màn trước khi sửa code |
| `spec-audit` | Kiểm tra các màn mà một branch đã xong có đụng tới, so với spec của chúng |
| `qa-checklist` | Viết tiêu chí nghiệm thu cho những gì QA cần kiểm trên một màn và xuất file checklist |
| `qa-run` | Chạy checklist của một màn trên trình duyệt thật, ghi kết quả từng dòng kèm ảnh chụp màn hình, và báo những gì lỗi |
| `spec-driver` | Gọi tool MCP thay cho các skill khác |

Kiểm thử trên trình duyệt cần một công cụ điều khiển trình duyệt trong harness, cài một lần; lần đầu cần, `qa-run` sẽ đề nghị thêm Playwright MCP.

Kit không bao giờ gỡ, tắt hay sửa superpowers. Tuỳ chọn của trình cài đặt: [`apps/canonspec-kit/canonspec/README.md`](apps/canonspec-kit/canonspec/README.md) (tiếng Anh).

### Benchmark

Trước khi kit được làm lại để cài cạnh superpowers, cả hai phiên bản được đo trên cùng 39 tình huống: một agent lập trình làm việc trong một app shop nhỏ, với MCP server Canonspec giữ spec của các màn. Mỗi lần chạy được chấm tự động (gọi tool nào, theo thứ tự nào, sửa file nào), cộng thêm một model làm judge không biết mình đang chấm phiên bản nào. Mỗi tình huống chạy 5 lần cho mỗi phiên bản và mỗi model.

| Model | Kit cũ (fork của superpowers) | Canonspec Kit (cài cạnh superpowers) |
|---|---|---|
| Claude Haiku | 91% (178/195) | 90% (175/195) |
| Claude Sonnet | 94% (184/195) | 98% (192/195) |
| Claude Opus | 96% (187/195) | 98% (192/195) |

- **Phiên dài** (viết plan sáu lượt sau khi brainstorm, drift phát hiện trong một subagent, phiên sau `/compact`): 76% → 89% trên ba model.
- **Repo không dùng Canonspec**: kit đứng ngoài 15/15 lần (không nạp skill Canonspec, không gọi tool spec), kit cũ 13/15.
- Sau hiệu chỉnh Holm, không tình huống nào kém đi có ý nghĩa ở model nào. Khác biệt duy nhất gần ngưỡng có ý nghĩa nghiêng về kit mới (Sonnet, p = 0,053).

Vòng đo đầu tiên tìm ra hai lỗi của kit mới; hai lỗi được sửa và đo lại trước khi ra các con số trên. Tình huống, quy tắc quyết định và kết quả từng lần chạy nằm ở [`apps/canonspec-kit/canonspec/evals/benchmark/`](apps/canonspec-kit/canonspec/evals/benchmark/README.md) ([kết quả đầy đủ](apps/canonspec-kit/canonspec/evals/benchmark/RESULTS-main2.md)). Các con số này so hai phiên bản kit; chúng không đo một agent không có Canonspec.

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

Trình hướng dẫn cài HTTPS, đăng nhập, database và một service tự chạy lại sau khi khởi động máy. Thiết kế HTML cần có Docker trên server. Bạn cũng có thể nhờ agent làm cùng qua skill `canonspec-server`; agent không bao giờ hỏi GitHub client secret, bạn tự gõ nó vào trình hướng dẫn.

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
| [`apps/canonspec-kit`](apps/canonspec-kit) | Canonspec Kit, phát hành ở [canonspec-kit](https://github.com/Phucnguyen113/canonspec-kit) |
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
| `canonspec-kit-v<version>` | Canonspec Kit, push sang repo phân phối kèm tag `v<version>` | Variable `CANONSPEC_KIT_DIST_REPO` và secret `CANONSPEC_KIT_DIST_DEPLOY_KEY` |

`cliVersion` trong `apps/canonspec-kit/canonspec/kit.config.json` là phiên bản CLI cũ nhất mà skill setup của kit chấp nhận, nên phải phát hành CLI trước khi phát hành kit có `cliVersion` mới. Từng bước: [CLI](apps/cli/README.md#releasing-maintainers), [Canonspec Kit](apps/canonspec-kit/canonspec/README.md#releasing-maintainers).

</details>

## Ghi công và giấy phép

Canonspec Kit là phần bổ sung cho [superpowers](https://github.com/obra/superpowers) của Jesse Vincent (giấy phép MIT). Hook của kit được chuyển thể từ superpowers, nên giấy phép của superpowers đi kèm kit ở [`apps/canonspec-kit/LICENSE.superpowers`](apps/canonspec-kit/LICENSE.superpowers).

Canonspec phát hành theo [giấy phép MIT](LICENSE).
