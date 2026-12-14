# Canonspec

Công cụ biên soạn spec màn hình: nhập thiết kế từ Figma, gắn từng mục spec vào một vùng
trên ảnh thiết kế, rồi xuất ra bộ spec đa ngôn ngữ cho khách hàng.

## Language

Bộ từ dưới đây là **tiếng Việt dùng trong trao đổi, tài liệu và chuỗi hiển thị**. `_Avoid_`
liệt kê những cách gọi tiếng Việt khác nên tránh, không phải định danh trong code. Mỗi mục ghi
kèm `_Code_`: định danh tiếng Anh mà code, tên hàm và tên test dùng cho đúng khái niệm đó.

### Spec dùng chung

**Spec dùng chung**:
Nội dung quy tắc cấp project, dùng lại được trên nhiều màn. Tồn tại độc lập — có thể được
tạo trước khi bất kỳ mục spec nào gán vào nó.
_Avoid_: Quy tắc nghiệp vụ lặp lại, spec chung, rule chung
_Code_: `SharedSpec`

**Mã CS-xx**:
Định danh người-đọc-được của một spec dùng chung ("CS-01" = Common Spec). Chỉ tới người
biên soạn và agent, không bao giờ tới khách hàng qua bản xuất. Cấp bằng "lớn nhất + 1", nên
xoá một mã ở giữa dãy để lại khoảng trống vĩnh viễn; xoá mã cao nhất thì mã đó được cấp lại
— giới hạn đã biết của cách cấp này.
_Avoid_: số hiệu, ID
_Code_: `SharedSpec.code`

**Mục spec tiêu thụ**:
Mục spec đang trỏ tới một spec dùng chung. Nội dung đã được sao xuống chính mục đó, nên mọi
thứ đọc spec không cần biết tới liên kết. Một spec dùng chung có 0 mục tiêu thụ là hợp lệ —
gọi nó là "mồ côi" là sai.
_Avoid_: node đã link, spec mồ côi (khi nói về 0 mục tiêu thụ)
_Code_: `consumer`; điều kiện là `Spec.sharedSpecId != null`

**Nhóm trùng nội dung**:
Các mục spec rời rạc có nội dung giống hệt nhau — ứng viên để gom thành một spec dùng chung.
Chưa phải spec dùng chung.
_Avoid_: quy tắc nghiệp vụ lặp lại
_Code_: `ContentDuplicateGroup`

### Biên soạn màn hình

**Màn**:
Một màn hình của sản phẩm. Đơn vị được duyệt: đã duyệt thì nội dung spec trên đó khoá lại.
_Avoid_: trang, page
_Code_: `Screen`

**Thiết kế**:
Ảnh một trạng thái của màn, đến từ khung Figma, file HTML hoặc ảnh upload. Một màn có nhiều thiết kế: màn con, popup, tooltip, ca lỗi. Chỉ thiết kế từ Figma mới kiểm tra lệch và cập nhật lại từ Figma.
_Avoid_: ảnh, hình nền
_Code_: `Design`, `Design.source`

**Mục spec**:
Một dòng nội dung spec. Hoặc gắn vào một vùng trên thiết kế, hoặc thuộc về cả màn khi
không có gì để chỉ vào (xử lý múi giờ, ràng buộc giữa hai trường, cảnh báo rời trang).
_Avoid_: dòng spec, phần tử
_Code_: `Node` (+ `Spec` cho phần nội dung của nó)

**Quy tắc nghiệp vụ**:
Mục spec thuộc cả màn: quy tắc không có vị trí trên thiết kế để chỉ vào. Item trên ảnh trỏ tới nó
bằng tham chiếu `@`, nên một quy tắc dùng cho nhiều item. Chốt trong design
`docs/archive/superpowers/specs/2026-10-16-business-rules-readable-refs-design.md` (ADR 0004). Cách viết câu có
mã: `docs/quy-uoc-viet-spec.md`.
_Avoid_: logic nghiệp vụ, BL (tên cũ trên giao diện)
_Code_: `Node` với `specScope='screen'`

**Mã BR-n**:
Mã của một quy tắc nghiệp vụ, riêng từng màn, cấp "lớn nhất + 1". Là trích dẫn, không phải tên:
mọi chỗ hiển thị đặt tên trước, mã sau, và người đọc tắt được mã. Đi vào bản xuất cho khách
(mặc định ẩn), khác mã CS-xx.
_Avoid_: số quy tắc, ID quy tắc
_Code_: `Node.ruleNumber`, hiển thị qua `itemCodeLabel()`

**Tiêu chí nghiệm thu**:
Một tình huống kiểm thử Điều kiện / Thao tác / Kết quả mong đợi (Given / When / Then) của một màn, mã AC-n riêng từng màn,
trỏ tới các quy tắc hoặc item nó kiểm. Dành cho QA và dev/agent, không đi vào bản xuất cho khách,
chỉ viết bằng ngôn ngữ chính. Không khoá theo duyệt màn (ADR 0005). Chốt trong design
`docs/archive/superpowers/specs/2026-10-16-acceptance-criteria-design.md`.
_Avoid_: test case (khi nói về dữ liệu trong app), kịch bản
_Code_: `AcceptanceCriterion`, `AcceptanceCriterionTarget`

