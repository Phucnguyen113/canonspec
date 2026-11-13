# Thiết kế từ file HTML — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tạo thiết kế cho màn từ một file HTML (web upload hoặc MCP) hoặc từ ảnh PNG/JPEG, không cần Figma; HTML được render an toàn trong container Chromium riêng, kèm danh sách gợi ý lấy từ DOM.

**Architecture:** Lõi mới ở `apps/web/src/lib/design-ingest/html/`: quét tĩnh (parse5) → render qua `chromium.connect` tới container `apps/renderer` (mỗi kết nối một trình duyệt, cờ khoá mạng do server áp; app tải hộ CDN trong allowlist bằng `route.fulfill`) → hàm thuần `extractHtmlCandidates` ở `packages/shared` đổi DOM thô thành `ExtractedNode[]` → lưu qua hàm `insertDesignWithPool` dùng chung với Figma. `Design.source` (`figma|html|image`) là tín hiệu duy nhất để bật tính năng chỉ dành cho Figma.

**Tech Stack:** Prisma/Postgres 17, Next.js 16 route handlers, `playwright-core@1.62.1` (client) + image `mcr.microsoft.com/playwright:v1.62.1-noble` (server), `parse5`, `sharp`, zod, MCP SDK, vitest, next-intl.

**Spec:** `docs/superpowers/specs/2026-11-13-html-design-import-design.md` — đọc trước mọi task. Đọc `node_modules/next/dist/docs/` trước khi viết route handler (Next bản này khác dữ liệu huấn luyện).

## Global Constraints

- Giới hạn (một chỗ duy nhất: `html/limits.ts`): HTML ≤ 5MB; ≤ 20 section; ≤ 20.000 phần tử; độ sâu ≤ 256; section cao ≤ 8.000 CSS px; khổ rộng 320–2560, mặc định 1440, preset 390; `deviceScaleFactor` 2; ≤ 500 gợi ý/thiết kế; render ≤ 20.000ms (`HTML_DESIGN_RENDER_TIMEOUT_MS`); tải hộ ≤ 5MB/response, ≤ 5.000ms, tối đa 3 redirect, mọi bước redirect phải trong allowlist; ảnh ≤ 10MB, cạnh dài ≤ 16.384px; hàng đợi render: 1 chạy + tối đa 3 chờ; rate `html_render` 10 lượt / 600 giây / user, **luôn enforce** (bỏ qua `RATE_LIMIT_MODE`).
- Allowlist mặc định (`HTML_DESIGN_ALLOWED_HOSTS`): `cdn.tailwindcss.com,fonts.googleapis.com,fonts.gstatic.com,cdn.jsdelivr.net,unpkg.com`; chỉ `https:`.
- `RENDERER_WS_URL` mặc định `ws://127.0.0.1:3100`. Renderer không kết nối được → lỗi `renderer_unavailable`, phần khác của app không ảnh hưởng.
- Fail-closed: mọi lớp kích hoạt → không ghi DB, không để file mới trên đĩa, trả lý do; ghi một dòng log JSON `[html-design] rejected` (userId, projectId, screenId, via `web|mcp`, reasons).
- Chromium **không bao giờ** chạy trên host của app; app chỉ có `playwright-core`, không cài trình duyệt cho đường production.
- HTML gốc lưu `uploads/<screenId>/html/<sha256>.html`, không route nào phục vụ nó.
- `figmaNodeId` của gợi ý HTML: `html:` + đường dẫn chỉ số DOM tính từ section (vd `html:0.3.1`).
- Mọi export trong `lib/actions/*.ts` bọc `withUsage`; tool MCP qua `guard`; tên mới thêm vào `apps/web/src/lib/usage/registry.ts` (test drift sẽ đỏ nếu quên).
- Chuỗi giao diện có đủ `vi`, `en`, `ja` trong `apps/web/messages/`.

**Quyết định của plan (khác/chi tiết hơn spec, ghi lại):**
- Web chỉ thêm thiết kế vào **màn đã có** (y như form Figma trên web; màn mới tạo qua `screens/new` trước). Lõi vẫn nhận `CreateDesignTarget` cả hai kiểu.
- "Lớp 1 tắt" trong test bảo mật = gọi thẳng `renderHtmlSections` (bỏ qua `analyzeHtml`), không thêm cờ test vào code production.
- Thêm cờ `--proxy-server=127.0.0.1:9` + `--proxy-bypass-list=<-loopback>`: request nào lọt khỏi `route` (kể cả IP literal, vốn không đi qua `--host-resolver-rules`) rơi vào proxy chết.
- Sandbox riêng của Chromium trong container: tắt (`chromiumSandbox: false`); container (user `pwuser`, `cap_drop: ALL`, `no-new-privileges`, không mount gì của app) là lớp cô lập. Spec để lớp này là tuỳ chọn.
- Test render/bảo mật chạy bằng config riêng `test:render` (cần `docker compose up -d renderer` và Internet cho test CDN), cùng tư thế gọi tường minh như `test:mcp`.

## Review Focus

