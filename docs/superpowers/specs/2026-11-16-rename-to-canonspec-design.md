# Đổi tên Screen-spec → Canonspec (kèm logo mới và câu mô tả mới)

Ngày: 2026-11-16 · Trạng thái: chờ duyệt (đã qua builder check)

## Vì sao

Dự án sắp mở nguồn. Cái tên "Screen-spec" chỉ nói được một nửa: màn hình là chỗ spec được neo vào, nhưng thứ
sản phẩm thật sự giữ là **spec của cả dự án** — tổng quan, flow, business rule dùng chung, AC và spec từng phần
tử gắn lên design — đi xuyên suốt dự án, cho cả người (BrSE, PM, khách, QA) lẫn coding agent (qua MCP). Khác
với OpenSpec / spec-kit / spec trong superpowers vốn là spec cho **một lần thay đổi code**.

Tên mới: **Canonspec** — bản spec chuẩn, nguồn sự thật của dự án. Câu mô tả mới (người dùng duyệt):

> The living spec of your product, pinned to its screens, readable by your team and your coding agent.

Chưa có gì được publish (npm `screen-spec` còn 404, chưa ai cài, chưa có server nào ngoài máy người dùng), nên
đây là lúc rẻ nhất để đổi sạch.

## Mục tiêu

- Một cái tên duy nhất trong toàn bộ codebase, docs, CLI, cấu hình, hạ tầng: người đóng góp không bao giờ gặp
  "Screen-spec" ngoài lịch sử.
- Logo mới (phương án B, đã chọn) thay logo cũ ở mọi chỗ.
- README (en + vi) mang tên mới, logo mới, câu mô tả mới.
- Máy dev của người dùng chuyển sang tên mới mà không mất dữ liệu.

## Không làm

- Không đổi khái niệm **"screen" của miền nghiệp vụ**: model Prisma `Screen`, `ScreenFixture`, `ScreenSnapshot`,
  route `/screens/…`, component `ScreenList`, `ScreenTabs`, chuỗi i18n nói về "màn hình", tool MCP tên
  `*_screen*`… Đó là đối tượng sản phẩm quản lý, không phải tên sản phẩm. Quy tắc: chỉ đổi khi chuỗi là **tên
  sản phẩm** (`screen-spec`, `Screen-spec`, `Screen Spec`, `screenspec`, `SCREEN_SPEC`, `sspec`).
- Không viết lại lịch sử: `docs/superpowers/specs/*`, `docs/superpowers/plans/*` cũ, git history, release notes
  upstream của superpowers giữ nguyên.
- Không thêm lớp tương thích (đọc `SCREEN_SPEC_*`, tự chuyển `~/.screen-spec`…) — chưa có người dùng.
- Không đổi hành vi của skill trong agent-kit; chỉ đổi tên. Vì thế **tên đăng ký MCP của kit `spec-tool`
  giữ nguyên** (*Claude quyết*): nó quyết định tiền tố tool mà agent thấy (`mcp__spec-tool__…`); đổi nó là đổi
  hành vi kit, cần A/B trước theo quy tắc của người dùng. `spec-tool` cũng không phải tên sản phẩm.
- Không đổi tên thư mục repo trên đĩa hay repo GitHub — việc của người dùng (xem "Việc của người dùng").

## Chống mục tiêu (làm xong mà dính một trong các điều này là hỏng)

- Một chỗ còn sót tên cũ lọt vào thứ người dùng thấy (UI, CLI `--help`, README, thông báo lỗi, MCP server name).
- Đổi nhầm từ "screen" của miền nghiệp vụ (ví dụ đổi model `Screen`, route `/screens`).
- Dữ liệu dev của người dùng (database, `~/.screen-spec`) bị mất hoặc app không chạy được sau khi đổi.

## Cách tiếp cận đã chọn

Ba cách đã cân nhắc:

1. **Đổi toàn bộ trong một nhánh** — mọi định danh, kèm script chuyển dữ liệu dev một lần. *Đã chọn*: chưa
   publish nên đây là lúc rẻ nhất; codebase mở nguồn chỉ nên mang một tên.
2. Chỉ đổi phần nhìn thấy (tên hiển thị, README, gói npm, CLI, MCP), giữ định danh nội bộ — nhanh nhưng repo
   mang hai tên, sau này vẫn phải dọn.
3. Hai đợt (2 rồi phần nội bộ) — tổng công sức lớn hơn 1, không ai được lợi từ việc chờ.

## Bảng tên