**Dữ liệu test dùng chung**:
Phần "Điều kiện" chung cho mọi tiêu chí nghiệm thu của một màn: vai người dùng, "hôm nay" cố định, dữ
liệu mẫu có tên. Mỗi AC chỉ viết phần riêng của nó.
_Avoid_: fixture (trên giao diện), seed
_Code_: `ScreenFixture`

**Gắn neo**:
Việc buộc một mục spec vào một vùng hình chữ nhật trên một thiết kế. Đây là cửa xuất bản của
mục spec gắn vào thiết kế: chưa neo xong thì không đi vào bản xuất. Mục spec thuộc cả màn
không bao giờ gắn neo — cửa xuất bản của nó là trạng thái rời khỏi nháp.
_Avoid_: gán vùng, chấm neo
_Code_: `Node.bbox` + `Node.anchorStatus`

### Tổng quan và luồng

Chốt trong design `docs/archive/superpowers/specs/2026-10-07-project-flows-overview-design.md`; code chưa
có. `_Code_` dưới đây là tên **dự kiến**, chưa tồn tại.

**Tổng quan project**:
Văn bản cấp project trả lời "dự án để làm gì, ai dùng", kèm danh sách actor. Một đơn vị duyệt;
đi vào bản xuất cho khách.
_Avoid_: README, giới thiệu
_Code_: `ProjectOverview`

**Actor**:
Một vai trò người dùng (hoặc "Hệ thống") của sản phẩm, khai báo trong tổng quan project. Khoá cùng
tổng quan. Actor của một luồng suy ra từ các bước, không khai báo riêng.
Trên giao diện gọi là **Người dùng** (en "User", ja "利用者"), luôn kèm chú thích: "Ai sử dụng sản
phẩm — vd: Ứng viên, HR, Admin, Hệ thống. Không phải thành viên của dự án này." -- để không lẫn với
tài khoản Canonspec hay thành viên project.
_Avoid_: Actor (trên giao diện), role (đã dùng cho quyền theo project)
_Code_: `Actor`

**Luồng**:
Chuỗi bước tuyến tính kể một hành trình nghiệp vụ ("Khách đặt hàng"), kèm mục đích. Một đơn vị
duyệt riêng; trạng thái độc lập với các màn bên trong. Mã người-đọc-được FL-xx, cấp như CS-xx.
_Avoid_: flow chart, sơ đồ, feature
_Code_: `Flow`

**Bước**:
Một mục trong luồng: hoặc trỏ tới một màn (tuỳ chọn tới một thiết kế của màn), hoặc là **bước
ngoài màn** chỉ có tiêu đề (email, cổng thanh toán, batch). Luôn có ghi chú. Trên giao diện, bước
ngoài màn hiện là "Bước không có màn hình" (nhãn "Không có màn hình").
_Code_: `FlowStep`

**Bước gãy**:
Bước từng trỏ tới một màn nay đã bị xoá. Hiển thị bằng nhãn cuối cùng đã biết. Khác bước ngoài màn.
_Code_: `FlowStep.screenId == null && title == null`

### Tham chiếu giữa các spec

**Tham chiếu spec**:
Một mention `@` viết ngay trong nội dung spec, trỏ tới một mục spec, màn, section, thiết kế hoặc spec
dùng chung **cùng project**. Nghĩa của quan hệ nằm ở câu chứa nó -- cạnh không có loại. Lưu theo id, nên
đổi mã màn hay đánh lại badge không làm nó trỏ sai.
_Avoid_: link (đó là URL ra ngoài), liên kết (đã dùng cho quan hệ mục tiêu thụ ↔ spec dùng chung)
_Code_: token `[@nhãn](spec:<kind>/<id>)`; `SpecRefKind`, `RefKey`, `{ t: 'ref' }` (packages/shared/spec-ref.ts)

**Tham chiếu gãy**:
Tham chiếu spec mà đích không còn trong project. Hiển thị bằng nhãn cuối cùng đã biết (phần chữ trong
`[...]`), không tự bị gỡ khỏi nội dung.
_Code_: `SpecEdge.broken`

**Được nhắc tới bởi**:
Các tham chiếu spec trỏ vào một đích. Đồ thị được dựng lại từ nội dung mỗi lần đọc, không có bảng cạnh.
_Code_: `SpecGraph.incoming`, `referencedBy`

### Ngôn ngữ

Bộ thuật ngữ này được chốt trọn vẹn trong một phiên thiết kế, nhưng code mới đi được chặng đầu.
Mỗi mục dưới đây ghi `_Code_` là **định danh có thật hôm nay**; chỗ nào khái niệm chưa có mã
tương ứng thì nói thẳng, thay vì trỏ vào một cái tên chưa tồn tại.

**Ngôn ngữ spec**:
Một ngôn ngữ mà nội dung spec được viết ra. Cấu hình theo từng project, chọn từ danh sách
đóng có sẵn. Khác hẳn ngôn ngữ giao diện: một project có thể viết spec tiếng Hàn trong khi
app không có giao diện tiếng Hàn.
_Avoid_: locale, ngôn ngữ (nói trống)
_Code_: `SpecLanguageCode` + `SPEC_LANGUAGES` (packages/shared); danh sách của một project là
`Project.languages`