1. **Section ẩn mặc định** — agent hay để popup `hidden`/`display:none` → kích thước 0. Kỳ vọng: lỗi `section_empty` nêu tên section + gợi ý bỏ ẩn, không tạo gì. Test: Task 7.
2. **File không phải UTF-8** (Shift-JIS cho màn tiếng Nhật) hoặc có BOM — kỳ vọng: không UTF-8 → `not_utf8` rõ ràng; BOM UTF-8 → chấp nhận. Test: Task 4.
3. **Overlay `position:fixed` / phần tử tràn ra ngoài section** — kỳ vọng: gợi ý nằm ngoài hộp section bị bỏ, bbox không âm vô lý. Test: Task 1.
4. **Upload lại cùng một file vào cùng màn** — kỳ vọng: tạo thêm thiết kế mới (không có guard trùng như frame Figma), trên đĩa vẫn chỉ một file `<sha256>.html`; xoá một trong hai thiết kế không xoá file. Test: Task 8.
5. **Font CDN tải chậm** — chụp trước khi font xong → ảnh sai font. Kỳ vọng: chờ `document.fonts.ready`. Test: Task 7 (Google Fonts, kiểm `document.fonts.check`).

---

### Task 1: Hàm thuần trích gợi ý từ DOM (`packages/shared`)

**Files:**
- Create: `packages/shared/html-extract.ts`
- Modify: `packages/shared/index.ts` (export)
- Test: `packages/shared/__tests__/html-extract.test.ts`

**Interfaces:**
- Consumes: `ExtractedNode`, `area`, `overlapRatio` từ `extract.ts`; `ItemType`, `ITEM_TYPES` từ `specbundle.schema.ts`.
- Produces:
  - `interface HtmlRect { x: number; y: number; w: number; h: number }` (CSS px, toạ độ trang)
  - `interface HtmlRawElement { path: string; tag: string; role: string | null; inputType: string | null; hasHref: boolean; directText: string; ariaLabel: string | null; specName: string | null; specType: string | null; rect: HtmlRect; visible: boolean; ignored: boolean; docOrder: number }`
  - `const HTML_MAX_CANDIDATES = 500`
  - `htmlItemType(el: HtmlRawElement): ItemType | null`
  - `extractHtmlCandidates(elements: readonly HtmlRawElement[], section: HtmlRect): { candidates: ExtractedNode[]; truncated: boolean; unknownSpecTypes: string[] }`

- [ ] **Step 1: Test hỏng**
  - `htmlItemType`: `button`→Button; `role=button`→Button; `a`+`hasHref`→Link; `a` không href + text→Text; `input` type checkbox→Checkbox, radio→Radio, date/datetime-local→Datepicker, text/email/không type→Textbox; `textarea`→Textbox; `select`→Dropdown; `img`→Image; `svg`→Icon; `role=tab`→Tab; `role=switch`→Switch; `div` có `directText` khác rỗng→Text; `div` chỉ khoảng trắng→null; `specType='Tag'` ghi đè mọi thứ; `specType='Foo'` → bị bỏ qua (dùng suy luận) và xuất hiện trong `unknownSpecTypes`.
  - bbox: section `{x:0,y:100,w:400,h:800}`, phần tử `{x:40,y:180,w:200,h:40}` → `{x:0.1,y:0.1,w:0.5,h:0.05}`.
  - Bỏ: `visible=false`, `ignored=true`, `w=0`, phần tử nằm hoàn toàn ngoài section (Review Focus 3).
  - `figmaNodeId === 'html:' + path`; `figmaName` ưu tiên `specName` → `ariaLabel` → `directText` cắt 200 → `tag`; `textContent` cắt 2.000.
  - `nestedInFigmaId`: label nằm trọn trong button (≥85%) → trỏ button.
  - `badge` theo thứ tự đọc trên→dưới, trái→phải (1..N); `zOrder = docOrder`.
  - 501 phần tử hợp lệ → 500 gợi ý (500 cái đầu theo thứ tự đọc), `truncated: true`.
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter @screen-spec/shared exec vitest run __tests__/html-extract.test.ts`
- [ ] **Step 3: Cài đặt** trong `packages/shared/html-extract.ts`; nesting dùng lại `area`/`overlapRatio` đúng quy tắc của `extractNodes` (cha = gợi ý nhỏ nhất lớn hơn hẳn và chồng ≥ 0.85).
- [ ] **Step 4: Chạy lại, pass** + `pnpm --filter @screen-spec/shared typecheck`
- [ ] **Step 5: Commit** — `feat(shared): extract spec candidates from rendered HTML elements`

### Task 2: Dữ liệu `Design.source` và chặn tính năng chỉ-Figma

**Files:**
- Modify: `apps/web/prisma/schema.prisma` (Design: `source String @default("figma")`, `sourceHash String?`; FigmaSnapshot: `fileKey String?`, `frameNodeId String?`)
- Create: migration `apps/web/prisma/migrations/<ts>_add_design_source/migration.sql` (sinh bằng `pnpm prisma migrate dev --name add_design_source`)
- Modify (rà bằng `grep -rln "figmaSnapshot\|figmaFileKey\|fileKey" apps/web/src --exclude-dir=generated`): ít nhất `lib/actions/design-drift.ts`, `lib/actions/design-resync.ts`, `lib/design-ingest/drift.ts`, `lib/design-ingest/resync.ts`, `app/api/plugin/designs/[designId]/sync/route.ts`, `app/api/plugin/designs/preview/route.ts`, `app/api/plugin/files/[fileKey]/designs/route.ts`, `app/[locale]/projects/[projectId]/screens/[screenId]/import/page.tsx`, chỗ nào trong `lib/mcp/tools.ts` đọc `fileKey`
- Modify: `apps/web/tests/unit/support/fixtures.ts` (`createTestDesign` nhận `source?`)
- Modify: `CONTEXT.md` (mục **Thiết kế**: "Ảnh một trạng thái của màn, đến từ khung Figma, file HTML hoặc ảnh upload" + `_Code_`: `Design`, `Design.source`)
- Test: `apps/web/tests/unit/design-source-gating.test.ts`

**Interfaces:**
- Produces: `type DesignSource = 'figma' | 'html' | 'image'` và `DESIGN_SOURCES` trong `packages/shared/specbundle.schema.ts` (cùng tư thế `ITEM_TYPES`); `IngestErrorCode` thêm `'not_figma'`.

- [ ] **Step 1: Test hỏng** — với một design `source='html'` có `FigmaSnapshot` (fileKey null): `checkDesignDrift` và `resyncDesign` trả lỗi, không gọi Figma (mock `@/lib/figma/client` và assert không bị gọi); route plugin sync với `designId` đó → lỗi `not_figma`/404, không ghi gì. Design `source='figma'` cũ vẫn chạy như trước (test hiện có giữ xanh).
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:unit tests/unit/design-source-gating.test.ts`
- [ ] **Step 3: Schema + migration**; sửa mọi lỗi type do `fileKey` nullable bằng cách lọc `source === 'figma'` (không dùng `!`). Import page: `canCheckDrift = design.source === 'figma' && !!design.figmaSnapshot`.
- [ ] **Step 4: Chạy lại, pass** + `pnpm --filter web test:unit` toàn bộ + `pnpm --filter web exec tsc --noEmit`
- [ ] **Step 5: Commit** — `feat(db): Design.source; gate Figma-only paths on it`

