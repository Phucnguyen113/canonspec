# Screen-spec agent kit — thiết kế

Ngày: 2026-11-13 · Trạng thái: approved (bản 2: bản phân phối dựng trên superpowers — Powered by superpowers)

## 1. Ý định và lý do

Các bộ workflow cho coding agent (superpowers, X-Force-kit của công ty) phủ tốt quy trình dev
(brainstorm/spec → plan → build → ship) nhưng **không quản trị spec/design**. Hôm nay:

- Spec được "mớm" cho agent ở bước brainstorm/spec: chat, file .md/.xlsx/.txt.
- Sau đó không ai cập nhật; spec cũ dần khi code đổi.
- X-Force sinh spec ra rất nhiều file .md (`docs/requirements/*-spec.md`, `x:code-to-spec` mỗi màn
  2 file vi/en). LLM đọc được, con người thì không.
- Superpowers hợp solo dev / dự án cá nhân. Dự án công ty phải có spec chính thức, design rõ ràng,
  và workflow AIDD phục vụ mọi vị trí (dev, PM, BrSE, QA).

Screen-spec đã là nơi quản trị spec/design một chỗ cho người (web app) và agent (MCP). Thứ còn
thiếu là **nửa phía agent**: một bộ workflow khiến agent coi screen-spec là nguồn sự thật về màn
hình — đọc nó trước khi hỏi, không làm lệch nó mà không ai biết, và ghi ngược quyết định mới vào nó.

Người dùng muốn **một bản phân phối**: dựng trên superpowers, được phép tinh chỉnh chính các skill
của superpowers và cá nhân hoá khi cần — không phải một plugin phụ cài cạnh superpowers.

## 2. Định vị sản phẩm

Agent kit **không phải sản phẩm độc lập** và không phải "một bản superpowers khác". Nó là một phần
của Screen-spec, ngang hàng với Figma plugin:

| Phần | Cho ai | Ở đâu |
|---|---|---|
| Web app | BrSE/PM/designer soạn, duyệt spec | `apps/web` |
| Figma plugin | Designer | `apps/figma-plugin` |
| MCP server | Agent | `apps/web` (`/api/mcp`) |
| **Agent kit** | Dev/PM/QA làm việc qua agent | **`apps/agent-kit`** |

Người dùng biết tới kit **từ Screen-spec** (README, trang kết nối agent). Dòng đầu README của kit:
"Bộ workflow cho agent của Screen-spec, dựng trên superpowers. Cần một server Screen-spec."
Không có server, kit chạy như superpowers gốc — người dùng không mất gì, nhưng đó không phải lý do
để cài.

## 3. Mục tiêu

1. Agent làm việc trên một màn đã có spec sẽ **đọc spec trước**, không hỏi lại điều spec đã trả lời,
   chỉ phỏng vấn phần còn trống.
2. Màn chưa có / spec sơ sài: phần agent phỏng vấn được **ghi vào screen-spec**, không ra file .md.
3. **Cổng lệch spec**: mọi yêu cầu thay đổi hành vi một màn có spec (brainstorm, thực thi plan,
   debug/fix, chat thường) được đối chiếu với spec; nếu lệch, agent dừng và xin dev xác nhận.
4. Chạy trên **Claude Code, Codex, OpenCode**.
5. **Cài dễ**: một lệnh.
6. **Tinh chỉnh được** cả skill gốc của superpowers, và **lấy được bản mới từ upstream** mà không
   phải làm lại các chỉnh sửa.
7. **Không cản trở** khi screen-spec vắng mặt.

## 4. Ngoài phạm vi (non-goals)

- Không tích hợp với X-Force trong v1. (Sau này `x:spec` có thể gọi các skill screen-spec của kit.)
  Dùng cả X-Force và kit trong cùng repo là hai workflow chồng nhau — v1 không xử lý.
- Không thay bộ skill tạo testcase của QA. QA đọc AC qua MCP sẵn có (`list_acceptance_criteria`).
- Không sửa server screen-spec trong v1 (không thêm "nội dung đề xuất", không thêm tool). Nếu builder
  thấy bắt buộc, dừng lại và báo.
