# Tổng quan dự án (dành cho người mới)

Tài liệu này là bản overview để một junior đọc trong ~30 phút là hiểu dự án làm gì, chạy
bằng cái gì, dữ liệu đi từ đâu tới đâu, và nên mở file nào khi nhận task đầu tiên.

Đọc sâu hơn: [system-architecture.md](./system-architecture.md) (kiến trúc + lý do),
[codebase-summary.md](./codebase-summary.md) (bản đồ file), [code-standards.md](./code-standards.md)
(quy ước code), [getting-started.md](./getting-started.md) hoặc
[huong-dan-cai-dat.md](./huong-dan-cai-dat.md) (cài đặt).

---

## 1. Dự án này giải quyết vấn đề gì?

Team design vẽ màn hình trên Figma. Team dev/QA/khách hàng cần **spec** (đặc tả) cho từng
thành phần trên màn hình đó: field này bắt buộc không, max bao nhiêu ký tự, bấm vào thì xảy ra
gì, edge case nào. Bình thường spec nằm trong file Excel rời rạc, không gắn với hình, đọc rất
khó đối chiếu.

**Interactive Screen-Spec Tool** biến việc đó thành: một ảnh design + các vùng (region) có thể
bấm được; bấm vào vùng nào thì hiện spec của vùng đó, phần còn lại của ảnh bị làm mờ. Cuối cùng
xuất ra **một file HTML duy nhất, chạy offline**, gửi cho khách hàng — không cần server, không
cần internet.

Chuỗi giá trị cốt lõi:

```
Figma frame  →  spec item gắn vào vùng trên ảnh  →  nội dung spec đa ngữ (vi/en/ja) trong Postgres
             →  viewer tương tác (Preact)  →  1 file HTML self-contained gửi khách
```

Bao quanh chuỗi đó là workflow làm việc nhóm: phân quyền theo role, cổng review
(draft → review → approved), comment theo từng item, và lịch sử phiên bản có diff/restore.

---

## 2. Tech stack

| Lớp | Công nghệ | Vai trò trong dự án |
|-----|-----------|---------------------|
| Monorepo | pnpm workspace (`apps/*`, `packages/*`) | 1 app + 2 package dùng chung |
| Web framework | Next.js 16 (App Router) | Toàn bộ UI + backend nằm trong 1 app |
| UI | React 19 (Server + Client Components) | Page fetch dữ liệu ở server, tương tác ở client |
| Ngôn ngữ | TypeScript 5 (strict) | |
| CSS | Tailwind v4 | Utility-first, cấu hình CSS-first |
| i18n UI | next-intl 4 | Route dạng `/[locale]/...` với `vi` \| `en` \| `ja` |
| Backend | **Server Actions** (15 module trong `lib/actions/`) | Không có REST API riêng cho mutation |
| Route Handler | Chỉ 3 chỗ | NextAuth, serve ảnh design có xác thực, download file export |
| Database | PostgreSQL 17 (docker-compose) | pgadmin ở `:5050` để xem dữ liệu cho tiện |
| ORM | Prisma 7 + `@prisma/adapter-pg` | Schema ở `apps/web/prisma/schema.prisma`, client sinh ra ở `src/generated/prisma` |
| Auth | NextAuth v4 + GitHub OAuth | Chỉ người đã được admin thêm (User đang hoạt động), **database session** (không JWT) |
| Viewer engine | Preact + Vite | Package riêng, build ra 2 output (xem mục 4) |
| Excel | SheetJS (`xlsx`) | Import hàng loạt spec item từ `.xlsx` |
| Test | Vitest (logic thuần) + Playwright (1 test export) | |

Yêu cầu môi trường: Node 22+, pnpm, Docker.

### Cấu trúc monorepo

| Đường dẫn | Là gì | Ghi chú |
|-----------|-------|---------|
| `apps/web/` | App Next.js: page, Server Action, Prisma schema | ~7.8k LOC |
| `packages/shared/` | Hợp đồng `SpecBundle` (đã "đóng băng") + **toàn bộ logic thuần**, có Vitest | Nơi mọi quyết định logic nên nằm |
| `packages/viewer/` | Engine SpecViewer viết bằng Preact | Build bằng Vite |
| `spike/` | Script de-risk giai đoạn 1 + fixture Figma | **Code chết có chủ đích** — không build, không import |
| `plans/`, `docs/journals/` | Kế hoạch theo phase, ghi chép quyết định | Đọc khi cần biết "vì sao lại làm thế" |