### Task 3: Tách phần lưu dùng chung + upload ảnh

**Files:**
- Create: `apps/web/src/lib/design-ingest/persist.ts`, `apps/web/src/lib/design-ingest/image.ts`
- Modify: `apps/web/src/lib/design-ingest/create.ts`, `index.ts`, `errors.ts`
- Test: `apps/web/tests/unit/design-ingest-image.test.ts`

**Interfaces:**
- Consumes: `candidateRows` (prepare.ts), `DesignSource` (Task 2).
- Produces:
  - `insertDesignWithPool(tx: Prisma.TransactionClient, row: { designId: string; screenId: string; label: string; order: number; source: DesignSource; sourceHash: string | null; figma: { fileKey: string; frameNodeId: string; hashes: FrameHashes | null } | null; width: number; height: number; candidates: ExtractedNode[] | null }): Promise<void>` — `candidates: null` = không tạo snapshot; `[]` = snapshot rỗng (HTML 0 gợi ý, không từ chối).
  - `nextDesignOrder(tx, screenId): Promise<number>`
  - `resolveTarget(target: CreateDesignTarget): Promise<{ screenId: string; isNew: boolean }>` (pre-check màn khoá / mã trùng, tách từ create.ts)
  - `createDesignFromImage(input: { target: CreateDesignTarget; image: Buffer; label: string }): Promise<{ designId: string; screenId: string; width: number; height: number }>`
  - `IngestErrorCode` thêm: `'image_invalid' | 'image_too_large' | 'html_rejected' | 'renderer_unavailable' | 'renderer_busy' | 'render_timeout' | 'section_empty' | 'section_too_tall' | 'rate_limited'`; `IngestError` thêm field tuỳ chọn `details?: string[]`.

