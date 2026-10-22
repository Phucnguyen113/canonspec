# Backup / restore toàn bộ instance (chuyển server)

Ngày: 2026-10-08 · Trạng thái: đã duyệt thiết kế, chờ review spec

## Bối cảnh

Khi chuyển app sang server mới, hiện phải làm tay ba việc rời rạc: `pg_dump` DB, copy thư mục
`apps/web/uploads/` (ảnh design), rồi import lại. Dễ sót, không có gì kiểm tra kết quả.

Hai ràng buộc khiến việc này không chỉ là "copy file":

- Đường dẫn ảnh được suy ra từ id trong DB: `uploads/<screenId>/<designId>.png`
  (`src/lib/uploads.ts`), và cột `Design.backgroundImage` chứa
  `/api/screens/{screenId}/designs/{id}/background`. **Mọi id phải giữ nguyên** khi chuyển.
- Token Figma của user được mã hoá AES-256-GCM bằng `FIGMA_TOKEN_ENCRYPTION_KEY`. Server mới phải
  dùng **đúng key cũ**, nếu không token đã lưu thành rác.

## Mục tiêu

- Một lệnh trên server cũ tạo ra **một file** chứa toàn bộ dữ liệu: DB + ảnh.
- Một lệnh trên server mới khôi phục file đó, **tự kiểm tra** kết quả, và từ chối chạy khi điều
  kiện không an toàn.

## Ngoài phạm vi

- Export/import từng project vào một instance đã có dữ liệu (cần remap id, ghép user).
- Nút backup/restore trên UI admin.
- Backup định kỳ / tự động, lưu trữ lên S3.
- Mang theo file `.env` (chứa secret — người vận hành tự chuyển, script chỉ nhắc).

## Giao diện dòng lệnh

Chạy từ `apps/web`, script tự đọc `apps/web/.env` (`process.loadEnvFile`, giống
`scripts/import-allowed-logins.ts`) để lấy `DATABASE_URL`.

```bash
pnpm instance:export [--out <dir>] [--docker-container <name>]
pnpm instance:import <file.tar.gz> [--force] [--docker-container <name>]
```

- `--out`: thư mục ghi file backup, mặc định thư mục hiện tại.
- `--docker-container`: chạy `pg_dump`/`pg_restore` bên trong container Postgres (xem bên dưới).
- `--force` (chỉ import): cho phép ghi đè DB đích đã có dữ liệu.

Thêm alias ở root `package.json`: `pnpm instance:export` / `pnpm instance:import` →
`pnpm --filter web ...`.

Exit code: `0` thành công; khác `0` khi bất kỳ bước kiểm tra nào thất bại, kèm thông báo nói rõ
cần làm gì.

## Định dạng file backup

Tên: `screenspec-backup-YYYYMMDD-HHmmss.tar.gz` (giờ UTC). Nội dung:

```
manifest.json
db.dump                         # pg_dump -Fc --no-owner --no-acl
uploads/<screenId>/<designId>.png
```

`manifest.json` (validate bằng zod khi import):

```jsonc
{
  "formatVersion": 1,
  "createdAt": "2026-10-08T06:30:00.000Z",
  "postgresServerVersion": "17.6",
  "liveExport": false,                             // có connection khác vào DB lúc export

  "migrations": ["20260711075615_init", "..."],   // migration_name đã apply, theo thứ tự
  "rowCounts": { "Project": 12, "Screen": 340, "...": 0 },  // mọi bảng trong schema public
  "dbDump": { "sha256": "…", "bytes": 1234567 },
  "uploads": [ { "path": "<screenId>/<designId>.png", "sha256": "…", "bytes": 456789 } ],
  "warnings": ["Design ck… không có file ảnh"]
}
```

`formatVersion` khác `1` → import từ chối.

## Chạy pg_dump / pg_restore

Hai chế độ:

- **Local** (mặc định): dùng `pg_dump`/`pg_restore` trong `PATH`, kết nối bằng `DATABASE_URL`.
  Trước khi chạy, so major version của binary với `SHOW server_version` của server; binary cũ
  hơn server → dừng, gợi ý dùng `--docker-container`.
- **Docker** (`--docker-container <name>`): `docker exec -i <name> pg_dump ...` (export ghi
  stdout ra file; import đẩy file vào stdin của `pg_restore`). Bên trong container kết nối qua
  socket local với user/database lấy từ `DATABASE_URL`, mật khẩu qua `PGPASSWORD` — không phụ
  thuộc port map ra host (5432 hay 5433). Prod đã chạy Postgres 17 trong Docker theo
  `docs/deployment.md`, nên đây là chế độ khuyến nghị cho prod. Lỗi "container không tồn tại"
  gợi ý `docker ps`.