| Thứ | Cũ | Mới |
|---|---|---|
| Tên hiển thị (UI `appName`, README, docs, Figma plugin, OG image, tiêu đề trang) | Screen Spec / Screen-spec | **Canonspec** |
| Tên cũ hơn còn sót (*Claude quyết: cũng đổi*) — MCP prompts (`prompts.ts`), Figma plugin UI/README, `CONTEXT.md`, docs | X-Frame-Spec, Interactive Screen-Spec Tool, Screen Spec Tool | **Canonspec** |
| Tên server MCP trả về khi `initialize` (`apps/web/src/app/api/mcp/route.ts`) | `x-frame-spec-agent-access` | `canonspec` |
| Tên đăng ký MCP trong kit (`SERVER_NAME`, `config.mjs`) | `spec-tool` | **giữ `spec-tool`** (xem "Không làm") |
| Id manifest Figma plugin (*Claude quyết: đổi; Figma sẽ quên cài đặt đã lưu của plugin dev một lần*) | `x-frame-spec-sync-dev` | `canonspec-sync-dev` |
| Gói npm CLI (`apps/cli`) | `screen-spec` | `canonspec` |
| Lệnh CLI | `screen-spec`, `sspec` | `canonspec`, `cspec` (file `bin/canonspec.mjs`) |
| Gói workspace | `@screen-spec/{shared,viewer,renderer,figma-plugin,agent-kit}` | `@canonspec/…` (cùng phần đuôi) |
| Gói gốc monorepo | `interactive-screen-spec` | `canonspec-monorepo` |
| Biến môi trường | `SCREEN_SPEC_*` | `CANONSPEC_*` (cùng phần đuôi, ví dụ `CANONSPEC_HOME`) |
| Thư mục dữ liệu | `~/.screen-spec` | `~/.canonspec` |
| File opt-in của agent-kit trong repo người dùng | `.screen-spec.json` | `.canonspec.json` |
| Thư mục kit | `apps/agent-kit/screen-spec/` | `apps/agent-kit/canonspec/` |
| Skill của kit | `screen-spec-setup`, `screen-spec-server` | `canonspec-setup`, `canonspec-server` |
| Marker trong file kit ghi vào repo người dùng | `screen-spec:begin` / `screen-spec:end` | `canonspec:begin` / `canonspec:end` |
| Repo mirror của kit | `Phucnguyen113/screen-spec-agent` | `Phucnguyen113/canonspec-agent` |
| Repo chính | `github.com/Phucnguyen113/Screen-spec` (và biến thể chữ thường) | `github.com/Phucnguyen113/canonspec` |
| Key trình duyệt | `screen-spec-theme`, `screen-spec-sidebar` | `canonspec-theme`, `canonspec-sidebar` |
| Postgres user / password / db (compose, `.env.example`, test DB, Postgres nhúng của CLI `db-url.mjs`) | `screenspec`, `screenspec_unit_test`, … | `canonspec`, `canonspec_unit_test`, … |
| Hằng `LEGACY_PASSWORD = 'screenspec'` (`apps/cli/lib/postgres.mjs`) | đường tương thích cho bản cài cũ | *Claude quyết*: bỏ đường tương thích này — không còn bản cài nào dùng nó |
| pgAdmin email | `admin@screenspec.dev` | `admin@canonspec.dev` |
| Base path ví dụ trong docs deploy / `.env.example` | `/screen-spec` | `/canonspec` |
| Tên image/container/thư mục tạm/tiền tố khác (`screen-spec-renderer`, `screen-spec-team`, `screenspec-export-`, …) | `screen-spec-*` / `screenspec-*` | `canonspec-*` |

Người dùng xác nhận: chưa publish gì, không cần tương thích. Tên repo GitHub mới và tên repo mirror là đề xuất
của Claude (người dùng tự đổi trên GitHub, GitHub tự chuyển hướng link cũ).

## Logo (phương án B)

Khung màn hình bo góc, bên trong là `//` — "spec nằm ngay trong design, đọc được như code". Hình học trên lưới
32×32 (giữ đúng tỷ lệ này ở mọi cỡ):

- Khung: `rect x=4 y=6 w=24 h=20 rx=4`, không tô, nét `2.4`.
- Hai gạch: `line (11.5,21)→(14.5,12)` và `(17.5,21)→(20.5,12)`, nét `2.6`, đầu tròn.

Hai dạng:

- **Ô vuông (favicon, OG, README):** nền `#10b981` bo góc (~22% cạnh), glyph `#022c22`, glyph chiếm ~80% ô.
- **Glyph trần (cạnh chữ trong app):** `currentColor`, dùng với `text-accent` như logo cũ.

Thay ở: `apps/web/src/app/icon.svg`, `apps/web/src/app/[locale]/opengraph-image.tsx`, sidebar
(`app-sidebar.tsx`), trang đăng nhập (`signin/page.tsx`, cả hai biến thể), `docs/images/readme/logo.svg`. Nếu
glyph dùng ở nhiều chỗ trong app thì gom về một component `BrandMark` thay vì chép SVG.

README: badge npm/License đổi màu `4f46e5` → `10b981`.

## README