- [ ] **Step 1: Test hỏng** — `createDesignFromImage`: PNG 800×600 hợp lệ → Design `source='image'`, không snapshot, `width/height` đúng, file PNG trên đĩa; JPEG → lưu thành PNG (đọc lại bằng sharp, format png); bytes rác → `image_invalid`, không file; 11MB → `image_too_large`; 20000×10 → `image_too_large`; màn approved → `ScreenLockedError`, không file. `tests/unit/design-ingest.test.ts` hiện có giữ xanh (refactor không đổi hành vi Figma).
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:unit tests/unit/design-ingest-image.test.ts tests/unit/design-ingest.test.ts`
- [ ] **Step 3: Cài đặt** — tách từ `createDesignFromFrame` giữ nguyên thứ tự "ghi file trước transaction, xoá nếu rollback"; ảnh: `sharp(buf).rotate().png().toBuffer({ resolveWithObject: true })`, kiểm bytes trước khi decode.
- [ ] **Step 4: Chạy lại, pass**
- [ ] **Step 5: Commit** — `refactor(ingest): shared design persistence; add plain image designs`

### Task 4: Quét tĩnh HTML + cấu hình

**Files:**
- Create: `apps/web/src/lib/design-ingest/html/limits.ts`, `html/config.ts`, `html/scan.ts`
- Modify: `apps/web/package.json` (thêm `parse5` bản chính xác)
- Test: `apps/web/tests/unit/html/scan.test.ts`, fixtures `apps/web/tests/fixtures/html/clean-*.html`

**Interfaces:**
- Produces:
  - `limits.ts`: mọi hằng số ở Global Constraints (`HTML_MAX_BYTES`, `HTML_MAX_SECTIONS`, `HTML_MAX_ELEMENTS`, `HTML_MAX_DEPTH`, `HTML_MAX_SECTION_CSS_HEIGHT`, `HTML_WIDTH_MIN/MAX/DEFAULT`, `HTML_DEVICE_SCALE`, `FETCH_MAX_BYTES`, `FETCH_TIMEOUT_MS`, `FETCH_MAX_REDIRECTS`, `IMAGE_MAX_BYTES`, `IMAGE_MAX_EDGE`, `RENDER_QUEUE_MAX_WAITING`).
  - `htmlDesignConfig(): { allowedHosts: string[]; rendererWsUrl: string; timeoutMs: number }`
  - `type HtmlViolation = { rule: 'not_utf8' | 'too_large' | 'empty' | 'forbidden_tag' | 'forbidden_url' | 'forbidden_script_src' | 'forbidden_script_api' | 'nested_design' | 'too_many_sections' | 'too_many_elements' | 'too_deep'; line: number | null; detail: string }`
  - `type HtmlSectionInfo = { index: number; label: string; width: number | null }`
  - `type HtmlAnalysis = { ok: true; html: string; sections: HtmlSectionInfo[]; wholePage: boolean; title: string | null; warnings: string[] } | { ok: false; violations: HtmlViolation[] }`
  - `analyzeHtml(bytes: Buffer, opts: { allowedHosts: readonly string[] }): HtmlAnalysis` — `index` = vị trí trong `document.querySelectorAll('[data-design]')`; `wholePage` → một section `{ index: 0, label: title ?? '', width: null }`.

- [ ] **Step 1: Test hỏng** — mỗi luật ở spec §4 lớp 1 có ít nhất một case, trả đúng `rule` và `line`:
  - thẻ: `iframe`, `frame`, `object`, `embed`, `base`, `meta http-equiv=refresh`, `form action`, `link rel=prefetch` → `forbidden_tag`
  - URL: `img src=http://…`, `https://169.254.169.254/`, `https://[::1]/`, `https://localhost/`, `https://intranet/`, `https://x.local/`, `file:///etc/passwd`, `javascript:…`, `srcset` có một URL xấu, `style="background:url(http://…)"`, `<style>@import url(https://evil.com/x.css)</style>` → `forbidden_url`
  - `<script src="https://evil.com/a.js">` → `forbidden_script_src`; `<script src="https://cdn.tailwindcss.com">` → ok
  - script inline / `onclick` chứa `fetch(`, `new WebSocket`, `XMLHttpRequest`, `eval(`, `Function(`, `atob(`, `location.href=`, `import(`, chuỗi `\x66\x65\x74\x63\x68` → `forbidden_script_api`
  - `data-design` lồng nhau → `nested_design`; 21 section → `too_many_sections`; 20.001 phần tử → `too_many_elements`; độ sâu 257 → `too_deep`
  - 5MB+1 → `too_large`; Shift-JIS → `not_utf8`; UTF-8 có BOM → ok (Review Focus 2); body rỗng → `empty`
  - Sạch: `clean-tailwind.html` (Tailwind CDN + Google Fonts + 3 section, một có `data-width="390"`) → ok, nhãn và width đúng; `clean-no-sections.html` → `wholePage: true`, label = `<title>`; nhãn trùng → warning; URL tương đối `logo.png` → warning, không lỗi
  - Gom: file có 3 vi phạm → trả cả 3 (không dừng ở cái đầu).
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:unit tests/unit/html/scan.test.ts`
- [ ] **Step 3: Cài đặt** — `parse5.parse(html, { sourceCodeLocationInfo: true })`, duyệt cây một lượt; UTF-8 kiểm bằng `new TextDecoder('utf-8', { fatal: true })`; host so khớp chính xác (không wildcard).
- [ ] **Step 4: Chạy lại, pass**
- [ ] **Step 5: Commit** — `feat(html-design): static safety scan and section discovery`

### Task 5: CSP, tải hộ CDN, hàng đợi, rate limit enforce

**Files:**
- Create: `apps/web/src/lib/design-ingest/html/csp.ts`, `html/fetch-allowed.ts`, `html/render-queue.ts`
- Modify: `apps/web/src/lib/rate-limit.ts`
- Test: `apps/web/tests/unit/html/csp.test.ts`, `html/fetch-allowed.test.ts`, `html/render-queue.test.ts`, `tests/unit/rate-limit.test.ts` (thêm case)

**Interfaces:**
- Produces:
  - `buildCsp(allowedHosts: readonly string[]): string` — đúng chuỗi ở spec §4 lớp 2, host dạng `https://<host>`.
  - `injectCsp(html: string, csp: string): string` — chèn `<meta http-equiv="Content-Security-Policy" content="…">` ngay sau `<!doctype …>` nếu có, không thì ở đầu chuỗi.
  - `fetchAllowed(url: string, allowedHosts: readonly string[], fetchImpl?: typeof fetch): Promise<{ status: number; headers: Record<string, string>; body: Buffer }>` — ném `FetchRefused(reason)` khi không phải https, host ngoài allowlist, redirect ra ngoài allowlist hoặc quá 3 lần, body > 5MB, quá 5s. `redirect: 'manual'`, tự đi từng bước.
  - `runRenderExclusive<T>(fn: () => Promise<T>): Promise<T>` — ném `IngestError('renderer_busy')` khi đã có 3 lượt chờ.
  - `rate-limit.ts`: thêm `html_render: { limit: 10, windowSec: 600 }`; `checkLimits(subject, names, opts?: { alwaysEnforce?: boolean })` — `alwaysEnforce` bỏ qua cả `off` lẫn `log`.