- Không bắt code sửa tay ngoài agent. Phần đó để audit (trước khi ship / định kỳ).
- Không publish npm/marketplace trong v1. Cài từ git.
- Không làm driver lưu trữ bằng file trong v1 (v2, xem 8.10).
- Không làm "code → design" cho dự án cũ trong v1 (v2, xem 8.12).
- Không làm cơ chế cá nhân hoá nhiều tầng (công ty → team → cá nhân) trong v1. Cá nhân hoá = sửa
  skill trong kit, hoặc fork tiếp từ repo phân phối.

## 5. Anti-goals (coi là thất bại dù chạy được)

- Kit làm ồn hoặc chặn người chưa dùng screen-spec (lỗi MCP mỗi session, nhắc lặp lại).
- Agent **tự quyết** spec sai rồi sửa spec, không hỏi dev.
- Lệch spec trôi qua lặng lẽ: code đổi theo dev mà spec không có dấu vết gì.
- Ghi API key dạng chữ vào bất kỳ file nào.
- Sinh thêm file .md chép lại nội dung spec màn.
- Mỗi lần lấy upstream phải sửa tay hàng loạt file chỉ vì đổi tên.
- Người dùng tưởng đây là bản chính thức của superpowers (sai tên, sai ghi công).

## 6. Ràng buộc đã biết

Từ MCP hiện tại (`docs/agent-access.md`):
- Ghi nội dung mục spec lên màn chưa duyệt là **ghi thẳng** (có `SpecRevision` mang tên chủ key).
  Không có trạng thái `suggested` cho nội dung; chỉ anchor và AC mới có.
- Màn đã duyệt từ chối mọi ghi nội dung. **Comment vẫn ghi được** (`add_node_comment`, quyền viewer).
- Comment gắn vào **mục spec** (node), không gắn vào màn.
- Ghi nội dung cần role `editor`; thiếu → `forbidden:`.
- Có sẵn prompt MCP: `import_spec`, `audit_spec`, `draft_acceptance_criteria`, `find_shared_spec`.
- Key chỉ đi qua biến môi trường (`SPEC_TOOL_KEY`).

Từ superpowers (bản đang cài: 7.0.2, repo `obra/superpowers`):
- Giấy phép **MIT** (© Jesse Vincent): được fork, sửa, phân phối lại; phải giữ thông báo bản quyền.
- Đã đóng gói sẵn cho nhiều harness ở **gốc repo**: `.claude-plugin/`, `.codex-plugin/`,
  `.opencode/`, `hooks/`, `package.json` (tên `superpowers`, `main` trỏ plugin OpenCode).
- Một hook duy nhất: SessionStart nạp `using-superpowers`. 15 skill markdown.
- Các skill tham chiếu nhau bằng tiền tố `superpowers:` (ví dụ `superpowers:writing-plans`).

Từ monorepo Screen-spec:
- pnpm workspace nhận `apps/*`, `packages/*`. Script `test` ở gốc liệt kê cứng từng package.
- README gốc hiện định vị repo là "A Next.js 16 web application".

## 7. Cách tiếp cận

Đã chọn dạng **bản phân phối** (thay cho plugin phụ cài cạnh superpowers) để tinh chỉnh được skill
gốc. Các cách đặt bản phân phối:

| | Cách | Đánh đổi |
|---|---|---|
| A | Fork thành repo riêng | Có sẵn đóng gói 3 harness, merge upstream bằng git; nhưng bị nhìn như "superpowers bản khác", sửa tool MCP và skill ở 2 repo |
| B | Fork vào monorepo, cài thẳng từ thư mục con | Một sản phẩm, một PR; nhưng Codex/OpenCode có thể không cài được từ thư mục con |
| C | Upstream nguyên vẹn + lớp phủ, build ghép | Cập nhật sạch, cá nhân hoá nhiều tầng; nhưng phải tự làm đóng gói 3 harness và công cụ ghép |
| **D ✔** | **Fork vào monorepo (`apps/agent-kit`, git subtree) + CI đẩy bản sao ra repo phân phối** | Một sản phẩm, một PR, đóng gói ở gốc repo bản sao nên cài được; thêm một bước CI |