`DATABASE_URL` có tham số `?schema=public` — bỏ query string trước khi đưa cho công cụ Postgres.

## Luồng export

1. Đọc `.env`, xác định chế độ pg, kiểm tra version.
2. Tạo thư mục staging tạm (`fs.mkdtemp` trong `os.tmpdir()`). Ghi nhận `liveExport` (có
   connection khác vào DB hay không, qua `pg_stat_activity`).
3. `pg_dump -Fc --no-owner --no-acl` → `staging/db.dump`. **Dump DB trước, copy ảnh sau**:
   mọi `Design` có trong dump đã được tạo trước thời điểm dump nên file ảnh đã tồn tại; ảnh
   upload thêm trong lúc export chỉ là file thừa vô hại.
4. Đọc `_prisma_migrations` (chỉ các dòng `finished_at IS NOT NULL AND rolled_back_at IS NULL`)
   và `count(*)` từng bảng trong schema `public` (trừ `_prisma_migrations`). Đếm trong **cùng
   một transaction `REPEATABLE READ`** với thời điểm gần dump nhất có thể; vì export có thể chạy
   khi app đang chạy, số đếm có thể lệch dump vài dòng — xem mục kiểm tra số row khi import.
5. Copy cây `uploads/` vào `staging/uploads/`, tính sha256 + kích thước từng file.
6. Kiểm tra mỗi `Design` (id, screenId) có file tương ứng; thiếu → ghi vào `warnings`, in ra,
   **không** chặn export.
7. Ghi `manifest.json`, đóng gói bằng `tar -czf` của hệ thống (có sẵn trên Linux/macOS), xoá
   staging.
8. In: đường dẫn file, dung lượng, số ảnh, số cảnh báo, và lời khuyên "tắt app trước khi export
   nếu cần snapshot tuyệt đối nhất quán".

### Vấn đề số row khi app đang chạy

`pg_dump` lấy snapshot riêng, nên số đếm ở bước 4 có thể khác dữ liệu trong dump nếu có ghi
đồng thời. Để kiểm tra khi import vẫn có nghĩa: export kiểm tra `pg_stat_activity` — nếu có
connection khác vào DB, manifest đánh dấu `"liveExport": true` và import chỉ **cảnh báo** khi
lệch số row thay vì dừng. Khi export lúc app đã tắt (`liveExport: false`), lệch số row là lỗi.

## Luồng import

Mỗi bước thất bại → dừng, exit khác 0, chưa đụng tới dữ liệu nếu chưa qua bước 6.

1. Giải nén vào thư mục tạm (`tar -xzf`), validate `manifest.json`, kiểm tra sha256 của
   `db.dump` và **từng** file ảnh. Từ chối mọi entry có path tuyệt đối hoặc chứa `..`.
2. **Tương thích migration**: mọi tên trong `manifest.migrations` phải có trong
   `prisma/migrations/` của code hiện tại. Thiếu → "Backup tạo từ code mới hơn; hãy `git pull`
   trên server này trước." (Code mới hơn backup thì được — bước 8 sẽ migrate tiếp.)
3. Kiểm tra version `pg_restore` như export.
4. **App phải đang tắt**: query `pg_stat_activity` trên DB đích, loại trừ connection của chính
   script. Còn connection khác → dừng, gợi ý `sudo systemctl stop screen-spec`.
5. **DB đích phải trống**: schema `public` có bất kỳ bảng nào → dừng, trừ khi `--force`.
   Thư mục `uploads/` đích có file → cũng dừng, trừ khi `--force`.
6. Nếu `--force`: `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` và **đổi tên** thư mục
   `uploads/` cũ thành `uploads.bak-<timestamp>` (không xoá).
7. `pg_restore --no-owner --no-acl --single-transaction --exit-on-error -d <db>` — lỗi giữa
   chừng thì rollback toàn bộ, không để DB dở dang.
8. So `count(*)` từng bảng với `manifest.rowCounts` (xem quy tắc `liveExport` ở trên).
9. Đặt ảnh vào chỗ: copy staging vào `uploads.tmp-<timestamp>` cạnh thư mục đích, rồi `rename`
   thành `uploads/` (rename trong cùng filesystem là nguyên tử).