**Ngôn ngữ chính**:
Ngôn ngữ spec quyết định một mục spec đã viết xong hay chưa. Mỗi project có đúng một, đổi
được nhưng đổi thì mọi con số hoàn thành của project tính lại. Các ngôn ngữ spec còn lại
không bao giờ chặn việc gì.
_Avoid_: ngôn ngữ mặc định
_Code_: `Project.primaryLanguage`

**Ngôn ngữ giao diện**:
Ngôn ngữ của chính app (`vi`/`en`/`ja`), do next-intl và segment `[locale]` quyết định.
Không liên quan tới nội dung spec — trùng giá trị với ngôn ngữ spec chỉ là trùng hợp.
_Avoid_: locale
_Code_: chưa có tên riêng — hiện vẫn dùng chung kiểu `Locale` với ngôn ngữ spec, và đó chính là
sự nhập nhằng cần gỡ; tập giá trị ở `i18n/routing.ts`

**Hoàn thành biên soạn**:
Một mục spec đã có nội dung ở ngôn ngữ chính, cộng thêm section và neo đã xác nhận nếu là
mục gắn vào thiết kế. Đây là thứ cổng duyệt màn đọc. Bản dịch không tham gia.
_Avoid_: hoàn thành, done, % hoàn thành
_Code_: `itemCompleteness(node, spec, primaryLanguage)`

**Độ phủ dịch**:
Tỉ lệ mục spec đã có nội dung ở một ngôn ngữ phụ, tính trên **các mục đã viết xong ngôn ngữ
chính** — mục chưa viết thì chưa dịch được nên không nằm ở mẫu số. Chỉ để nhìn và sắp xếp,
không chặn gì.
_Avoid_: % dịch, tiến độ dịch
_Code_: `translationCoverage`; cho một mục là `untranslatedLanguages`

**Bản sao spec trong repo**:
Bộ file Markdown chỉ-đọc mà `canonspec sync` ghi vào `.canonspec/spec/` của repo (mục lục, spec dùng chung, mỗi màn một file; chỉ ngôn ngữ chính), để agent đọc được khi không tới được server và để thấy spec đổi trong diff. Mỗi file mở đầu bằng dòng "Generated by canonspec sync"; sync chỉ xoá file mang dòng đó. Repo bật hay không qua `"sync"` trong `.canonspec.json`.
_Avoid_: xuất spec (đó là bản xuất cho khách hàng), export spec
_Code_: `canonspec sync`, `.canonspec/spec/`

### Cộng tác thời gian thực

Chốt trong design `docs/archive/superpowers/specs/2026-10-22-realtime-presence-design.md` (ADR 0006).

**Hiện diện**:
Ai đang mở một màn (hoặc project), đang ở tab nào, đang chọn và đang sửa mục spec nào. Chỉ nằm
trong bộ nhớ của tiến trình realtime, mất khi tiến trình khởi động lại.
_Avoid_: online status, trạng thái trực tuyến (khi nói về việc đang xem gì)
_Code_: `PresenceMember`

**Sự kiện thay đổi**:
Thông báo "màn này vừa đổi" phát sau khi một lần ghi commit: loại thay đổi, mục liên quan, ai sửa
(người hay agent). Không chứa nội dung spec.
_Avoid_: thông báo (notification) — từ này dành cho thông báo gửi tới người dùng
_Code_: `ScreenEvent`, `publishScreenEvent`

**Phiên bản nội dung**:
Bộ đếm tăng mỗi lần nội dung một mục spec được ghi; form lưu kèm phiên bản lúc mở để không ghi
đè thay đổi của người khác.
_Code_: `Node.contentVersion`

### Quyền truy cập

**Grant**:
Quyền của một người trên một project: một dòng gồm project, người, và các role được tick. Có
grant là xem và bình luận được; không có grant thì project đó như không tồn tại với họ.
_Avoid_: membership, thành viên project
_Code_: `ProjectMemberGrant`

**Role theo project**:
`viewer` (ngầm có khi có grant), `editor`, `reviewer`, `maintainer`. Cộng dồn, không xếp bậc:
maintainer không tự có quyền sửa spec hay duyệt.
_Avoid_: cấp quyền, level
_Code_: `ProjectRole`, `PROJECT_ROLES`

**Team**:
Nhóm người được cấp quyền vào project như một khối. Vào team là có ngay quyền của team trên
mọi project team đó được gán; rời team là mất. Grant của team chỉ có editor/reviewer (rỗng =
viewer), không bao giờ có maintainer.
_Avoid_: nhóm, group
_Code_: `Team`, `TeamMember`, `ProjectTeamGrant`

**Team lead**:
Thành viên team có quyền thêm/bớt thành viên thường của team mình và tạo project cho team.
Chỉ admin chỉ định hoặc gỡ lead.
_Avoid_: trưởng nhóm, owner
_Code_: `TeamMember.isLead`