**Người dùng chọn D.** Nếu builder xác minh được cả 3 harness cài thẳng từ thư mục con của monorepo
thì bỏ repo bản sao (về B).

## 8. Những gì đã chốt

### 8.1 Ai tạo spec: cả hai

- Màn **đã có spec**: người viết trước (BrSE/PM trên web app), agent đọc và chỉ bổ sung phần trống.
- Màn **chưa có / sơ sài**: agent phỏng vấn rồi ghi vào screen-spec; người duyệt qua review gate.

### 8.2 Grounding (trước khi brainstorm/plan cho một màn)

1. Xác định task chạm màn nào. Không ai nêu tên → agent tự suy ra mã màn (code đang sửa, route,
   component, text UI, đối chiếu `list_screens`). Chỉ hỏi khi không suy ra được. Không dùng bảng map
   màn → code trong v1.
2. Màn có spec → `get_screen_spec` + ảnh thiết kế; tóm tắt những gì đã chốt; không hỏi lại; chỉ
   phỏng vấn phần trống (lỗi, quyền, edge case...).
3. Màn chưa có / sơ sài → phỏng vấn, ghi vào screen-spec (màn chưa duyệt).
4. Màn `review` hoặc `approved` → không sửa; thiếu/mâu thuẫn thì comment lên mục spec, coi là giả
   định rủi ro trong plan.
5. Phần không thuộc màn nào (logic xuyên màn, API, batch, quyết định kỹ thuật) vẫn ở design doc của
   brainstorming, nhưng **chỉ trỏ tới màn**, không chép nội dung spec màn.

### 8.3 Cổng lệch spec

- Kích hoạt với mọi yêu cầu thay đổi hành vi một màn có spec, kể cả chat thường.
- Agent suy ra mã màn, so **kết quả mong đợi sau khi sửa** với spec màn.
- Khớp spec hoặc spec chưa nói → làm.
- Lệch → **dừng, hỏi dev**, chỉ rõ mục spec và chỗ lệch, 3 lựa chọn:
  (1) làm theo yêu cầu, cập nhật spec · (2) làm theo spec · (3) dừng, hỏi BrSE/PM.
- Chọn (1):
  - màn draft → ghi thẳng vào mục spec **và** `add_node_comment` lên mục đó
    ("agent sửa theo yêu cầu dev, lý do…, cần duyệt");
  - màn `review`/`approved` → không sửa spec; comment lên mục spec; code vẫn làm.
- So với **mọi** nội dung spec của màn, kể cả màn draft và mục có anchor `suggested`/`stale`.
- Dev chốt có làm không; BrSE/PM chốt spec qua review gate; agent không bao giờ tự quyết spec sai.

### 8.4 Agent ghi gì vào screen-spec

- Mục mới không anchor vào section sẵn có (tạo section nếu cần); quy tắc không có vị trí trên thiết
  kế → mục business logic (`specScope: "screen"`); màn chưa có → `create_screen`.
- Mục đang **link spec dùng chung** → không sửa (vì `update_shared_spec` lan ra nhiều màn), chỉ comment.
- **Không bao giờ** gọi `submit_screen_for_review`.
- Ghi bằng ngôn ngữ gốc của project, không tự dịch.
- Dev ở công ty có role `editor` → đường chính là ghi + comment. Key chỉ có `viewer` → chỉ comment,
  không coi là lỗi.

### 8.5 Trạng thái kết nối (hook SessionStart quyết định)

**Opt-in theo repo:** các phần screen-spec chỉ bật trong repo có `.screen-spec.json`. Repo không có:
kit chạy như superpowers gốc, im lặng, không hỏi gắn project. Chỉ nhắc setup một lần sau khi cài.

`.screen-spec.json` (commit được, không secret) — định dạng ở 8.9. Một server mỗi repo.

| Trạng thái | Nhận biết | Hành vi |
|---|---|---|
| Không opt-in | Không có `.screen-spec.json` | Như superpowers gốc |
| Server không lên | Có file, gọi MCP lỗi (hoặc thiếu biến môi trường key) | Cảnh báo 1 lần; cổng lệch spec tạm tắt (không chặn); plan ghi "chưa đối chiếu spec" |
| Sẵn sàng | Đủ | Bật grounding, cổng lệch spec, audit |

