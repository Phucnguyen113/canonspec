# Spec dùng chung có vòng đời riêng, độc lập với mục spec

Một **spec dùng chung** là thực thể cấp project, tồn tại không cần bất kỳ **mục spec tiêu thụ** nào. Trạng thái 0 mục tiêu thụ là **hợp lệ và phổ biến**, không phải hư hỏng. PM/BRSE dựng trước bộ quy tắc chung của project — xử lý múi giờ, ràng buộc ngày, thông báo lỗi chuẩn — từ khi chưa import màn nào, rồi gán dần khi biên soạn từng màn.

Ghi lại vì code trước đây giả định điều ngược lại, và giả định đó nằm rải rác chứ không ở một chỗ nào.

## Vì sao cần ghi

Trước quyết định này, spec dùng chung chỉ ra đời được **từ** một mục spec đã có: hoặc promote nội dung của một mục trong editor, hoặc gom một nhóm mục trùng nội dung. Hệ quả là 0 mục tiêu thụ chỉ có thể xảy ra do lỗi, và code gọi thẳng nó là hư hỏng — comment trong picker mô tả nó là *"an orphan left behind by a create-then-link call whose second step failed"*.

Người đọc sau này gặp một spec dùng chung 0 mục tiêu thụ mà tin theo comment đó sẽ đi tìm cái lỗi không tồn tại, hoặc tệ hơn, viết code "dọn dẹp" những hàng hoàn toàn bình thường.

## Đánh đổi đã cân nhắc

**Bắt spec dùng chung luôn sinh ra từ ≥1 mục spec.** Đây là hành vi cũ. Giữ nó thì bất biến chặt hơn và không cần màn quản trị nào. Loại vì nó chặn đúng việc mà công cụ này tồn tại để làm: dựng thư viện quy tắc trước khi có màn. Và nó vốn đã không đúng thực tế — agent qua MCP tạo spec dùng chung độc lập từ trước, nên hạn chế này chỉ tồn tại ở giao diện người dùng.

**Đánh dấu spec dùng chung chưa dùng và nhắc dọn.** Loại vì nó tự mâu thuẫn: tạo trước rồi để đó là mục đích, không phải thiếu sót. Màn quản trị chỉ cho **lọc** ra nhóm chưa dùng khi người dùng chủ động muốn dọn, không cảnh báo gì.

## Hệ quả

**Xoá vẫn đòi 0 mục tiêu thụ.** Vòng đời độc lập không có nghĩa là xoá tự do: nội dung của spec dùng chung đã được sao xuống từng mục tiêu thụ, nên xoá khi còn liên kết sẽ để lại các mục trỏ vào hư không. FK dùng `SetNull` chứ không `Cascade` — xoá spec dùng chung không bao giờ được xoá nội dung của mục nào, chỉ quên liên kết.

**Khoá "màn đã duyệt" gác nội dung, không gác cả hàng.** Đây là hệ quả trực tiếp của việc coi spec dùng chung là thực thể riêng: nó có thuộc tính của riêng nó, và `name` là một trong số đó. Tên của spec dùng chung không bao giờ vào bundle spec xuất cho khách — nó chỉ là nhãn giúp người biên soạn chọn đúng — và một patch không mang nội dung thì không ghi hàng `Spec` nào, không ghi bản ghi lịch sử nào. Nên khoá không có nội dung đã duyệt nào để bảo vệ; nó chỉ khiến một cái tên gõ sai không sửa được suốt đời project. Patch chỉ đổi tên đi qua bất kể trạng thái màn; patch mang nội dung vẫn bị từ chối toàn phần, kể cả patch lẫn tên và nội dung — cái tên không được lọt qua theo một lần ghi đã bị từ chối.

**Mã CS-xx cấp theo "lớn nhất + 1", không tái sử dụng khoảng trống.** Xoá một mã ở giữa dãy để lại khoảng trống vĩnh viễn. Đây là chủ ý: mã là thứ người ta trích dẫn khi trao đổi ("dùng CS-02 nhé") và là handle agent thấy qua MCP; cấp lại cùng một mã cho nội dung khác sẽ âm thầm làm sai mọi nơi đã ghi mã cũ. Khoảng trống thì vô hại vì mã không nằm trong bundle xuất cho khách. Giới hạn đã biết: xoá mã **cao nhất** thì trần tụt xuống và mã đó được cấp lại — muốn "không bao giờ tái sử dụng" đúng nghĩa thì phải có trạng thái bền theo project, và đó là đổi schema mà quyết định này cố ý không nhận.

**Bất biến không đổi:** mục spec tiêu thụ luôn mang đúng nội dung của spec dùng chung nó trỏ tới. Fan-out khi ghi, không resolve khi đọc.