Quy tắc quan trọng: **logic nào viết được thành hàm thuần thì đưa vào `packages/shared` kèm
test**, vì `apps/web` cố tình không có unit test runner. Còn phần cần database thì ở lại trong
Server Action.

---

## 3. Các khái niệm phải hiểu trước khi đọc code

Đây là chỗ người mới hay bị lạc nhất.

**Design** — một frame Figma đã import về, gồm ảnh nền + kích thước pixel. Một `Screen` có thể
có **nhiều** Design (màn chính, popup, modal, trạng thái lỗi/toast). `order = 0` là design chính.

**Candidate pool (kho ứng viên)** — khi import Figma, hệ thống **không** tạo spec item ngay. Nó
lưu ảnh nền + một danh sách ẩn (`FigmaSnapshot` → nhiều `FigmaCandidate`) chứa mọi layer Figma
mà bộ extract giữ lại. Kho này không bao giờ hiển thị dưới dạng cây layer thô cho người dùng.

**Node = spec item** — một mục cần đặc tả (button, textbox, icon...). Node chỉ sinh ra khi
người dùng **bấm vào ảnh** để tạo, **import Excel**, hoặc thêm tay. Node **không** phải bản sao
cây Figma.

**Anchor (điểm neo)** — `Node.bbox` (toạ độ % `{x,y,w,h}`) + `Node.designId`. Bất biến quan
trọng: `bbox != null ⟺ designId != null`. Một item hoặc được neo vào đúng một design, hoặc
không neo vào đâu cả (hợp lệ và lâu dài — ví dụ spec về phân quyền thì không có vùng hình nào).

**`anchorStatus`** — quyết định item hiện ở nhóm nào trên board và có được xuất ra file không:

| Giá trị | Nghĩa | Nhóm trên board | Có vào export? |
|---------|-------|-----------------|----------------|
| `confirmed` | Người dùng tạo bằng click, hoặc đã xác nhận | Ready | ✅ |
| `suggested` | Excel auto-match, chưa ai xác nhận | Needs review | ❌ |
| `stale` | Layer Figma biến mất sau khi re-sync ("ghost anchor", vẫn giữ bbox cũ) | Needs review | ❌ |
| `none` | Chưa neo vào đâu | Unanchored | ❌ |

`buildBundle` chỉ lấy `confirmed` + `include=true` + có bbox hợp lệ. Nghĩa là dữ liệu máy đoán
(Excel auto-match) **bắt buộc phải có người xác nhận** trước khi tới tay khách hàng.

**`SpecBundle`** — hợp đồng **đã đóng băng** ở `packages/shared/specbundle.schema.ts`. Đây là
định dạng duy nhất mà viewer hiểu, và là định dạng đã nhúng trong mọi file HTML đã xuất trước
đó. Sửa nó là breaking change; thêm field DB thì phải map trong `build-bundle.ts`.

**Hai hệ localization không liên quan gì nhau** — `next-intl` dịch chữ của giao diện; còn nội
dung spec lưu JSONB `Loc` dạng `{vi, en, ja}` trong DB và do tác giả tự điền cả 3 thứ tiếng.
Đừng nhầm hai cái này.

---

## 4. Kiến trúc: dữ liệu chảy như thế nào

```
        Figma REST API                         Excel .xlsx
              │                                     │
   figma-import.ts (server)                  parse.ts (client)
              │                                     │
      ┌───────▼────────┐                    ┌───────▼────────┐
      │ ảnh nền → uploads/{screenId}/{designId}.png (ngoài public/)
      │ FigmaSnapshot + FigmaCandidate[]  ← kho ẩn
      └───────┬────────┘                    └───────┬────────┘
              │        authoring-board.tsx (curate) │
              └──────────► click ảnh → rankCandidates → createSpecItem ◄──┘
                                        │
                              ┌─────────▼──────────┐
                              │  Postgres (Prisma) │  Node + Spec + Section
                              │  + SpecRevision    │  + NodeComment/ReviewEvent
                              └─────────┬──────────┘
                                        │  buildBundle()  (lọc confirmed/include)
                                        ▼
                                    SpecBundle
                                   ╱          ╲
                     viewer.js (app)          viewer.iife.js
                     /view page                 nhúng vào 1 file HTML
                                                → khách hàng mở offline
```

