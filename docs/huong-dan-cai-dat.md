# Hướng dẫn cài đặt trên máy cá nhân

> **Có cách nhanh hơn, không cần Docker hay database.** Nếu bạn dùng macOS hoặc Linux, đã có
> Node.js 22.12 trở lên và một agent lập trình (Claude Code, Codex CLI hoặc OpenCode):
>
> 1. Cài skill Canonspec một lần cho máy. Với Claude Code: `/plugin marketplace add Phucnguyen113/canonspec`
>    rồi `/plugin install canonspec@canonspec`. Codex và OpenCode: xem `apps/skills/README.md`.
> 2. Mở thư mục dự án trong agent và nhờ: "Set up Canonspec for this repo." Agent sẽ chạy skill
>    `setup`.
> 3. Khi agent hỏi "this machine only, or your team's server?", trả lời **this machine only** (chỉ
>    máy này). Agent tự cài lệnh `canonspec`, chạy nó và kết nối với dự án.
>
> Cách này cần bản phát hành đầu tiên của package npm `canonspec`. Khi bản đó chưa ra, hãy làm
> theo hướng dẫn bên dưới. Chi tiết: mục **Quick Start** trong `README.md`.

> **Cần một server chung cho cả nhóm?** Trên một máy Linux có systemd và một domain (ví dụ
> `spec.example.com`), một lệnh `canonspec serve --domain spec.example.com` cài xong HTTPS, đăng
> nhập GitHub và dịch vụ tự chạy lại khi khởi động máy. Agent cũng có thể hướng dẫn bạn từng bước qua
> skill `setup`. Chi tiết (tiếng Anh): mục **Fastest: `canonspec serve`** trong
> `docs/deployment.md`.

Dành cho người **không chuyên kỹ thuật**. Bạn không cần biết lập trình — chỉ cần copy từng
lệnh bên dưới và dán vào cửa sổ dòng lệnh, theo đúng thứ tự.

- **Thời gian:** khoảng 30–45 phút, phần lớn là chờ tải về.
- **Kết quả:** app chạy tại `http://localhost:3000` trên máy bạn, có sẵn 1 project mẫu.
- **Dành cho developer:** xem `docs/getting-started.md` (ngắn hơn, giả định bạn đã có sẵn môi trường).

---

## 0. Vài điều cần biết trước

**Cửa sổ dòng lệnh** là nơi bạn dán lệnh vào:

- **macOS:** mở Spotlight (`Cmd + Space`), gõ `Terminal`, Enter.
- **Windows:** bấm Start, gõ `PowerShell`, chọn **Windows PowerShell**, Enter.

Ba quy tắc:

1. Mỗi lệnh dán vào rồi bấm **Enter**, chờ nó chạy xong mới dán lệnh tiếp theo.
2. Không copy dấu `$` hay `>` nếu bạn thấy ở đầu dòng ở đâu đó — chỉ copy phần lệnh.
3. Thấy chữ `warning` (cảnh báo) màu vàng là **bình thường**. Chỉ cần lo khi thấy `error` màu đỏ
   và lệnh dừng lại.

> **Windows — làm ngay từ đầu:** hãy đặt code ở thư mục ngắn như `C:\dev`, **không** đặt trong
> `Documents`, `Desktop` hay bất kỳ thư mục nào được OneDrive đồng bộ. Đường dẫn quá dài và
> OneDrive là hai nguyên nhân gây lỗi khó hiểu nhất trên Windows. Chi tiết: mục **Windows Notes**
> trong `docs/getting-started.md`.

---

## 1. Cài 3 phần mềm bắt buộc

### 1.1 Node.js (bộ máy chạy app)

Vào <https://nodejs.org> → tải bản có chữ **LTS** → cài như cài app bình thường (bấm Next đến hết).

Cài xong, **đóng và mở lại** cửa sổ dòng lệnh, rồi kiểm tra:

```bash
node -v
```