- `README.md` và `README.vi.md`: tên mới, logo mới, câu mô tả mới ở đầu (bản vi do Claude dịch, ví dụ: "Bản
  spec sống của sản phẩm, ghim lên từng màn hình, đọc được bởi cả team lẫn coding agent của bạn.").
- Lệnh cài/chạy theo tên CLI mới.
- Ảnh chụp màn hình trong `docs/images/readme/` hiện là giao diện cũ (tím, tên cũ): ngoài phạm vi lần này —
  ghi chú để chụp lại sau (xem "Để sau").

## Chuyển dữ liệu dev trên máy người dùng (một lần, không commit vào repo)

Chạy sau khi merge, trên máy người dùng:

1. **Docker Postgres (dev):** trong container đang chạy, đổi tên role `screenspec` → `canonspec` và **đặt lại
   password** (`ALTER ROLE … RENAME` xoá password MD5); đổi tên các database `screenspec`,
   `screenspec_unit_test` và database test MCP (nếu có) sang tên mới. Volume giữ nguyên nên dữ liệu không mất.
2. Sửa `apps/web/.env` (và `.env` trong các worktree đang dùng) theo `DATABASE_URL` mới.
3. **Bản cài CLI thử nghiệm** (người dùng chọn bỏ): dừng tiến trình nếu đang chạy, xoá `~/.screen-spec` và hai
   link `~/.local/bin/screen-spec`, `~/.local/bin/sspec`. Khi cần thì cài mới bằng `canonspec init`.
4. Chạy app, kiểm tra dữ liệu dự án còn nguyên.

**Repo khác của người dùng** (người dùng chọn để nguyên): `~/php/mini-recruitment-platform` và
`~/php/kit-trials/*` giữ `.screen-spec.json` và marker cũ; kit mới sẽ không áp dụng ở đó nữa. Plugin Claude Code
đang cài từ mirror cũ không tự đổi; người dùng cài lại từ `canonspec-agent` khi muốn dùng kit mới.

**Docker volume** (*Claude quyết: không ghim `name:` trong compose*): container và volume
(`screen-spec_postgres-data`) mang tên thư mục repo trên đĩa. Đổi tên thư mục thì Compose tạo volume mới rỗng và
dữ liệu trông như mất. Nếu người dùng muốn đổi tên thư mục: dừng compose, sao chép volume cũ sang tên mới, rồi mới
chạy lại. Ghi rõ điều này trong phần hướng dẫn cho người dùng khi bàn giao.

## Kiểm chứng

- Một test chặn tái phát: quét repo (trừ danh sách miễn: `docs/superpowers/` cũ, `node_modules`, `.git`,
  `dist`, `.next`, `generated`, release notes upstream của superpowers, file lockfile nếu không đổi được) và
  fail nếu còn `screen-spec`, `Screen-spec`, `Screen Spec`, `screenspec`, `SCREEN_SPEC`, `sspec`,
  `x-frame-spec`, `X-Frame-Spec`, `Screen-Spec Tool` (không phân biệt hoa thường với các dạng ghép). Danh sách miễn
  thêm: kết quả eval đã ghi (`apps/agent-kit/*/evals/experiments/*/results*.jsonl`, `verdicts.jsonl`,
  `TRIAL.md`) là lịch sử, giữ nguyên (*Claude quyết*); file kịch bản và harness eval thì đổi — lần chạy eval sau
  sẽ không so sánh y hệt được với baseline cũ.
- Toàn bộ test hiện có xanh: unit, MCP, viewer, export Playwright, typecheck, build, test của agent-kit (`node
  --test`), test CLI.
- Kiểm tra tay: `canonspec --help` / `cspec`, app hiển thị "Canonspec" + logo mới (sáng và tối), MCP
  `initialize` trả server name `canonspec` (tool vẫn dưới tên đăng ký `spec-tool`), README hiển thị logo mới trên GitHub preview (render cục bộ).

## Việc của người dùng (ngoài code)

- Đổi tên repo GitHub `Screen-spec` → `canonspec`, và repo mirror `screen-spec-agent` → `canonspec-agent`,
  **trước lần push đầu tiên** sau khi merge (workflow release đẩy sang mirror theo tên mới).
- Đổi tên thư mục repo trên đĩa nếu muốn.
- Chạy bước chuyển dữ liệu dev.

## Để builder quyết

- Thứ tự commit (gợi ý: định danh kỹ thuật → hạ tầng/env → hiển thị/docs → logo → README).
- Cách thay hàng loạt (script có kiểm soát theo bảng tên, không `sed` mù toàn repo) và danh sách miễn cụ thể.
- Có gom glyph vào `BrandMark` hay không.
- Bản dịch câu mô tả tiếng Việt.

## Để sau

- Chụp lại ảnh README theo giao diện và tên mới.
- Nếu sau này làm thương mại: tra kỹ thương hiệu "Canon".