**Một engine, hai đường giao hàng.** `packages/viewer` build ra 2 file:
`dist/viewer.js` (ESM, app import để render trang `/view`) và `dist/viewer.iife.js` (được nhúng
thẳng vào HTML export). CSS cũng được inject bằng `<style>` lúc runtime chứ không tách stylesheet.
Đó là lý do file export tương tác được mà **không gọi mạng lần nào** — có một test Playwright
mở file bằng `file://` và assert không có request `http(s)://` nào.

**Ảnh design không nằm trong `public/`.** Chúng ở `uploads/` (gitignore) và chỉ được serve qua
route có xác thực `api/screens/[screenId]/designs/[designId]/background`, vì đây là design của
khách hàng có NDA. Khi export thì ảnh được nhúng dạng base64 data URI.

---

## 5. Flow người dùng (theo đúng thứ tự thao tác)

1. **Đăng nhập** — GitHub OAuth. Chỉ người đã được admin thêm ở `/admin/users` (hoặc admin khởi tạo qua
   `ADMIN_GITHUB_LOGINS`) mới đăng nhập được; người bị vô hiệu hoá bị chặn ngay. Dev local có thể bật
   `ALLOW_DEV_AUTH_FALLBACK=1` (chỉ hiệu lực khi `NODE_ENV=development`) để chạy như admin mà không cần OAuth App.
2. **Tạo Project → tạo Screen** (`/[locale]` → `/projects/[projectId]` → `/screens/new`).
3. **Lưu Figma PAT của chính mình** ở `/settings/figma-token` (mã hoá AES-256-GCM khi lưu).
4. **Import design** ở `.../screens/[screenId]/import` — dán URL frame Figma. Trang này là
   **designs manager dùng lại nhiều lần**, không phải bước setup một lần: thêm/đổi tên/xoá
   design, "Check for updates" (phát hiện drift) và "Update from Figma" (re-sync).
5. **Soạn spec** ở `.../curate` — đây là màn hình chính:
   - Bấm vào một điểm trên ảnh → hệ thống hit-test kho candidate ở client (`rankCandidates`,
     `pickTargets`) → gợi ý vùng phù hợp nhất → chấp nhận / xoay vòng / mở rộng / tự vẽ bbox.
   - Hoặc tạo item **không neo** cho logic không có hình.
   - Form spec mở trong modal: `itemName`/`logic` cho cả vi/en/ja, `itemType`, section, và các
     field dữ liệu (required/min/max/default/placeholder) chỉ hiện với Textbox/Dropdown/Checkbox/Radio.
   - Modal cũng chứa tab **Comments** và **History**.
   - Header board hiển thị tiến độ "X/Y items complete (Z%)".
6. **Import Excel** (tuỳ chọn) ở `.../import-excel` — upload `.xlsx` → chọn sheet → chọn design
   → xem preview kèm gợi ý auto-match → import. Item vào hệ thống với trạng thái `suggested`
   hoặc `none`, tác giả phải xác nhận ở nhóm "Needs review".
7. **Review gate** — editor `submit` (draft → review), reviewer `approve` (review → approved)
   hoặc `reject` (→ draft, kèm note), chỉ admin được `reopen` (approved → draft). Khi đã
   `approved` thì **mọi mutation về nội dung spec bị chặn ở tầng transaction database**, không
   phải chỉ ẩn nút trên UI.
8. **Xem** ở `.../view` — viewer 2 mode: **Explore** (bấm hotspot → spotlight + callout) và
   **Table** (bảng spec đầy đủ, nhóm theo Section, hiển thị node của **mọi** design cùng lúc;
   bấm dòng thuộc design khác thì panel ảnh tự chuyển tab).
9. **Export** ở `.../export` → `.../export/download` — trả về `<screenId>.html`. Export **không**
   bị chặn theo trạng thái review, chỉ hiện banner cảnh báo nếu screen chưa approved (chia sẻ
   bản nháp sớm là hợp lệ; cổng review chỉ khoá việc *sửa*).