Phải hiện `v22.` hoặc số lớn hơn (ví dụ `v22.23.0`). Nếu hiện `v20` hoặc thấp hơn, hãy cài lại bản LTS mới.

### 1.2 pnpm (bộ cài thư viện)

```bash
npm install -g pnpm
```

Kiểm tra:

```bash
pnpm -v
```

Phải hiện `11.` hoặc lớn hơn.

> Trên macOS nếu báo lỗi `EACCES: permission denied`, chạy lại thành `sudo npm install -g pnpm`
> và nhập mật khẩu máy.

### 1.3 Docker Desktop (nơi chứa cơ sở dữ liệu)

Vào <https://www.docker.com/products/docker-desktop> → tải đúng bản cho máy bạn
(macOS Apple Silicon / macOS Intel / Windows) → cài → **mở app Docker Desktop lên**.

Chờ đến khi icon con cá voi ở thanh trạng thái hết chuyển động và Docker Desktop hiện chữ
**Engine running**. Kiểm tra:

```bash
docker --version
```

> **Docker Desktop phải đang mở** mỗi lần bạn muốn chạy app. Đóng Docker = cơ sở dữ liệu tắt = app báo lỗi.
>
> **Windows:** trình cài đặt sẽ yêu cầu bật WSL2, cứ đồng ý và khởi động lại máy nếu nó đòi.

### 1.4 Git (chỉ cần nếu bạn tải code bằng lệnh)

Vào <https://git-scm.com/downloads> → cài mặc định. Nếu bạn được đưa file code dạng `.zip` thì
bỏ qua bước này, chỉ cần giải nén.

---

## 2. Tải code về và cài thư viện

Di chuyển tới nơi bạn muốn chứa code:

```bash
cd ~/dev
```

Nếu thư mục đó chưa có, tạo trước bằng `mkdir ~/dev` (Windows PowerShell: `mkdir C:\dev` rồi `cd C:\dev`).

Tải code (thay `<đường-dẫn-repo>` bằng link repo mà đồng nghiệp gửi bạn):

```bash
git clone <đường-dẫn-repo>
```

Đi vào thư mục vừa tải về:

```bash
cd canonspec
```

Cài toàn bộ thư viện — **bước này mất 2–5 phút**, cứ để nó chạy:

```bash
pnpm install
```

> **Quan trọng:** luôn chạy các lệnh từ **thư mục gốc** này (thư mục chứa file `package.json` và
> `docker-compose.yml`). Chạy từ thư mục con sẽ gây lỗi thiếu thư viện.

---

## 3. Bật cơ sở dữ liệu

Đảm bảo Docker Desktop đang mở, rồi:

```bash
docker compose up -d
```

Lần đầu sẽ tải khoảng 400MB nên hơi lâu. Kiểm tra kết quả:

```bash
docker compose ps
```

Bạn phải thấy **2 dòng**, cả hai đều có chữ `Up`:

| Dòng | Là gì |
|---|---|
| `canonspec-postgres-1` | Cơ sở dữ liệu — nơi lưu toàn bộ dữ liệu của app |
| `canonspec-pgadmin-1` | Giao diện web để xem dữ liệu (không bắt buộc dùng) |

Nếu tò mò muốn xem dữ liệu: mở `http://localhost:5050`, đăng nhập `admin@canonspec.dev` /
mật khẩu `admin`. Lần đầu vào, pgadmin sẽ hỏi thông tin kết nối tới cơ sở dữ liệu: nhập host
`postgres` (tên container, **không phải** `localhost` — pgadmin kết nối từ bên trong mạng
Docker), cổng `5432`, còn user / mật khẩu / tên database đều là `canonspec`. Không dùng
pgadmin cũng không ảnh hưởng gì.

---

## 4. Tạo file cấu hình `.env` — bước dễ sai nhất

Vào thư mục app:

```bash
cd apps/web
```

Tạo file cấu hình từ file mẫu.

**macOS:**

```bash
cp .env.example .env
```

**Windows PowerShell:**

```bash
Copy-Item .env.example .env
```

