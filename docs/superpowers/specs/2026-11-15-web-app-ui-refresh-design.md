# Làm mới web app: tiếng Anh mặc định, sửa 2 lỗi UX, giao diện kiểu Pest

Ngày: 2026-11-15 · Trạng thái: nháp, chờ duyệt · Cỡ: project (4 bước, mỗi bước một PR)

## Bối cảnh và lý do

Screen-spec sẽ open source. Người dùng đầu tiên ngoài team sẽ đánh giá sản phẩm qua web app, nên app
cần (1) nói tiếng Anh ngay từ lần mở đầu tiên, (2) không có những chỗ vướng thao tác dễ thấy, (3) có
giao diện hiện đại, có bản sắc. Người dùng (chủ dự án) thấy UI hiện tại "đơn điệu", thiếu hiệu ứng như
các website hiện đại, và lấy **https://pestphp.com/** làm hình mẫu.

Hiện trạng:

- **Ngôn ngữ:** web app dùng `next-intl` với `vi/en/ja`; `messages/en.json` đã dịch đủ (1364 dòng, không
  còn tiếng Việt). Mặc định là `vi` (`apps/web/src/i18n/routing.ts`). Project mới mặc định
  `languages = ["vi","en","ja"]`, `primaryLanguage = "vi"` (`apps/web/prisma/schema.prisma:30,37`).
- **Giao diện:** toàn bộ màu nằm ở token trong `apps/web/src/app/globals.css` (`light-dark()`), component
  không dùng màu Tailwind thô (`docs/design-system.md`). Viewer có bộ token riêng `--sv-*` trong
  `packages/viewer/src/styles.ts`, dùng chung màu nhấn tím với app và với file HTML xuất cho khách.
  `docs/design-system.md` ghi lại việc đã **cố ý bỏ** gradient tím-hồng và glow vì trông "như project
  sinh viên". Đợt này đi theo hướng khác (glow có chủ đích, lưới, chữ rộng), có kỷ luật về chỗ đặt.
- Pest không dùng GSAP: toàn bộ hiệu ứng là CSS keyframes (kiểu `tailwindcss-motion`) + Alpine.js.

## Mục tiêu

1. Web app mở ra bằng tiếng Anh; project mới mặc định chỉ tiếng Anh.
2. Bảng Spec items ở màn Curate không còn rớt dòng lộn xộn khi panel hẹp.
3. Từ danh sách màn và từ mọi màn con của một screen đều vào được màn View bằng một cú bấm.
4. Giao diện mới kiểu Pest: tối mặc định, có bản sáng, màu nhấn emerald, lưới / glow / chữ rộng,
   hiệu ứng ở các màn "mặt tiền", chuyển động ngắn ở các màn làm việc.

## Không làm (đợt này)

- Dịch output MCP (vài chuỗi tiếng Việt trong `apps/web/src/lib/mcp/tools.ts:495`, `prompts.ts`),
  README, `CONTEXT.md`, `docs/`, ADR, comment trong code. Người dùng chọn "phủ web app trước".
- Bỏ tiếng Việt hoặc tiếng Nhật: cả hai vẫn chọn được, cả ở ngôn ngữ UI lẫn ngôn ngữ spec.
- Đổi dữ liệu project đã có (languages / primaryLanguage của project cũ giữ nguyên).
- Thêm GSAP hoặc thư viện animation lớn.
- Làm lại giao diện tổng thể của viewer / file HTML xuất (ngoài màu nhấn, xem bước 3).
- Trang landing / marketing riêng cho bản open source.

## Không được xảy ra (anti-goals)

- Màn Curate có hiệu ứng chạy liên tục (lưới chạy theo chuột, vệt sáng) tranh sự chú ý với ảnh design và
  khung bbox.
- Màu nhấn không phân biệt được với trạng thái "đã duyệt / thành công".
- Chữ trắng trên nền nhấn dưới 4.5:1 (test `apps/web/src/lib/export/__tests__/stage-navigation.test.ts`
  đang canh luật này cho nút tour của viewer).
- Chữ tiếng Việt / tiếng Nhật bị vỡ font khi người dùng chọn `vi` / `ja`.
- Hiệu ứng chạy khi người dùng bật `prefers-reduced-motion`.
- App ở trạng thái nửa cũ nửa mới giữa các bước (mỗi bước merge xong app vẫn nhất quán).

## Cách làm đã chọn (Approaches)