- [ ] **Step 1: Test hỏng** — `injectCsp` giữ doctype ở đầu; `fetchAllowed` với `fetchImpl` giả: http → refused; `evil.com` → refused; 302 từ `cdn.jsdelivr.net` sang `evil.com` → refused; 4 redirect hợp lệ → refused; body 5MB+1 (stream) → refused; hợp lệ → body đúng. Hàng đợi: lượt thứ 5 đồng thời → `renderer_busy`; các lượt chạy tuần tự (không chồng). Rate: `RATE_LIMIT_MODE=log` + `alwaysEnforce` → lượt thứ 11 trong 600s bị từ chối; `RATE_LIMIT_MODE=off` + `alwaysEnforce` → vẫn từ chối.
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:unit tests/unit/html tests/unit/rate-limit.test.ts`
- [ ] **Step 3: Cài đặt**
- [ ] **Step 4: Chạy lại, pass**
- [ ] **Step 5: Commit** — `feat(html-design): CSP, allowlisted fetch proxy, render queue, enforced render limit`

### Task 6: Container renderer

**Files:**
- Create: `apps/renderer/package.json` (`@screen-spec/renderer`, private, `type: module`, deps chính xác `playwright-core@1.62.1`, `ws@<bản trong lockfile hoặc 8.x mới nhất cố định>`), `apps/renderer/flags.mjs`, `apps/renderer/server.mjs`, `apps/renderer/Dockerfile`, `apps/renderer/README.md`
- Modify: `docker-compose.yml` (service `renderer`), `README.md` (mục chạy renderer + biến môi trường)

**Interfaces:**
- Produces: WebSocket endpoint `ws://<host>:3100/` tương thích `chromium.connect()`; `CHROMIUM_FLAGS` trong `flags.mjs`:
  `--host-resolver-rules=MAP * ~NOTFOUND`, `--proxy-server=127.0.0.1:9`, `--proxy-bypass-list=<-loopback>`, `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, `--webrtc-ip-handling-policy=disable_non_proxied_udp`, `--js-flags=--max-old-space-size=256`, `--disable-background-networking`, `--disable-component-update`, `--no-pings`.

- [ ] **Step 1: Viết `server.mjs`** — HTTP server cổng 3100; mỗi kết nối WS: `chromium.launchServer({ headless: true, args: CHROMIUM_FLAGS, chromiumSandbox: false, host: '127.0.0.1', port: 0 })`, nối hai chiều WS client ↔ `browserServer.wsEndpoint()`, đóng một bên thì `browserServer.close()`; tối đa 1 kết nối (kết nối thứ hai đóng code 1013); mỗi kết nối bị cắt cứng sau 60s. Client không truyền được launch option nào.
- [ ] **Step 2: Dockerfile** — `FROM mcr.microsoft.com/playwright:v1.62.1-noble`, chỉ copy `apps/renderer`, `npm ci --omit=dev`, `USER pwuser`, `EXPOSE 3100`, `CMD ["node","server.mjs"]`. Compose: `build: ./apps/renderer`, `ports: ['127.0.0.1:3100:3100']`, `init: true`, `shm_size: 1gb`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `read_only: true`, `tmpfs: [/tmp]`, `environment: { HOME: /tmp }`, không volume.
- [ ] **Step 3: Kiểm** — `docker compose up -d --build renderer` rồi `node -e "require('playwright-core').chromium.connect('ws://127.0.0.1:3100/').then(async b=>{const p=await b.newPage();await p.setContent('<h1>ok</h1>');console.log(await p.textContent('h1'));await b.close()})"` (chạy trong `apps/web`). Kỳ vọng in `ok`. Mở 2 kết nối cùng lúc → cái thứ hai bị đóng.
- [ ] **Step 4: Commit** — `feat(renderer): isolated Chromium container for HTML designs`

### Task 7: Render client + harness `test:render`

**Files:**
- Create: `apps/web/src/lib/design-ingest/html/collect.ts`, `html/render.ts`, `html/raw-schema.ts`
- Create: `apps/web/vitest.render.config.ts`, `apps/web/tests/render/global-setup.ts`, `apps/web/tests/render/render.test.ts`, fixtures `apps/web/tests/fixtures/html/render-*.html`
- Modify: `apps/web/package.json` (dep `playwright-core@1.62.1` chính xác; script `"test:render": "vitest run --config vitest.render.config.ts"`), `package.json` gốc (`test:render`)

**Interfaces:**
- Consumes: `htmlDesignConfig`, `buildCsp`, `injectCsp`, `fetchAllowed`, `runRenderExclusive`, limits (Task 4–5); `HtmlRawElement`, `HtmlRect` (Task 1).
- Produces:
  - `collectElements(sectionIndex: number | null): { rect: HtmlRect; elements: HtmlRawElement[] }` — hàm chạy trong trang qua `page.evaluate`; `null` = toàn trang (`document.documentElement`, rect `{0,0,scrollWidth,scrollHeight}`).
  - `htmlRawElementSchema` (zod) — bbox số hữu hạn, chuỗi đã cắt, ≤ 20.000 phần tử.
  - `interface RenderSectionRequest { index: number | null; label: string; width: number }`
  - `interface RenderedSection { index: number | null; label: string; png: Buffer; rect: HtmlRect; elements: HtmlRawElement[] }`
  - `renderHtmlSections(html: string, sections: readonly RenderSectionRequest[], opts?: Partial<{ allowedHosts: string[]; wsUrl: string; timeoutMs: number }>): Promise<RenderedSection[]>` — ném `IngestError` với code `html_rejected` (details = lý do bẫy), `renderer_unavailable`, `render_timeout`, `section_empty`, `section_too_tall`.

- [ ] **Step 1: Harness** — `global-setup.ts` thử kết nối `RENDERER_WS_URL`, thất bại → ném "Chạy `docker compose up -d renderer` trước"; dùng chung DB setup của unit (`tests/unit/global-setup.ts`) để Task 8–9 dùng được.
- [ ] **Step 2: Test hỏng** (`render.test.ts`):
  - `render-tailwind.html` (Tailwind CDN, nút `bg-red-600`): PNG rộng 2×1440; pixel giữa nút là đỏ (±10 mỗi kênh của `#dc2626`) — chứng minh tải hộ CDN chạy.
  - 3 section, một `data-width="390"` → 3 PNG, section đó rộng 780px.
  - Google Fonts: trong lúc render `document.fonts.check('16px Inter')` là true trước khi chụp (Review Focus 5) — expose qua kết quả debug hoặc kiểm bằng ảnh, builder chọn.
  - Section `display:none` → `section_empty` có tên section (Review Focus 1).
  - Section cao 8.001px → `section_too_tall`.
  - `elements` của form đăng nhập chứa input, button với rect đúng (±1px).
