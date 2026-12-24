# The person's rules for the reading text

Rules 2–6 as the person gave them (2026-12-22), in plain English. Rule 1 (every element comes from the source, and stays in step with it) is the procedures of `SKILL.md`. The examples are invented, in the library domain of the test fixture (蔵書検索 Tìm sách, 貸出登録 Đăng ký cho mượn); write from the real source, never from these.

## 2. Language

- The reading text is Vietnamese.
- Developer words stay English, as the team says them: Given/When/Then, placeholder, default, disabled, checkbox, dropdown, toast, popup, tab, validate.
- Every Japanese word carries its Vietnamese meaning in the same sentence, in parentheses: `貸出 (kashidashi – cho mượn)`, or the word in backticks followed by its meaning: `` `貸出` (cho mượn) ``. A message quoted verbatim the same way: `` `該当する蔵書がありません。` (không có sách nào khớp) ``. The `japanese-meaning` check warns on a Japanese run with no `( … )` holding Latin letters after it in its sentence; the item's Japanese label (`name.ja`) is exempt.
- An item's main name is Vietnamese; the code goes only in parentheses: "Từ khoá (B1)", never "B1" alone or "キーワード" as the name. The card's `name.vi` is "Từ khoá"; `name.ja` keeps the label on the design.

## 3. Sentences

- No abbreviation the reader must decode ("BR", "đk", "sl", "NV"), no sentence with its subject missing.
- Each sentence says who acts, on which button, and which screen opens: "Thủ thư bấm nút 貸出 (B4, nút cho mượn) ở sc0101 Tìm sách trong thư viện thì sc0102 Đăng ký cho mượn sách mở ra." Not "Bấm → mở chi tiết."
- A screen is named by its id and its name, as `list_screens` gives the name: the whole name, or one part of it of at least 3 characters, the name being cut at " — ", " – " or " - " and each piece at its parentheses (for "Loan Registration (貸出登録) — Đăng ký cho mượn sách": "Loan Registration", "貸出登録", "Đăng ký cho mượn sách"…). Prefer the Vietnamese part; a part of a part ("Đăng ký") is not enough. Never "màn này", "màn chi tiết", "màn trước": the `bare-screen-ref` check warns on them and on an id without its name.
- One content in one place only: a rule is written once, on the card or part it belongs to, and others point to it ("xem Từ khoá (B1)"). The `duplicate-text` check warns on the same sentence in two elements (two ACs aside: each AC states its own Given, When and Then). A shared rule is cited by what it means here, not copied in full.

## 4. Layout

One card per item of the screen, in this order (the fields of `write-input.md` in brackets):

1. Code and Vietnamese name: "Từ khoá (B1)" [`key`, `name.vi`].
2. Type: Textbox, Button, Dropdown… [`type`].
3. Description, 1–2 sentences: what the item is for and what the user does with it [`logic`].
4. Open question: a question of the spec file about this item [`questions`, `item`].
5. Facts, a Markdown list: Default, Max length, format, the values allowed [`facts`; `required`, `min`, `max`, `default`, `formatPlaceholder` when the source gives them].
6. Spec gap, a Markdown list: what a developer or tester needs and the source does not say ("Nguồn không ghi message khi để trống.") [`gaps`]. Every card has an AC or a gap.
7. ACs: those whose `target` is the item.
8. Source: the element's links [`sources`], shown by Canonspec.

Then the screen parts, each a `parts` entry with these keys, in this order, only those the source has content for:

| Key | Name | What goes in it |
|---|---|---|
| `ROLES` | Role & quyền | who may do what, from the roles table |
| `DEFAULTS` | Default khi mở màn | the state when the screen opens |
| `COMMON` | Rule chung | rules for the whole screen (a `BR-n` that belongs to no single item keeps its own key) |
| `ERRORS` | Lỗi | the messages, each verbatim with its meaning, and when it shows |
| `RELATED` | Màn liên quan | the screens it opens or comes from, by id and name |
| `GLOSSARY` | Glossary | the Japanese terms of the screen with their meaning |
| `HISTORY` | Lịch sử thay đổi | the change history, newest first |
| `AC_CONTEXT` | Bối cảnh AC | the personas of the ACs and today's date, written once |

A rule or behaviour the source keys `BR-n` / `UI-n` keeps that key when it stays a part of its own; when it describes one item only, its text goes on that card (its piece in the card's `sources`) and it is no part.

## 5. Acceptance criteria

- One AC checks one behaviour of one item (or part): exactly one `target`. A `title` of one line says the behaviour: "Bấm tìm ở trang 3 → về trang 1".
- A source AC with several checks is split, keeping its number: source `AC-6` (Given 45 sách thoả điều kiện; Then hiện `全45件` (tổng 45 cuốn) và bảng có 3 trang) becomes `AC-6.1` (the count, target C1) and `AC-6.2` (the pages, target C2), each with `AC-6` in its `sources`. An AC that stays whole keeps `AC-6`. Never renumber.
- Given with several data is a Markdown table:

  | Sách | Thể loại | Trạng thái |
  |---|---|---|
  | 吾輩は猫である (Tôi là con mèo) | `文学` (văn học) | Trên kệ |

- Then is a list, one check per line ("- Bảng chỉ còn 1 dòng." / "- Số kết quả (C1) hiện `全1件` (tổng 1 cuốn)."). When may be empty for an AC that only checks what is shown.
- The personas come from `AC_CONTEXT`: write "Thủ thư", "Nhân viên quầy", never `Lib`.
- An AC blocked by an open question gets `waitQuestion` ("Q3" for a question of the spec file, "I-1" for a spec issue you raised): it cannot be tested until the question is answered. Report how many ACs are testable now (`acsTestableNow` in the check counts).

## 6. Spec issues

A problem in the source (two pieces that disagree, a rule a tester cannot check) is a question `I-n` with an `issue`, in five parts:

1. **Title** = a user action and what is unclear: "Nhân viên quầy mở sc0102 Đăng ký cho mượn sách: Hạn trả (B3) hiện thứ trong tuần hay không?" [`issue.title`].
2. **The crop**: the item's box on the design, through the question's `item`; with no item, `issue.box` on a design of the screen.
3. **Context**, 1–2 sentences: where the two statements are and why they matter [`issue.context`].
4. **Sides**, two or more, each with a short label and a verbatim quote from the piece's current `text` in `get_source` [`issue.sides`]. The server checks each quote is in its piece and pins the commit; name each quoted piece in the question's `sources`. A side outside the source (a ticket, a mail) gives its `url` instead.
5. **Impact** with sample data: what a developer or tester does wrong if nobody decides ("Hôm nay 2026/12/01: dev hiện `2026/12/15`, QA chờ `2026/12/15|火` (thứ Ba) → AC-2 fail.") [`issue.impact`]; then the question to the BrSE with its options, in `body` ("Hạn trả hiện định dạng nào? a) `YYYY/MM/DD` · b) `YYYY/MM/DD|aaa` (kèm thứ)"). `body` is what the Q&A sheet shows.

An issue never decides: the card keeps both readings as a gap until the BrSE answers, and the ACs it blocks wait on it.