| | Cách | Đánh đổi |
|---|---|---|
| **A (đã chọn)** | Lần lượt từng phần, mỗi phần một PR, bắt đầu từ nền: tiếng Anh → 2 lỗi UX → token màu/font → hiệu ứng | Diff nhỏ, dễ review; app dùng được sau mỗi bước; layout tiếng Anh có trước khi thiết kế; token đổi một chỗ là cả app đổi |
| B | Làm lại từng màn cho xong hẳn | Thấy màn hoàn chỉnh sớm, nhưng app nửa cũ nửa mới, hệ màu quyết định rải rác |
| C | Một nhánh lớn, gộp một lần | Diff khổng lồ, khó kiểm tra, dễ xung đột với các nhánh khác (serverless distribution) |

Người dùng chọn **A**.

## Thiết kế

### Bước 1: tiếng Anh mặc định

- `routing.ts`: `defaultLocale: 'en'`. Thứ tự `locales` để `en` đứng đầu (ảnh hưởng thứ tự trong
  language switcher).
- Mặc định cho project mới đặt trong **`createProjectCore`** (hằng `NEW_PROJECT_SPEC_LANGUAGES = ['en']`,
  `NEW_PROJECT_PRIMARY_SPEC_LANGUAGE = 'en'` trong `packages/shared/spec-languages.ts`), **không** đổi
  default của cột Prisma. Lý do (phát hiện khi lập kế hoạch): fixture `createTestProject` mà ~94 file test
  dùng tạo project thẳng bằng Prisma và dựa vào default `vi/en/ja`; đổi default DB làm vỡ hàng loạt test
  mà không thay đổi gì cho người dùng, vì mọi đường tạo project thật đều qua `createProjectCore`
  (`apps/web/src/lib/spec-write/projects-core.ts`)
  (`apps/web/src/lib/spec-write/projects-core.ts`): server action của form web
  (`apps/web/src/lib/actions/projects.ts`), MCP `create_project` (`write-tools.ts:621`), CLI
  `project create` (gọi tool MCP). MCP và CLI giữ mặc định DB (tiếng Anh) — đợt này chỉ phủ web app.
- **Chọn ngôn ngữ khi tạo project (người dùng chọn):** form tạo project trên web có ô chọn ngôn ngữ spec,
  chọn sẵn `en`. Người tạo thêm / bớt ngôn ngữ và chọn ngôn ngữ chính ngay lúc tạo, để team viết spec
  tiếng Việt không phải vào Settings sửa sau. `createProjectCore` nhận thêm `languages` / `primaryLanguage`
  tuỳ chọn, kiểm tra như trang settings đang kiểm tra (mã thuộc `SPEC_LANGUAGES`, ngôn ngữ chính nằm trong
  danh sách, danh sách không rỗng). Tái dùng phần chọn ngôn ngữ của `project-language-settings.tsx` /
  `Picker` nếu được.
- Rà các chuỗi tiếng Việt còn hardcode **hiển thị trong web app** (ngoài `messages/*.json`), ví dụ nhãn
  ngôn ngữ trong `language-switcher.tsx` là đúng (tên ngôn ngữ viết bằng chính ngôn ngữ đó), nhưng chuỗi
  UI thật thì chuyển vào `messages`. Comment không tính.
- URL cũ có tiền tố `/vi/...` vẫn chạy (locale vẫn tồn tại).
- **Chọn locale lần đầu (quyết định của Claude):** giữ cơ chế dò của `next-intl` như hiện tại (cookie →
  `Accept-Language` → `defaultLocale`). Trình duyệt tiếng Việt / tiếng Nhật vẫn vào `/vi` / `/ja`; mọi
  ngôn ngữ khác rơi về `en`. Lý do: với sản phẩm quốc tế, theo ngôn ngữ trình duyệt là hành vi người dùng
  chờ đợi, và `next-intl` không có cấu hình "giữ cookie nhưng bỏ qua `Accept-Language`" — muốn vậy phải
  viết logic riêng trong `apps/web/src/proxy.ts`. "Mặc định tiếng Anh" nghĩa là ngôn ngữ dự phòng.

### Bước 2: hai lỗi UX

**2a. Dòng trong bảng Spec items (Curate) — hai tầng cố định** (`apps/web/src/components/authoring-board.tsx`,
quanh dòng 1380–1470):

```
☐ #4  Link Quên mật khẩu                     [Đã xem] ⋯
      Link · Đã có vị trí · Agent xác nhận
☐ #9  Thông báo chưa kích hoạt…              [Đã xem] ⋯
      Text · Đã có vị trí · Agent xác nhận · Chưa kích hoạt
```

- Tầng 1: checkbox, mã, tên (một dòng, cắt `…`, `title` hiện tên đầy đủ), rồi nhóm nút thao tác (nút
  "Đã xem"/acknowledge, link sang design khác, menu `⋯`) **luôn sát mép phải**, không bao giờ xuống dòng.
- Tầng 2: mọi tag (loại, trạng thái anchor, chưa viết / chưa dịch, comment, ref hỏng, đang sửa, presence,
  tag agent xác nhận / review note, tag state của design). Hết chỗ thì wrap **trong tầng 2**.