10. `pnpm exec prisma migrate deploy` — áp các migration mà code mới có thêm.
11. Kiểm tra lại mỗi `Design` có file ảnh; thiếu → in danh sách (cảnh báo, không lỗi — có thể đã
    thiếu từ server cũ, đối chiếu với `manifest.warnings`).
12. Xoá thư mục tạm, in tóm tắt và **checklist sau import**:
    - `FIGMA_TOKEN_ENCRYPTION_KEY` phải giống server cũ (bắt buộc).
    - `NEXTAUTH_SECRET` nên giống server cũ (không thì mọi người bị đăng xuất).
    - Domain đổi → cập nhật callback URL của GitHub OAuth App, `NEXTAUTH_URL`,
      `MCP_ALLOWED_HOSTS`, và build lại Figma plugin với `FIGMA_PLUGIN_SERVER_URL` mới.
    - `pnpm build` (nếu chưa) rồi `sudo systemctl start screen-spec`.

## Cấu trúc code

```
apps/web/scripts/instance-export.ts      # parse args, gọi lib, in kết quả, exit code
apps/web/scripts/instance-import.ts
apps/web/src/lib/instance-backup/
  manifest.ts     # zod schema, build/parse manifest, so sánh rowCounts, kiểm tra migration
  pg-tools.ts     # chạy pg_dump/pg_restore ở chế độ local hoặc docker, kiểm tra version
  archive.ts      # tar pack/unpack, sha256, kiểm tra path an toàn
  db-checks.ts    # pg_stat_activity, DB trống, đếm row, đọc _prisma_migrations, reset schema
  uploads.ts      # liệt kê/copy ảnh, kiểm tra Design ↔ file
  export.ts       # điều phối luồng export
  import.ts       # điều phối luồng import
```

- Các module này chạy ngoài Next.js, nên **không** import `src/lib/uploads.ts` (có
  `import 'server-only'`). Tách phần tính đường dẫn (`uploadsRoot`, `designImagePath`) ra một
  module không có `server-only` để cả app lẫn script dùng chung, `src/lib/uploads.ts` re-export
  lại — không đổi hành vi của app.
- Truy vấn DB dùng `pg` (đã có trong devDependencies). Giữ nguyên ở devDependencies: prod chạy
  `pnpm install --frozen-lockfile` không set `NODE_ENV=production`, nên devDependencies vẫn được
  cài — `prisma migrate deploy` và `tsx` (script hiện có) trên prod cũng đang dựa vào điều này.
  Không dùng Prisma Client vì import phải chạy trên DB trống, trước khi có bảng.
- Mọi lệnh ngoài gọi qua `execFile`/`spawn` với mảng tham số, không qua shell.

## Xử lý lỗi

- Thông báo lỗi luôn nói **bước nào** thất bại và **làm gì tiếp**.
- Thư mục tạm luôn được xoá trong `finally`, kể cả khi lỗi.
- Import thất bại trước bước 7: dữ liệu đích chưa bị đụng (ngoại trừ `--force` đã reset schema —
  khi đó `uploads.bak-*` vẫn còn, và người vận hành còn file backup gốc).
- Import thất bại ở bước 7: transaction rollback, schema trống.
- Import thất bại sau bước 7 (rename ảnh, migrate): in rõ trạng thái hiện tại và cách chạy lại
  (`--force`).

## Test

- **Unit (vitest, không cần DB)**: parse/validate manifest; kiểm tra tương thích migration (thiếu,
  thừa, đúng); so rowCounts theo `liveExport`; từ chối path `..`/tuyệt đối trong archive; chọn
  chế độ pg + so sánh version.
- **Integration (vitest harness hiện có, DB `screenspec_unit_test`)**: seed project/screen/design
  + file PNG vào `UPLOADS_DIR` tạm → export → import vào database thứ hai
  `screenspec_restore_unit_test` (đuôi `_unit_test`, qua `assertUnitTestDatabase`) với
  `UPLOADS_DIR` khác → so số row và sha256 ảnh. Thêm case: import vào DB không trống bị từ chối;
  `--force` thành công và tạo `uploads.bak-*`; archive bị sửa 1 byte bị từ chối do checksum.
  Integration test cần `pg_dump`/`pg_restore` — dùng chế độ docker với container Postgres dev
  nếu không có binary local; skip kèm lý do nếu không có cả hai.

## Tài liệu

- `docs/deployment.md`: thêm mục "Migrating to a new server" (export → `scp` → cài đặt server mới
  theo các bước 1–3 nhưng **thay** `prisma migrate deploy` bằng `instance:import` → start).
- `docs/huong-dan-cai-dat.md`: mục tương ứng bằng tiếng Việt.