Bây giờ mở file `apps/web/.env` bằng trình soạn thảo văn bản bất kỳ (TextEdit, Notepad,
VS Code). Bạn chỉ cần sửa **2 dòng**:

### Dòng 1 — cho phép dùng app mà không cần đăng nhập GitHub

Tìm dòng `ALLOW_DEV_AUTH_FALLBACK=""` và sửa thành:

```
ALLOW_DEV_AUTH_FALLBACK="1"
```

> **Đây là dòng quan trọng nhất của cả hướng dẫn.** Nếu bỏ qua, bạn sẽ cài đặt xong xuôi
> nhưng khi mở app sẽ bị đẩy sang trang đăng nhập GitHub và **không vào được** — đó là thiết kế
> có chủ đích, không phải lỗi. Dòng này cho bạn vào app ngay với quyền admin trên máy cá nhân.
>
> Dòng này **chỉ có hiệu lực khi chạy ở chế độ phát triển trên máy bạn**. Nó tự động vô hiệu khi
> app được đưa lên server thật, nên không tạo ra lỗ hổng bảo mật. Nhưng cũng đừng bao giờ tự
> điền nó vào cấu hình của server thật.

### Dòng 2 — tạo một mã bảo mật ngẫu nhiên

Quay lại cửa sổ dòng lệnh, chạy:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Nó in ra một dòng ký tự lộn xộn. Copy dòng đó, rồi trong file `.env` tìm `NEXTAUTH_SECRET=""`
và dán vào giữa hai dấu ngoặc kép:

```
NEXTAUTH_SECRET="dán-chuỗi-vừa-copy-vào-đây"
```

### Các dòng còn lại

| Dòng | Cần làm gì |
|---|---|
| `DATABASE_URL` | **Để nguyên**, đã khớp với database ở bước 3 |
| `NEXTAUTH_URL` | **Để nguyên** (`http://localhost:3000`) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Để trống — chỉ cần khi bạn muốn đăng nhập GitHub thật |
| `ADMIN_GITHUB_LOGINS` | Để trống — cùng lý do trên |
| `REALTIME_PORT` | **Để nguyên** (`3401`) — cổng của tiến trình "ai đang xem màn nào", `pnpm dev` tự chạy kèm |
| `NEXT_PUBLIC_REALTIME_URL` | Để trống thì tắt tính năng này (app chạy như bình thường). Muốn bật khi chạy trên máy bạn: điền `ws://localhost:3401` |
| `FIGMA_TOKEN_ENCRYPTION_KEY` | Để trống — chỉ cần khi dùng tính năng nhập thiết kế từ Figma (xem mục 8) |

Nhớ **lưu file** lại.

---

## 5. Tạo bảng dữ liệu và dữ liệu mẫu

Quay về thư mục gốc:

```bash
cd ../..
```

Tạo cấu trúc bảng trong database:

```bash
pnpm prisma migrate dev
```

Kết quả mong đợi: dòng chữ `Database schema is up to date!` hoặc danh sách các migration đã áp dụng.

Thêm 1 project mẫu để có cái mà xem:

```bash
pnpm prisma db seed
```

Kết quả mong đợi: `Seeded project: Sample Project (sample-project)`.

---

## 6. Chạy app

```bash
pnpm dev
```

Chờ khoảng 10–30 giây đến khi thấy dòng chữ `Ready` cùng địa chỉ `http://localhost:3000`.
Mở trình duyệt vào:

**<http://localhost:3000>**

Trang sẽ tự chuyển theo ngôn ngữ trình duyệt: `http://localhost:3000/vi` nếu trình duyệt dùng tiếng Việt, còn không thì `/en` (tiếng Anh, mặc định). Đổi ngôn ngữ Việt / English /
日本語 bằng ô chọn ở góc trên bên phải.

### Cách tắt và mở lại