- Mọi dòng cùng một bố cục, bất kể panel rộng hẹp. Ghi chú agent mở rộng (`agentNoteOpen`) vẫn hiện dưới
  dòng như hiện tại.
- Giữ nguyên các ràng buộc a11y đang có: tag agent là nút anh em, không lồng nút trong nút.

**2b. Vào màn View**

- Thanh chuyển **Curate | View** (có thể thêm History nếu màn đó tồn tại như một trang) ở đầu mọi màn
  con của một screen: `curate`, `view`, `edit`, `designs`, `import`, `import-excel`, `export`. Một
  component dùng chung, đặt cạnh breadcrumbs. Mục hiện tại được đánh dấu. Tab View ẩn hoặc disabled khi
  màn chưa có spec item nào (giống điều kiện `row.nodeCount > 0` của menu hiện tại); Curate ẩn với người
  không có quyền sửa.
- Danh sách màn (`apps/web/src/components/screen-list.tsx`): bấm dòng **vẫn** vào Curate (người có quyền
  sửa) như hiện giờ. Thêm nút **View ↗** hiện ra khi rê chuột / focus vào dòng (luôn hiện trên thiết bị
  cảm ứng), nằm trên lớp stretched-link (`z-10`) như menu `⋯`.
- Lý do: người dùng mở View để "xem lại spec + design cho trực quan", tức là qua lại thường xuyên với
  Curate.

### Bước 3: hệ màu và font (token)

Phong cách: Pest (C trong buổi chọn), màu nhấn **emerald**. Mockup tham chiếu (local, không commit):
`.superpowers/brainstorm/91323-1794749747/content/visual-direction.html` (C) và `accent-green.html` (C).

**Theme**

- **Tối là mặc định.** Vẫn có bản **sáng** thiết kế riêng theo cùng phong cách, và toggle vẫn ba trạng
  thái. Thay đổi ngữ nghĩa: hiện nay "không có `data-theme`" = theo máy. Từ nay mặc định khi người dùng
  chưa chọn là **tối**; "Theo máy" trở thành một lựa chọn được lưu tường minh (ví dụ `'system'` trong
  `localStorage['screen-spec-theme']`). Sửa `THEME_INIT_SCRIPT` (`apps/web/src/lib/init-scripts.ts`),
  `theme-toggle.tsx`, `.theme-icon`, và đoạn tương ứng trong `docs/design-system.md`. Không được nháy
  sáng trước khi script chạy (HTML ban đầu phải ra tối khi không có lựa chọn).
- Thứ tự vòng toggle: builder quyết (gợi ý Dark → Light → System).

**Màu (giá trị khởi điểm từ mockup, builder chỉnh cho đạt contrast)**

| Token | Tối | Sáng |
|---|---|---|
| canvas | `#09090b` (zinc-950) | `#fafafa` |
| surface / surface-2 | `#111114` / `#18181b` | `#ffffff` / `#f4f4f5` |
| line / line-strong | `#27272a` / `#3f3f46` | `#e4e4e7` / `#d4d4d8` |
| ink / muted / faint | `#f4f4f5` / `#a1a1aa` / `#71717a` | `#18181b` / `#52525b` / `#71717a` |
| accent (fill) | `#10b981`, chữ trên nền: `#022c22` | `#059669` (hoặc đậm hơn để đạt 4.5:1 với chữ trắng) |
| accent-text | `#34d399` | `#047857` |
| accent-soft | `rgba(16,185,129,.12)` | `#ecfdf5` |
| glow | `0 0 18px -4px accent` (chỉ ở tối) | bóng đổ màu nhấn nhẹ thay glow |

- Nút chính: **chữ tối trên emerald** ở bản tối; bản sáng dùng emerald đậm + chữ trắng nếu đạt 4.5:1.
  Thêm token `--color-on-accent` để mọi chỗ chữ-trên-nền-nhấn dùng chung.
- **Trạng thái thành công / đã duyệt** không còn phân biệt chỉ bằng màu xanh: thêm icon ✓ trong tag và
  đổi hue `positive-*` sang hue khác emerald (builder chọn; gợi ý teal-cyan hoặc sky), đảm bảo phân biệt
  được với accent ở cả hai theme.
- **Bbox "đã gắn vị trí"** (`--color-bbox-anchored`, hiện emerald) đổi sang **sky**. `bbox-active`
  (fuchsia) và `bbox-pending` (amber) giữ.
- `danger-*` giữ nguyên.
- **Viewer** (`packages/viewer/src/styles.ts`, và chỗ khác dùng màu nhấn: `constraint-chips.ts`,
  `badge-hues.ts`, `spot-focus.tsx`): đổi màu nhấn sang emerald, cả trong app lẫn file HTML xuất. Phần
  còn lại của viewer giữ như cũ. Cập nhật test contrast liên quan.