### 8.6 Cài đặt

- Một lệnh installer (v1 chạy từ git, ví dụ `npx github:<org>/<repo-phân-phối>`): dò harness có trên
  máy, cài kit cho từng harness. Không ghi cấu hình MCP (xem 8.9: việc đó của skill setup, cấp
  project, dùng `${VAR}` / `bearer_token_env_var` / `{env:...}` theo từng harness).
- Phát hiện superpowers gốc đang cài → cảnh báo hai bộ trùng skill, đề nghị gỡ superpowers gốc (kit
  thay thế nó). Không tự gỡ.
- Skill setup (trong repo dự án): URL server (hoặc hướng dẫn `docker compose up` local), hướng dẫn
  tạo key trên web app và in ra `export SPEC_TOOL_KEY=…` để người dùng tự đặt (kit không ghi key vào
  file nào, kể cả shell profile), chọn project, ghi `.screen-spec.json`.

### 8.7 Vị trí và đồng bộ upstream

- Code ở `apps/agent-kit`, đưa vào bằng `git subtree` từ `obra/superpowers` (bản 7.0.2 hoặc mới hơn).
- Lấy bản mới: `git subtree pull`; conflict chỉ ở skill đã sửa. Ghi lại phiên bản upstream đang dựa
  trên và quy trình đồng bộ trong README của kit.
- `package.json` của kit đổi tên (ví dụ `@screen-spec/agent-kit`), `private` trong workspace.
- CI đẩy bản sao (`git subtree split`) sang repo phân phối khi release.
- Giữ `LICENSE` MIT với bản quyền Jesse Vincent; ghi rõ "dựng trên superpowers" trong README.
- Kit ghi phiên bản server Screen-spec tối thiểu nó cần.

### 8.8 README gốc

Đổi định vị: "Screen-spec — nơi quản trị spec/design màn hình cho cả người và agent", bảng các phần
như mục 2. Agent access + agent kit thành một mục lớn.

### 8.9 Quyết định của Claude sau builder check lần 2 (người dùng có thể sửa)

- **Cấu hình MCP theo repo, không toàn cục.** Installer chỉ cài kit, **không** ghi cấu hình MCP toàn
  cục. Skill setup ghi cấu hình MCP **cấp project** cho từng harness (`.mcp.json`,
  `.codex/config.toml`, `opencode.json`) trỏ tới server của repo đó, key qua biến môi trường. Hệ quả:
  người làm cho nhiều khách hàng (nhiều server) không bị lệch; repo không opt-in không có MCP nào nên
  không bao giờ báo lỗi MCP. Trạng thái "lệch URL" trong 8.5 bỏ đi.
- **`.screen-spec.json` dạng mở rộng được ngay từ đầu** (vì đã commit vào repo người dùng thì đổi là
  phá vỡ): `{ "version": 1, "server": "<url>", "keyEnv": "SPEC_TOOL_KEY", "projects": ["<id>", ...] }`.
  Nhiều project mỗi repo được phép (monorepo công ty có app admin + app người dùng); khi suy ra màn,
  agent tìm trên mọi project liệt kê. `keyEnv` mặc định `SPEC_TOOL_KEY`, đổi được khi có nhiều server.
- **Audit chỉ báo, không chặn.** Mỗi chỗ lệch audit tìm ra đi lại qua 3 lựa chọn của cổng lệch spec.
  Audit đọc `list_node_comments` để **bỏ qua lệch đã được chấp nhận** (comment do cổng lệch spec ghi,
  chưa resolve) — tránh báo lại mãi cùng một chỗ trên màn đã khoá. Comment cổng lệch spec ghi có
  dấu nhận diện cố định để audit nhận ra.
- **Giữ nguyên các đóng gói harness khác của upstream** (Cursor, Gemini, Pi, ...) để `subtree pull`
  nhẹ. README chỉ cam kết Claude Code, Codex, OpenCode; các harness khác "kế thừa từ upstream, chưa
  kiểm thử". Bước đổi tên/tiền tố phải chạy trên toàn bộ.