- **Tắt app:** bấm `Ctrl + C` trong cửa sổ dòng lệnh (kể cả trên máy Mac, là `Ctrl` chứ không phải `Cmd`).
- **Lần sau muốn dùng lại**, chỉ cần 2 lệnh (không phải làm lại từ đầu):

```bash
docker compose up -d
```

```bash
pnpm dev
```

Cửa sổ dòng lệnh chạy `pnpm dev` phải **để mở** suốt thời gian bạn dùng app. Lệnh này chạy hai tiến trình cùng lúc (app và tiến trình realtime), nên thấy thêm log của cổng 3401 là bình thường.

---

## 7. Kiểm tra: cài đúng thì bạn sẽ thấy

- [ ] `node -v` hiện `v22` trở lên
- [ ] `docker compose ps` hiện 2 dòng, đều `Up`
- [ ] File `apps/web/.env` tồn tại, có `ALLOW_DEV_AUTH_FALLBACK="1"`
- [ ] `pnpm prisma db seed` in ra `Seeded project: Sample Project`
- [ ] `pnpm dev` hiện `Ready`
- [ ] Mở `http://localhost:3000` vào được app, **không** bị đẩy sang trang đăng nhập GitHub
- [ ] Thấy project tên **Sample Project** trên trang chủ

---

## 8. Lỗi thường gặp

| Bạn thấy | Nguyên nhân | Cách sửa |
|---|---|---|
| Bị đẩy sang trang đăng nhập GitHub, không vào được app | Thiếu `ALLOW_DEV_AUTH_FALLBACK="1"` trong `.env`, hoặc đã sửa nhưng chưa khởi động lại app | Sửa `.env` (mục 4), rồi `Ctrl + C` và chạy lại `pnpm dev` |
| `Error: connect ECONNREFUSED 127.0.0.1:5432` | Database chưa chạy, hoặc Docker Desktop đang đóng | Mở Docker Desktop, chạy `docker compose up -d` |
| `Port 3000 is already in use` | App đã chạy ở một cửa sổ khác | Tìm cửa sổ đó bấm `Ctrl + C`, hoặc đóng hết cửa sổ dòng lệnh rồi mở lại |
| `port 5432 ... address already in use` khi `docker compose up` | Máy bạn đã cài sẵn PostgreSQL riêng, nó đang giữ cổng đó | Tắt dịch vụ PostgreSQL đó, hoặc nhờ developer đổi cổng trong `docker-compose.yml` |
| `prisma: command not found` | Thư viện cài chưa trọn | Chạy lại `pnpm install` ở thư mục gốc |
| `Cannot find module '@canonspec/viewer'` | Chạy lệnh từ sai thư mục | `cd` về thư mục gốc rồi chạy lại `pnpm dev` |
| Sửa `.env` rồi mà app không thay đổi gì | App chỉ đọc `.env` lúc khởi động | `Ctrl + C` rồi chạy lại `pnpm dev` |
| Trang trắng / lỗi lạ sau khi cập nhật code mới | Thư viện hoặc database đã cũ so với code | Chạy `pnpm install`, rồi `pnpm prisma migrate dev`, rồi khởi động lại `pnpm dev` |
| **(Windows)** lỗi nhắc tới đường dẫn quá dài, hoặc `EPERM` | Thư mục quá sâu, hoặc nằm trong OneDrive | Chuyển toàn bộ thư mục code sang `C:\dev` và làm lại từ mục 2 |

Nếu vẫn tắc: chụp ảnh **toàn bộ** cửa sổ dòng lệnh (gồm cả lệnh bạn vừa chạy) và gửi cho
developer trong nhóm — đoạn chữ đỏ ở giữa thường là thông tin cần thiết.

---

## 9. Hai tính năng cần cấu hình thêm

Cài xong mục 1–6 là dùng được phần lớn app. Hai thứ sau cần thêm thông tin từ bên ngoài,
nên hãy nhờ developer nếu bạn cần:

- **Nhập thiết kế từ Figma:** cần một Figma Personal Access Token của bạn, và cần điền
  `FIGMA_TOKEN_ENCRYPTION_KEY` trong `.env` (sinh giống cách sinh `NEXTAUTH_SECRET` ở mục 4).