---

## 6. Dữ liệu: chuỗi model cần nhớ

16 model, 15 migration. Chuỗi chính:

```
Project ─1:n─ Screen ─1:n─ Design ─0:1─ FigmaSnapshot ─1:n─ FigmaCandidate
                 │                            (kho ẩn, không phải spec)
                 ├─1:n─ Section  (nhóm item, phạm vi theo screen)
                 └─1:n─ Node ─0:1─ Spec            (Node = spec item)
                          ├─1:n─ SpecRevision      (snapshot đầy đủ mỗi lần lưu)
                          └─1:n─ NodeComment
       Screen ─1:n─ ReviewEvent                    (audit log submit/approve/reject/reopen)
User / Account / Session / VerificationToken  (của NextAuth) + FigmaCredential (PAT mỗi user)
```

Vài điểm dễ vấp:

- `SpecRevision.data` là **snapshot đầy đủ**, không phải delta → đọc một bản không cần replay.
  Restore = gọi lại `saveSpecDetail` với nội dung snapshot → sinh revision **mới**, lịch sử
  không bao giờ phân nhánh hay mất.
- `Design.width/height` là **bắt buộc** — thiếu là `buildBundle` lỗi, vì cần để đổi `bbox%` sang pixel.
- `Section` CRUD hiện **chỉ có create**. Nếu restore một revision trỏ tới Section đã bị xoá thì
  hệ thống degrade nhẹ: `sectionId=null` + hiện thông báo.
- `badgeNumber` chỉ để hiển thị thứ tự, **không** phải khoá định danh/matching.

---

## 7. Auth & phân quyền, gọn lại

- Quyền truy cập theo **từng dự án** (bảng `ProjectMemberGrant`), quản lý tại Cài đặt → Quyền
  truy cập của dự án. Vai trò trong dự án: **viewer** (đọc; ngầm có khi được cấp bất kỳ quyền nào,
  không lưu), **editor** (soạn spec, import, gửi duyệt), **reviewer** (duyệt/từ chối, resolve
  comment của người khác), **maintainer** (quản lý truy cập, cài đặt dự án, mở lại screen đã
  duyệt). Các vai trò cộng dồn, `maintainer` không kéo theo editor hay reviewer; `admin` toàn cục
  có mọi vai trò trên mọi dự án.
- Dự án không có quyền thì coi như **không tồn tại** (404 / `NOT_FOUND`), không bao giờ trả
  forbidden; có quyền nhưng thiếu vai trò mới là forbidden. Người tạo dự án được cấp
  `editor` + `maintainer`; không được gỡ maintainer cuối cùng (trừ admin).
- **Team** (bảng `Team`, `TeamMember` với `isLead`, `ProjectTeamGrant`): gán một team vào dự án thì
  mọi thành viên có ngay quyền của grant đó, cộng dồn với grant trực tiếp của họ. Grant của team
  chỉ có `editor`/`reviewer` (rỗng = viewer), **không bao giờ** có `maintainer`, để quyền quản lý
  truy cập luôn nằm ở người cụ thể. Admin tạo team và chỉ định lead; lead thêm/bớt thành viên
  thường của team mình (`lib/actions/teams.ts`, `lib/team-access.ts`). Không phải thành viên thì
  team coi như không tồn tại. Chỉ admin và team lead được tạo dự án (`createProjectCore`): dự án
  của lead được gán cho team của họ với quyền viewer, người tạo có `editor` + `maintainer`.
  Trang `/teams`, `/teams/[teamId]`; mục Quyền truy cập của dự án có bảng Teams và bảng quyền
  hiệu lực (nguồn: admin / trực tiếp / tên team).
- `User.role` toàn cục chỉ còn `admin | member` (mặc định `member`), chỉ có nghĩa là quyền bypass
  của `admin` (cùng `/admin/users`); ai được tạo dự án do admin hoặc team lead quyết định.
- Định danh theo `User.githubLogin`, **không** theo email (email GitHub có thể null hoặc là mail cá nhân).
- **Session lưu trong database**, role đọc mới từ DB mỗi request → **không bao giờ đổi sang
  `strategy: 'jwt'`**, làm vậy sẽ sinh ra khoảng thời gian role bị cũ mà hiện tại không có.