- **Snapshot spec ra .md: không mặc định, không cấm.** (Người dùng sửa: "không bó chân user —
  dùng hay không tuỳ họ".) Grounding luôn đọc spec trực tiếp qua MCP và không tự lưu
  `suggestedSnapshotPath`; nếu người dùng yêu cầu lưu thì agent lưu. Lưu trữ spec bằng file như một
  nguồn sự thật thật sự là việc của driver file (8.10, v2).
- **Không có trang "kết nối agent" trong web app ở v1.** Kênh để người dùng biết tới kit là README gốc
  và `docs/agent-access.md` (thêm mục agent kit). Mục 2 hiểu theo nghĩa này.
- **Kiểm tra theo tính năng, không theo phiên bản server.** (Sửa sau audit: `serverInfo.version`
  vẫn `1.3.0` dù server đã thêm `create_design_from_html`, nên con số không đáng tin.) Kit xem danh
  sách tool của server; thiếu tool của một luồng thì chỉ tắt luồng đó (ví dụ thiếu
  `create_design_from_html` → tắt luồng tạo thiết kế), phần còn lại chạy bình thường.

### 8.10 Driver lưu trữ spec (người dùng chốt)

Nguyên tắc của người dùng: **không bó chân user**. Dùng Screen-spec app hay không, khổ hay sướng là
lựa chọn của họ.

- Các skill (grounding, drift-guard, audit, setup) viết theo **thao tác trừu tượng**: liệt kê màn,
  đọc spec màn, ghi/sửa mục spec, ghi chú lệch, đọc ghi chú lệch, trạng thái màn (sửa được / khoá).
  Một tài liệu ngắn trong kit định nghĩa các thao tác này và cách mỗi driver hiện thực chúng.
- **v1: chỉ driver `screen-spec`** (MCP). Không có `.screen-spec.json` → như superpowers gốc.
- **v2: driver `file`** — spec lưu trong repo (một file mỗi màn, định dạng cố định, trạng thái và ghi
  chú lệch giả lập bằng quy ước), không cần server. Có đường chuyển file → server (ví dụ qua prompt
  `import_spec`). `.screen-spec.json` thêm trường `driver` ở v2; thiếu trường = `screen-spec`.
- Tiêu chí cho v1: thêm driver file ở v2 **không phải sửa** nội dung các skill, chỉ thêm phần hiện
  thực thao tác.

### 8.12 Agent tạo thiết kế HTML cho màn (thêm sau audit, người dùng duyệt)

Lý do: tính năng thiết kế từ HTML (`create_design_from_html`, đã merge) nhắm tới "build đúng quy
trình với spec + thiết kế, không cần designer hay Figma". Kit phải đóng được vòng đó, không chỉ đọc
thiết kế.

- Thiết kế có 3 nguồn: `figma`, `html`, `image`. Grounding không mặc định Figma; đọc ảnh như nhau;
  kiểm tra lệch thiết kế (`verify_anchors`) chỉ áp dụng cho Figma.
- Màn chưa có thiết kế (hoặc dev muốn thêm trạng thái) → agent viết **một file HTML đầy đủ**: mỗi
  trạng thái một `[data-design="Nhãn"]` (chính / rỗng / lỗi / popup...), `data-spec-name` /
  `data-spec-type` khớp mục spec, chỉ dùng CDN trong allowlist của server, không `fetch`/iframe, tuân
  giới hạn của server (≤5MB, ≤20 section, chiều cao section ≤8.000 CSS px).
- Cho dev xem trước qua visual companion của brainstorming (chế độ full document). **Chỉ đẩy sau khi
  dev đồng ý**, và chỉ lên màn `draft`.
- Đẩy bằng `create_design_from_html` → `list_design_candidates` → `anchor_spec_item` theo id `html:…`.
  Anchor của agent luôn `suggested`; người xác nhận trên web app.
- Server thiếu `create_design_from_html` → luồng này tắt (8.9).
- Skill mới `spec-design`; brainstorming gọi nó khi mockup của một màn đã được duyệt.
- Thao tác driver thêm: `createDesign`, `listDesignCandidates`, `anchorItem`. (Driver file v2: thiết
  kế là file HTML trong repo.)
- **v2, ngoài phạm vi v1:** "code → design" cho dự án cũ có code mà chưa có thiết kế (agent dựng HTML
  từ màn đang chạy trong app) — cần chạy app, đăng nhập, dữ liệu mẫu.

### 8.11 Ghi công superpowers

- Kit là fork của [`obra/superpowers`](https://github.com/obra/superpowers) của Jesse Vincent.
- Đầu README của kit và trong README gốc của Screen-spec: **"Powered by superpowers"**, link repo
  gốc và tác giả, nói rõ kit dựng trên công sức của họ.
- Giữ nguyên `LICENSE` MIT với bản quyền của tác giả; phần thêm của Screen-spec ghi bản quyền riêng
  bên cạnh, không thay thế.

## 9. Skill: sửa / thêm / giữ nguyên (đề xuất của Claude)

**Thêm mới:**
- `screen-spec-setup` — 8.6.
- `spec-grounding` — 8.2. Tách thành skill riêng để brainstorming, writing-plans gọi được, và sau
  này X-Force gọi được.
- `spec-drift-guard` — 8.3.
- `spec-audit` — đối chiếu code với spec màn (bọc prompt `audit_spec`).
- `spec-design` — tạo thiết kế HTML cho màn và gắn anchor (8.12).

**Sửa (chỉ chèn đoạn ngắn, giữ nguyên phần còn lại để merge upstream nhẹ):**
- `brainstorming` — trong repo opt-in: gọi `spec-grounding` trước khi hỏi về một màn; quyết định
  nghiệp vụ của màn ghi vào screen-spec, design doc chỉ giữ phần không thuộc màn và trỏ tới màn.
- `writing-plans` — mỗi task ghi mục spec/AC nó hiện thực.
- `executing-plans`, `subagent-driven-development` — `spec-drift-guard` trước khi đổi hành vi màn.
- `systematic-debugging` — khi fix: kết quả mong đợi so với spec (`spec-drift-guard`).
- `verification-before-completion`, `requesting-code-review`, `finishing-a-development-branch` —
  gọi `spec-audit` cho các màn đã chạm.
- `using-superpowers` + hook SessionStart — trạng thái 8.5, nạp ngữ cảnh screen-spec khi opt-in.

**Giữ nguyên:** các skill còn lại.

Mọi chèn thêm đều có điều kiện "trong repo opt-in"; ngoài repo opt-in hành vi y như upstream.

## 10. Để lại cho builder

- **Đổi tên plugin và tiền tố `superpowers:`**: tên plugin phải khác `superpowers` (anti-goal 7),
  nhưng skill tham chiếu nhau bằng `superpowers:…`. Chọn cách xử lý sao cho không phải sửa tay
  hàng loạt file mỗi lần lấy upstream (ví dụ bước thay tiền tố tự động khi build/đẩy bản sao). Tên
  cụ thể của plugin để người dùng chốt khi xem plan.
- Xác minh định dạng plugin/marketplace hiện tại của Codex và OpenCode; xác minh cài từ thư mục con
  (quyết định có cần repo bản sao không).
- Cách hook phát hiện "server không lên" (ping lúc mở session hay để lần gọi đầu phát hiện) — không
  làm chậm mở session đáng kể.
- Hành vi mới không có mục spec nào để comment trên màn đã khoá: chọn cách miễn lệch được ghi công khai.
- Kiểm chứng ngữ cảnh SessionStart + đoạn chèn trong skill đủ để agent thật sự gọi grounding /
  drift-guard trên cả 3 harness; nếu không, thêm hook mỗi prompt.
- Đưa test của kit vào script `test` gốc; cách test skill (kịch bản: màn có spec, màn trống, màn khoá,
  yêu cầu lệch, server tắt, repo không opt-in) — tận dụng `tests/` có sẵn của superpowers nếu được.
- Repo phân phối: tên, nơi đặt (org nào) — người dùng chốt khi xem plan.