- **Đăng nhập bằng GitHub thật** (thay cho `ALLOW_DEV_AUTH_FALLBACK`): cần tạo GitHub OAuth App
  và khai danh sách người được phép vào. Xem mục **3. Configure environment variables** trong
  `docs/getting-started.md`.

---

## 10. Chuyển dữ liệu sang máy khác

Dùng khi bạn muốn mang toàn bộ dữ liệu (nội dung và ảnh thiết kế) từ máy này sang máy khác. Làm theo thứ tự.

Trước khi bắt đầu:

- **Tên container cơ sở dữ liệu** (chỉ cần khi file backup được tạo bằng bản cũ): chạy `docker compose ps` ở thư mục code và chép tên dòng cơ sở dữ liệu (dòng kết thúc bằng `-postgres-1`, xem bảng ở mục 3). Bên dưới dùng `canonspec-postgres-1`; nếu máy bạn hiện tên khác thì thay bằng tên đó.
- **Dung lượng trống:** cần khoảng **3 lần** dung lượng thư mục `apps/web/uploads` cộng thêm phần cơ sở dữ liệu, trên cả hai máy. Nếu ổ chứa thư mục tạm bị chật, trên macOS có thể chạy lệnh với `TMPDIR=<thư mục ở ổ khác>` đặt phía trước (Windows dùng thư mục trong biến `TEMP`).
- **File backup là dữ liệu nhạy cảm:** nó chứa toàn bộ dữ liệu, kể cả phiên đăng nhập và token GitHub/Figma của mọi người. Đừng gửi cho người khác hay để ở thư mục chia sẻ công khai, và **xóa file** sau khi chuyển xong.

**Trên máy cũ**

1. Tắt app (nhấn `Ctrl + C` trong cửa sổ đang chạy app). Docker Desktop vẫn để mở.
2. Mở dòng lệnh ở **thư mục gốc** của code (như mục 2), chạy:

```bash
pnpm instance:export --out backups
```

3. Khi xong, dòng lệnh in ra đường dẫn một file tên `canonspec-backup-....tar.gz`, nằm trong thư mục `backups` bên trong thư mục code. Chép file đó sang máy mới (USB, Google Drive, ...).

**Trên máy mới**

1. Cài máy mới theo mục 1 đến mục 4. Ở mục 4, `FIGMA_TOKEN_ENCRYPTION_KEY` phải **giống hệt** máy cũ (nếu không thì token Figma đã lưu sẽ không dùng được); nên để `NEXTAUTH_SECRET` giống luôn.
2. **Bỏ qua** mục 5 (không chạy lệnh tạo bảng). Thay vào đó, chép file backup vào **thư mục gốc** của code trên máy mới, rồi chạy lệnh sau ở thư mục đó, thay `canonspec-backup-....tar.gz` bằng tên file thật (gõ `canonspec-backup-` rồi bấm phím `Tab` để dòng lệnh tự điền tên):

```bash
pnpm instance:import canonspec-backup-....tar.gz
```

Nếu file backup được tạo bằng bản cũ và lệnh báo cần `pg_restore`, thêm `--docker-container canonspec-postgres-1` vào cuối lệnh.

3. Thấy dòng `Restore finished.` là xong. Chạy app như ở mục 6.

Nếu lệnh báo "Re-run with --force" nghĩa là máy mới đã có sẵn dữ liệu. Chỉ khi bạn chắc chắn muốn ghi đè thì thêm `--force` vào cuối lệnh (ảnh cũ được đổi tên thành thư mục `apps/web/uploads.bak-...` và giữ lại, không bị xóa).

**Dọn dẹp:** khi đã kiểm tra máy mới chạy đúng, xóa file `canonspec-backup-....tar.gz` ở cả hai máy (và thư mục `backups` trên máy cũ), cùng các thư mục `apps/web/uploads.bak-...` nếu có.