- [ ] **Step 3: Chạy, thấy hỏng** — `pnpm --filter web test:render tests/render/render.test.ts`
- [ ] **Step 4: Cài đặt `renderHtmlSections`** — trong `runRenderExclusive`: `chromium.connect(wsUrl, { timeout: 5000 })` (lỗi → `renderer_unavailable`); `browser.newContext({ deviceScaleFactor: 2, serviceWorkers: 'block', acceptDownloads: false, javaScriptEnabled: true, viewport: { width, height: 900 } })`; bẫy theo spec §4 lớp 3: `context.route('**', …)` (`data:`/`blob:` → continue; allowlist → `fetchAllowed` + `route.fulfill`; còn lại → abort + ghi lý do), `context.routeWebSocket('**', ws => { trip; ws.close() })`, `page.on('popup'|'download')`, `page.on('framenavigated')` cho main frame sau `setContent` và mọi frame con, CDP `Log.enable` + `Log.entryAdded` (vi phạm CSP); mỗi nhóm width: trang mới, `setContent(injectCsp(html, buildCsp(hosts)), { waitUntil: 'load' })`, chờ `document.fonts.ready` + 1s ổn định; mỗi section: kiểm rect (0 → `section_empty`, > 8.000 → `section_too_tall`), `collectElements`, validate zod, `locator.screenshot()` (toàn trang: `page.screenshot({ fullPage: true })`); bất kỳ bẫy nào bật → dừng, `html_rejected`. Toàn bộ trong `Promise.race` với `timeoutMs` → `render_timeout`; `finally` luôn `browser.close()`.
- [ ] **Step 5: Chạy lại, pass**
- [ ] **Step 6: Commit** — `feat(html-design): render sections through the isolated renderer`

### Task 8: Lõi `createDesignsFromHtml` + dọn file khi xoá thiết kế

**Files:**
- Create: `apps/web/src/lib/design-ingest/html/create.ts`, `html/audit.ts`, `html/index.ts`
- Modify: `apps/web/src/lib/design-ingest/index.ts`, `apps/web/src/lib/actions/designs.ts` (`deleteDesign`), `apps/web/src/lib/uploads-path.ts` (`designHtmlPath(screenId, sha256)`)
- Test: `apps/web/tests/unit/html/create.test.ts` (render giả), `apps/web/tests/render/create.test.ts` (render thật, một case đầu-cuối)

**Interfaces:**
- Consumes: `analyzeHtml` (T4), `renderHtmlSections` (T7), `extractHtmlCandidates` (T1), `insertDesignWithPool`/`resolveTarget`/`nextDesignOrder` (T3).
- Produces:
  - `interface CreateHtmlDesignsInput { target: CreateDesignTarget; html: Buffer; fileName: string | null; width: number; sectionIndexes: number[] | null }` (`null` = tất cả)
  - `interface CreateHtmlDesignsResult { screenId: string; designs: { id: string; label: string; width: number; height: number; candidateCount: number }[]; warnings: string[] }`
  - `createDesignsFromHtml(input: CreateHtmlDesignsInput, deps?: { render?: typeof renderHtmlSections }): Promise<CreateHtmlDesignsResult>`
  - `logHtmlRejection(e: { userId: string; projectId: string; screenId: string | null; via: 'web' | 'mcp'; reasons: string[] }): void`

