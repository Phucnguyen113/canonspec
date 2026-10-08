# Hoàn thành biên soạn tách khỏi độ phủ dịch

Một mục spec được coi là **hoàn thành biên soạn** khi có nội dung ở **ngôn ngữ chính** của
project — không phải khi đủ mọi ngôn ngữ. Bản dịch trở thành một chỉ số riêng, **độ phủ
dịch**, không chặn gì cả: không chặn badge của mục, không chặn % của màn, không chặn cổng
duyệt. Kèm theo đó, tập ngôn ngữ thôi là hằng số `vi/en/ja` và trở thành cấu hình cấp project.

Ghi lại vì cả hai nửa đều làm người đọc sau này ngạc nhiên: một màn có thể được **duyệt và
khoá khi chưa dịch chữ nào**, và `en` — thứ nhìn như một ngôn ngữ bình thường — hoá ra từng
gánh vai trò hoàn toàn khác.

## Vì sao cần ghi

Trước quyết định này, `itemCompleteness` trộn năm điều kiện khác loại vào một giá trị boolean
rồi gộp lên thành một phần trăm cho cả màn: có spec chưa, tên đủ 3 ngôn ngữ chưa, logic đủ 3
ngôn ngữ chưa, có section chưa, neo đã xác nhận chưa. Ba trong năm điều kiện đó là việc của
người biên soạn; hai điều kiện ngôn ngữ còn lại là việc của người dịch, thường là người khác
và ở thời điểm khác.

Hệ quả là một con số duy nhất mà **không ai có thể tự mình đưa lên 100%**. Người biên soạn viết
xong toàn bộ nội dung vẫn thấy 60% và không biết phần thiếu là của mình hay của người khác;
người dịch nhìn cùng con số đó và không tách được "chưa dịch" khỏi "chưa viết". Con số càng
chính xác về mặt số học thì càng vô dụng về mặt điều hành.

## Đánh đổi đã cân nhắc

**Cho phép đánh dấu từng ngôn ngữ là bắt buộc.** Đây là phương án hiển nhiên và đã bị loại.
Nó chỉ đổi *ngôn ngữ nào* chặn chứ không đổi *việc chặn*: một project bật `ja` bắt buộc quay
lại đúng bài toán cũ — màn 100% nội dung nhưng kẹt ở 60% vì chưa dịch, và người biên soạn lại
không biết mình còn thiếu gì. Bỏ hẳn khái niệm "ngôn ngữ phụ bắt buộc" là điều làm quyết định
này có tác dụng; giữ lại nó thì không cần quyết định này.

**Giữ tập ngôn ngữ mở, cho admin gõ mã tuỳ ý.** Loại vì mã ngôn ngữ gõ tay sinh ra `ja` cạnh
`ja-JP` cạnh `jp` trong cùng một hệ thống, và không có cách gộp lại mà không mất chữ. Danh
sách đóng đổi lấy: thêm một ngôn ngữ mới là một lần deploy, không phải thao tác của admin.

**Bỏ số tổng, chỉ còn một thanh cho mỗi ngôn ngữ.** Loại vì mất câu trả lời cho câu hỏi hay
được hỏi nhất — "màn này xong chưa".

## Hệ quả

**Cổng duyệt không còn đòi bản dịch.** Một màn có thể submit, approve và khoá lại khi mới chỉ
có ngôn ngữ chính. Đây là thay đổi hành vi cố ý, không phải lỗ hổng. Việc canh "đã dịch đủ
chưa trước khi giao khách" chuyển sang thời điểm export, nơi nó thuộc về.

**Mẫu số của độ phủ dịch là các mục đã viết xong ngôn ngữ chính**, không phải mọi mục. Mục
chưa viết không phải nợ của người dịch — không ai dịch được thứ chưa tồn tại. Số mục chưa
viết hiện riêng, dùng chung cho mọi ngôn ngữ, vì nó thuộc trục biên soạn.

**`en` từng là khoá định danh, không phải bản dịch.** Import Excel và drift-check khớp mục
bằng `itemName.en` và bỏ qua mục có tên tiếng Anh rỗng; trọng số khớp trong `match-items.ts`
mang tên ngôn ngữ (`jaTextContent` là tín hiệu chính vì text trong Figma phần lớn là tiếng
Nhật). Nếu để nguyên, một project cấu hình chỉ `vi` sẽ làm import mất khoá. Nên ngôn ngữ dùng
để khớp được khai theo **từng lần import** — nó mô tả file Excel của khách, không mô tả tham
vọng đa ngôn ngữ của project. Hai thứ này bị trộn làm một chỉ vì cùng là chuỗi `'en'`.

**Ngôn ngữ giao diện và ngôn ngữ spec tách hẳn.** Trước đây chúng dùng chung kiểu `Locale` và
trùng giá trị, nên code truyền segment `[locale]` thẳng vào chỗ đọc nội dung bằng một cú
`as Locale`. Sau khi tập ngôn ngữ spec mở ra, sự trùng hợp đó biến mất. Viewer trong bản xuất
cũng vậy: nhãn giao diện của nó chốt theo ngôn ngữ giao diện lúc export, còn thanh chuyển
ngôn ngữ liệt kê ngôn ngữ spec — và **chỉ những ngôn ngữ thật sự có nội dung trong bundle đó**,
để khách không bấm vào một tab trống.

**Fan-out của spec dùng chung vẫn ghi đè nguyên khối.** Link một mục đã dịch vào một spec dùng
chung chưa dịch sẽ **xoá bản dịch của mục đó**, và giao diện phải cảnh báo trước khi làm. Giữ
nguyên hành vi ghi đè là có chủ ý: bản dịch cũ là bản dịch của *nội dung cũ*, nên để nó sống
sót cạnh nội dung mới tạo ra một hàng mà ngôn ngữ chính nói một đằng, bản dịch nói một nẻo —
sai lặng lẽ, tệ hơn thiếu lặng lẽ. Bất biến của ADR 0001 nhờ vậy giữ nguyên nghĩa đen.

**Xoá một ngôn ngữ khỏi project không xoá chữ.** Mã ngôn ngữ rời khỏi danh sách cấu hình, các
key tương ứng vẫn nằm trong JSON và bị bỏ qua; bật lại thì nội dung quay về. Điều này dựa vào
việc `Loc` **sẽ** chấp nhận key thừa — hôm nay nó vẫn là `Record<'vi'|'en'|'ja', string>`, nên
tính chất trên mới chỉ đúng hiển nhiên (chưa gì ghi `Loc` theo danh sách ngôn ngữ của project).
Điều làm nó thành thiết kế chứ không phải may mắn: "ngôn ngữ nào đáng hỏi" là sự thật cấp
project, không phải thuộc tính của từng ô nội dung, nên không có chỗ nào cần dọn dẹp khi danh
sách đổi. Lịch sử revision cũng diff trên hợp các key có mặt, không theo cấu hình hiện tại, để
xoá một ngôn ngữ không viết lại quá khứ.

**Việc này ra theo nhiều đợt.** Quyết định đã chốt trọn vẹn, code thì không: đợt đầu chỉ dựng
cấu hình cấp project và màn settings, `completeness.ts` vẫn đòi đủ ba ngôn ngữ cho tới đợt tách
trục. `CONTEXT.md` ghi thuật ngữ đầy đủ và nói rõ mục nào chưa có mã tương ứng.