- `lib/project-access.ts` là cánh cửa phân quyền theo dự án (`authorize`, `tryAuthorize`,
  `requireProjectPage`, `accessibleProjectIds`); `lib/auth-guard.ts` lo phiên đăng nhập:
  `requireSession()` cho Server Action, `requirePageSession()` cho page, `getOptionalSession()`
  cho Route Handler. Mọi entry point phải authorize **trước** lần đọc DB đầu tiên.
- Guard đặt **trong thân từng page tại chỗ lấy dữ liệu**, không đặt ở `[locale]/layout.tsx`
  (layout không re-render khi navigate ở client) và cũng không đặt ở `proxy.ts` (proxy không
  chạy cho Server Action).
- Mẫu bắt buộc cho mọi action ghi dữ liệu: `authorize`/`tryAuthorize` theo dự án trước, rồi
  `assertScreenEditable(screenId)` là **câu lệnh đầu tiên bên trong write transaction**.
- Các thao tác có tranh chấp đều dùng conditional write / row lock chứ không read-then-write
  (chuyển trạng thái review, khoá screen đã approved, chống demote hết admin, `poolVersion` khi re-anchor).

---

## 8. Chạy dự án

```bash
pnpm install                 # từ repo root (pnpm workspace)
docker compose up -d         # Postgres 17 + pgadmin (:5050)
cp apps/web/.env.example apps/web/.env   # rồi điền các biến bên dưới
pnpm prisma migrate dev
pnpm prisma db seed
pnpm dev                     # build viewer trước, rồi chạy Next dev ở :3000
```

Biến môi trường tối thiểu: `DATABASE_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`,
`GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `ADMIN_GITHUB_LOGINS`,
`FIGMA_TOKEN_ENCRYPTION_KEY`. Muốn chạy nhanh không cần OAuth App: `ALLOW_DEV_AUTH_FALLBACK=1`.

Test:

```bash
pnpm test    # vitest ở packages/shared → build viewer → vitest viewer → playwright ở apps/web
```

Ba cái bẫy hay gặp:

- **Phải build `packages/viewer` trước khi app chạy.** `pnpm dev` ở root làm hộ bạn;
  `pnpm --filter web dev` thì **không**.
- **Prisma 7 không tự generate sau `migrate dev`.** Chạy `pnpm prisma generate`, và sau khi
  generate thì **restart lại dev server** (client singleton giữ instance cũ trong bộ nhớ).
- **`uploads/` là state thật.** Mất thư mục này thì mọi `Design` trỏ vào ảnh không tồn tại, chỉ
  còn cách import lại.

---

## 9. Nhận task thì mở file nào

| Task | Đọc theo thứ tự |
|------|-----------------|
| Đổi hành vi soạn spec | `components/authoring-board.tsx` → `lib/actions/spec-items.ts` → `lib/actions/spec-detail.ts` |
| Đổi thứ viewer/export hiển thị | `lib/build-bundle.ts` → `packages/shared/specbundle.schema.ts` → `packages/viewer/src/App.tsx` |
| Figma import / drift / re-sync | `lib/figma/client.ts` → `packages/shared/{extract,diff-snapshot,reconcile}.ts` → `lib/actions/design-resync.ts` |
| Thêm/sửa một quyền | `packages/shared/rbac.ts` → `lib/auth-guard.ts` → action liên quan |
| Cổng review | `packages/shared/review-transition.ts` → `lib/actions/review.ts` → `lib/screen-editable.ts` |
| Thêm field DB | `prisma/schema.prisma` → `lib/*-dto.ts` tương ứng → `lib/build-bundle.ts` nếu cần tới viewer |

## 10. Những chỗ chưa làm (biết trước cho đỡ mất thời gian tìm)

- Chưa có UI **gộp hai spec item**.
- `Section` chỉ create được, chưa có rename/delete.
- Độ ổn định của Figma node-id mới đo được 4/6 thao tác của designer (chạm rate limit token).
- Chưa có pipeline deploy/CI. `pnpm build` và `pnpm test` là hai check sẵn có để nối vào CI sau.