- [ ] **Step 1: Test hỏng** (`tests/unit/html/create.test.ts`, render giả trả PNG từ sharp + elements cố định):
  - 3 section, chọn `[0,2]` → 2 Design `source='html'`, cùng `sourceHash`, mỗi cái có snapshot + candidate đúng số, `order` liên tiếp; nhãn rỗng → "Thiết kế n"; toàn trang không title → `fileName` → `'HTML design'`.
  - Vi phạm quét tĩnh → `html_rejected`, `render` giả **không** được gọi.
  - Render giả ném ở section thứ 2 → không Design nào, không PNG, không file html mới (tất cả hoặc không).
  - Màn approved → `ScreenLockedError` trước khi render.
  - 0 gợi ý → vẫn tạo, warning chứa "kéo khung".
  - `sectionIndexes` có chỉ số không tồn tại → lỗi, không render.
  - Upload cùng file 2 lần → 2 bộ thiết kế, đúng 1 file `html/<sha>.html`; `deleteDesign` một thiết kế → file còn; xoá hết thiết kế trỏ tới hash → file bị xoá (Review Focus 4).
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:unit tests/unit/html/create.test.ts`
- [ ] **Step 3: Cài đặt** — thứ tự: `resolveTarget` → `analyzeHtml` → chọn section → `render` → `extractHtmlCandidates` → `sharp` re-encode từng PNG (kiểm kích thước ≈ rect×2, lệch > 2px → `html_rejected`) → ghi html (chỉ nếu chưa có) + PNG → một transaction tạo mọi Design → lỗi thì xoá PNG vừa ghi và file html nếu do lượt này tạo. `deleteDesign`: sau transaction, nếu `sourceHash` và không còn Design nào cùng màn cùng hash → unlink.
- [ ] **Step 4: Chạy lại, pass** + một case đầu-cuối thật trong `tests/render/create.test.ts` (`render-tailwind.html` → Design + candidate trong DB) bằng `pnpm --filter web test:render`
- [ ] **Step 5: Commit** — `feat(html-design): create designs from an HTML file, all or nothing`

### Task 9: Bộ test bảo mật

**Files:**
- Create: `apps/web/tests/fixtures/html-malicious/*.html` (dùng placeholder `{{CANARY}}`), `apps/web/tests/render/support/canary.ts`, `apps/web/tests/render/security.test.ts`

**Interfaces:**
- Consumes: `analyzeHtml`, `renderHtmlSections`, `createDesignsFromHtml`.
- Produces: `startCanary(): Promise<{ urls: string[]; hits: () => number; close: () => Promise<void> }>` — HTTP server `0.0.0.0:<cổng ngẫu nhiên>`, `urls` gồm `http://127.0.0.1:<p>` và `http://host.docker.internal:<p>`.

- [ ] **Step 1: Viết fixtures** — một file cho mỗi đường: iframe `http://169.254.169.254/latest/meta-data/`, `<img src="{{CANARY}}/img">`, `fetch('{{CANARY}}')`, `window['fe'+'tch']('{{CANARY}}')`, `new WebSocket('ws://…')`, `<iframe src="file:///etc/passwd">`, `meta refresh` tới canary, `<base href>`, `while(true){}`, trang cao 100.000px, `navigator.serviceWorker.register`, `RTCPeerConnection` tới STUN canary, `window.open`, CSS `background:url({{CANARY}})`, `<link rel=stylesheet href="{{CANARY}}">`, `@font-face` src canary.
- [ ] **Step 2: Test** — với mỗi fixture, hai lượt:
  1. `createDesignsFromHtml` đầy đủ → reject (`html_rejected`, `render_timeout` hoặc `section_too_tall` tuỳ fixture, ghi rõ trong bảng kỳ vọng của test);
  2. `renderHtmlSections` trực tiếp (lớp 1 tắt) → reject với **lớp trình duyệt** (không được pass).
  Sau mỗi lượt: `canary.hits() === 0`, `prisma.design.count() === 0`, `uploads/` không có file mới. Sau `while(true)`: một lượt render sạch ngay sau đó vẫn thành công (renderer hồi phục).
- [ ] **Step 3: Chạy** — `pnpm --filter web test:render tests/render/security.test.ts`. Fixture nào lọt lớp trình duyệt → sửa Task 7 cho tới khi xanh, không nới test.
- [ ] **Step 4: Commit** — `test(html-design): malicious HTML suite, each layer on its own`

### Task 10: Route handler web

**Files:**
- Create: `apps/web/src/app/api/screens/[screenId]/designs/html/analyze/route.ts`, `…/designs/html/route.ts`, `…/designs/image/route.ts`, `apps/web/src/lib/design-ingest/web-route.ts`
- Modify: `apps/web/src/lib/usage/registry.ts`
- Test: `apps/web/tests/unit/html/routes.test.ts` (mock session như `background-route.test.ts`; `vi.mock('@/lib/design-ingest/html/render')`)

**Interfaces:**
- Consumes: `analyzeHtml`, `createDesignsFromHtml`, `createDesignFromImage`, `checkLimits(…, { alwaysEnforce: true })`, `logHtmlRejection`.
- Produces:
  - `POST …/designs/html/analyze` multipart `file` → 200 `{ ok: true, sections, wholePage, title, warnings }` | 422 `{ ok: false, violations }`
  - `POST …/designs/html` multipart `file`, `width`, `sections` (JSON `number[]`) → 200 `CreateHtmlDesignsResult` | 422 `{ code, details }` | 429 `{ retryAfterSec }` | 503 `{ code: 'renderer_unavailable' | 'renderer_busy' }`
  - `POST …/designs/image` multipart `file`, `label` → 200 `{ designId, width, height }` | 422
  - `designUploadRoute(name: string, maxBytes: number, handler: (ctx: { user: SessionUser; screenId: string; form: FormData }) => Promise<Response>)` — 401 khi chưa đăng nhập (trước khi đọc params/body), 404 khi không có quyền `editor` (như route background), `Content-Length` > `maxBytes` + 64KB → 413 trước khi đọc body.

- [ ] **Step 1: Test hỏng** — chưa đăng nhập → 401; `reviewer` → 404; analyze file xấu → 422 có `violations`; create thành công → 200 + Design trong DB; lượt create thứ 11 trong 600s → 429 kể cả `RATE_LIMIT_MODE=log`; renderer mock ném `renderer_unavailable` → 503; ảnh hợp lệ → 200; body 6MB → 413; `width=100` hoặc `3000` → 422 trước khi render; file `.txt` → 422; mỗi lần bị từ chối vì bảo mật → `console.warn` được gọi với `[html-design] rejected` (spy).
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:unit tests/unit/html/routes.test.ts`
- [ ] **Step 3: Cài đặt** — handler gọi lõi bọc `withUsage('createHtmlDesigns' | 'analyzeHtmlDesign' | 'createImageDesign', …)`; thêm 3 tên vào registry; `revalidatePath('/', 'layout')` sau khi tạo.
- [ ] **Step 4: Chạy lại, pass** + `pnpm --filter web test:unit tests/unit/usage`
- [ ] **Step 5: Commit** — `feat(html-design): web upload routes for HTML and image designs`

### Task 11: Tool MCP `create_design_from_html`

**Files:**
- Create: `apps/web/src/lib/mcp/design-tools.ts`
- Modify: `apps/web/src/lib/mcp/tools.ts` (`registerMcpTools` gọi `registerDesignTools`), `apps/web/src/lib/usage/registry.ts`, `apps/web/src/lib/mcp/server-instructions.ts` (một dòng về cách tạo thiết kế từ HTML), `docs/agent-access.md`
- Test: `apps/web/tests/mcp/create-design-from-html.test.ts` (đăng ký, quyền, từ chối), case thành công trong `apps/web/tests/render/mcp-tool.test.ts` gọi handler lõi

**Interfaces:**
- Consumes: `createDesignsFromHtml`, `analyzeHtml`, `checkLimits(…, { alwaysEnforce: true })`, `logHtmlRejection`, `mcpAuthorize`, `makeToolGuard(actor, 'write')`.
- Produces: tool `create_design_from_html`, input `{ screenId: string; html: string (≤ 5MB byte UTF-8); width?: number (320–2560, mặc định 1440); sections?: string[] }`, output `{ designs: { id, label, width, height, candidateCount }[]; warnings: string[] }`; `sections` là nhãn → đổi sang chỉ số qua `analyzeHtml`; nhãn không tồn tại → `businessError` liệt kê nhãn có sẵn.

- [ ] **Step 1: Test hỏng** — tool có trong `tools/list`; key `reviewer` → lỗi quyền; HTML có `fetch(` → `businessError` chứa `forbidden_script_api` + câu hướng dẫn sửa; nhãn lạ → lỗi liệt kê nhãn. Mô tả tool chứa: cách dùng `data-design`/`data-width`/`data-spec-name`/`data-spec-type`/`data-spec-ignore`, danh sách allowlist, "không dùng fetch/iframe/form action".
- [ ] **Step 2: Chạy, thấy hỏng** — `pnpm --filter web test:mcp tests/mcp/create-design-from-html.test.ts`
- [ ] **Step 3: Cài đặt** + thêm tool vào `docs/agent-access.md`
- [ ] **Step 4: Chạy lại, pass** + `pnpm --filter web test:render tests/render/mcp-tool.test.ts`
- [ ] **Step 5: Commit** — `feat(mcp): create_design_from_html`

### Task 12: Giao diện nguồn thiết kế + i18n

**Files:**
- Create: `apps/web/src/components/design-source-tabs.tsx`, `apps/web/src/components/html-design-form.tsx`, `apps/web/src/components/image-design-form.tsx`
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/import/page.tsx`, `apps/web/src/components/design-manager.tsx` (`DesignRow.source`, nhãn nguồn, ẩn kiểm tra/cập nhật khi không phải Figma), `apps/web/messages/{vi,en,ja}.json` (namespace `DesignSource`)
- Test: `apps/web/tests/unit/html/design-row.test.ts`

**Interfaces:**
- Consumes: 3 route ở Task 10.
- Produces: `toDesignRow(design): DesignRow` tách khỏi page để test; `DesignRow.source: DesignSource`.

- [ ] **Step 1: Test hỏng** — `toDesignRow`: `source='html'` có snapshot → `canCheckDrift: false`, `candidateCount` đúng; `source='image'` → 0 gợi ý, `canCheckDrift: false`; `figma` giữ như cũ.
- [ ] **Step 2: Chạy, thấy hỏng, cài đặt, pass** — `pnpm --filter web test:unit tests/unit/html/design-row.test.ts`
- [ ] **Step 3: Form** theo sketch ở spec §2: tab `[Figma] [HTML] [Ảnh]` (Figma mặc định nếu user có token Figma, ngược lại HTML); HTML: chọn file + khổ rộng (1440/390/tuỳ chỉnh) → "Phân tích" → danh sách section có checkbox + width + cảnh báo, hoặc danh sách vi phạm (dòng + cách sửa) → "Tạo thiết kế" (khoá nút khi đang chạy) → kết quả số gợi ý từng thiết kế, cảnh báo 0 gợi ý; Ảnh: chọn file + nhãn → "Tải lên". Theo `docs/design-system.md`. Chuỗi đủ vi/en/ja.
- [ ] **Step 4: Kiểm trên app thật** (skill `run`): upload `tests/fixtures/html/clean-tailwind.html` → 3 thiết kế; mở curate, click chọn một gợi ý tạo được mục spec; upload fixture độc hại → thấy vi phạm, không có thiết kế; upload PNG → thiết kế có, kéo khung gắn neo được. `pnpm --filter web lint` sạch.
- [ ] **Step 5: Commit** — `feat(web): add designs from HTML or image on the import page`