**Font**

- Tiêu đề (h1–h3, tên trang, brand): **Archivo**, `font-stretch: 112%`, đậm 800 (có subset vietnamese).
- Mono (mã màn, số, nhãn `//`): **JetBrains Mono** thay IBM Plex Mono (có subset vietnamese).
- Chữ thân: **giữ Be Vietnam Pro** — Instrument Sans (font thân của Pest) không có subset vietnamese.
- Nạp qua `next/font/google` như hiện tại (`apps/web/src/app/[locale]/layout.tsx`).

**Chi tiết phong cách (áp dụng toàn app qua component class)**

- Nhãn nhóm trong sidebar và eyebrow trên tiêu đề trang dạng mono `// screens` (dấu `//` màu nhấn).
- Mục sidebar đang chọn: nền surface-2 + vạch nhấn bên trái.
- Tag / badge: mono, bo góc nhỏ (4px), viền mảnh.
- Progress bar: màu nhấn, glow nhẹ ở bản tối.
- Cập nhật `docs/design-system.md` (bảng token, phần "There is no brand gradient" viết lại cho hướng
  mới, font, theme mặc định).

### Bước 4: hiệu ứng và chuyển động

**Nguyên tắc:** CSS keyframes + transition. Chuyển trang (quyết định của Claude): **không** bật cờ
experimental `viewTransition` của Next (React stable 19.2.4 đang cài không export `<ViewTransition>`, và
app còn ship qua bản build standalone của CLI). Thay vào đó gọi `document.startViewTransition` bọc quanh
điều hướng của router như progressive enhancement (trình duyệt không hỗ trợ thì chuyển trang bình
thường). Nếu cách này không làm sạch được với App Router, bỏ chuyển trang, chỉ giữ chuyển động trong
từng trang.
Thêm thư viện (ví dụ Motion) chỉ khi CSS không làm được một việc cụ thể (ví dụ animate sắp xếp lại danh
sách); không dùng GSAP. Mọi hiệu ứng tắt dưới `prefers-reduced-motion` (đã có khối trong `globals.css`).

**Màn "mặt tiền" — đủ hiệu ứng:** sign-in, danh sách project / team, đầu trang danh sách màn (vùng header),
màn trống (`empty-state`), "Start here" (guide).

- Lưới nền mảnh có mask radial; spotlight lưới theo con trỏ (biến CSS `--spot-x/y` cập nhật bằng
  `pointermove`, throttle bằng `requestAnimationFrame`).
- Vệt sáng (beam) chạy dọc đường lưới.
- Tiêu đề / dòng danh sách hiện dần từ mờ (blur-in, stagger ngắn) **chỉ lần mount đầu**, không lặp lại
  khi dữ liệu realtime cập nhật.

**Màn làm việc — chỉ chuyển động ngắn (150–250ms):** Curate, View, editor spec, form, admin, settings.

- Hover / focus: glow nhẹ màu nhấn, đổi nền.
- Popover, dialog, slide-over: fade + scale/trượt ngắn.
- Nút View ở danh sách màn, thanh Curate | View: chuyển trạng thái mượt.
- Chuyển trang giữa các màn con của screen bằng View Transitions (theo cách ở phần Nguyên tắc).
- **Không** lưới động, beam, spotlight trên Curate / View.

## Ràng buộc

- Không dùng màu Tailwind thô trong component; màu mới đi qua token trong `globals.css` (luật hiện có).
- Contrast: chữ trên nền nhấn ≥ 4.5:1; giữ ba tầng chữ (`ink` / `muted` / `faint`) ở cả hai theme.
- Test hiện có phải xanh sau mỗi bước (lưu ý: 12 unit test đã fail sẵn trên master, xem memory về setup
  worktree; không chạy unit và mcp cùng lúc).
- E2E (Playwright) đang chọn phần tử theo chữ tiếng Việt sẽ vỡ ở bước 1: cập nhật test để chạy với locale
  mặc định mới, hoặc ép locale trong test.
- Hiệu ứng không được làm chậm màn Curate với nhiều spec item (không gắn animation theo từng dòng khi
  danh sách dài).

## Để builder quyết

- Giá trị màu cuối cùng (bảng trên là điểm xuất phát), hue cụ thể của `positive-*`.
- Thứ tự vòng toggle theme.
- Cách hiện thanh Curate | View trên màn hẹp.
- Chọn CSS thuần hay thêm Motion cho từng chuyển động cụ thể.
- Cách tổ chức keyframes (utility class trong `globals.css`, hay plugin như `tailwindcss-motion`).
