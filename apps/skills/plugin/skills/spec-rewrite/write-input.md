# The write input

What `write_reading_screen` and `write_reading_project` take, with one short invented example per entry. `canonspec tools write_reading_screen` prints the server's own description and schema: it wins over this file. Text goes in the project's primary language (Vietnamese); other languages of an existing row stay.

## Every element: `sources` or `added`

Each element gives exactly one of:

- `sources`: 1–100 piece keys (`get_source` `pieces[].key`) it was written from, its own pieces first. A key is looked up in the screen first, then in the project (`_common/loan-rules#BR-1`). A removed piece, an unknown key, `Qn#state` and `meta:version` (they always follow the file) are refused.
- `added`: 3–300 characters saying why the element is in no piece.

Own pieces (a card not written from its own piece, when that piece exists, is refused by the `own-pieces` check): item `B1` → `item:B1` (then `data:B1`, `display:B1`); `AC-6` and `AC-6.1` → `AC-6`; `Q3` → `Q3`. Other piece keys: `BR-2`, `UI-1`, `msg:E_01`, `state:1`, `area:B`, `text:<slug>`, `intro:<slug>`, `meta`, `intro:top`, `related`, `history`, `crosscheck`.

## `write_reading_screen`

```json
{
  "screen": "sc0101",
  "replace": true,
  "expectedFingerprint": "<contentFingerprint, 16 characters>",
  "reason": "rewrite for readers",
  "fields": { … }, "sections": [ … ], "items": [ … ], "parts": [ … ],
  "acs": [ … ], "questions": [ … ], "dropped": [ … ]
}
```

- `screen`: the screen id (`list_screens` screenCode). `projectId` is filled in by the CLI when the repository links one project.
- `replace`: `true` = the call is the whole reading layer of the screen. Rewritten sections, items, parts, ACs and `I-n` questions it does not name are deleted; a rewritten `Qn` it does not name follows the file again; dropped pieces it does not list are no longer dropped; no `fields` → the screen's name and description follow the file again. Omitted: only the named elements are written (upsert by key), nothing is deleted.
- `expectedFingerprint`: optional, `get_screen_spec`'s `contentFingerprint` or the last write's `newFingerprint`; refused when the screen changed since.
- `reason`: up to 500 characters, kept with the screen version (source `rewrite`).

Limits per call: 30 sections, 200 items, 50 parts, 400 ACs, 100 questions, 2000 dropped.

### `fields`

The screen's `name` and `description` (both optional), with `sources` or `added`.

```json
{ "name": "Tìm sách", "description": "Thủ thư và nhân viên quầy tìm sách theo từ khoá và thể loại, rồi xem sách còn trên kệ hay đang cho mượn.", "sources": ["meta", "intro:top"] }
```

### `sections`

By `code` (the area letter), with a `name`.

```json
{ "code": "B", "name": "Tìm kiếm (検索, kensaku – tìm kiếm)", "sources": ["area:B"] }
```

### `items`: the cards

`key` (1–3 capital letters and a number), `name` (`{ "vi": …, "ja": … }`; `ja` kept when omitted), `type` (an item type: Textbox, Button, Dropdown, Text…; `canonspec tools write_reading_screen` lists them), `logic` (1–2 sentences, Markdown). Optional: `section` (a code of this call or the screen; omitted: the row keeps its section), `required`, `min`, `max`, `default`, `formatPlaceholder` (kept when omitted), `facts` and `gaps` (Markdown lists; omitted: none), `noBox` (why the item has no box on any design).

```json
{
  "key": "B1", "name": { "vi": "Từ khoá", "ja": "キーワード" }, "type": "Textbox", "section": "B",
  "max": 100, "formatPlaceholder": "キーワード",
  "logic": "Nhân viên quầy gõ tên sách, tác giả hoặc mã ISBN vào Từ khoá (B1) để thu hẹp danh sách.",
  "facts": "- Default: trống.\n- Max length: 100 ký tự.\n- Bỏ dấu cách đầu và cuối trước khi tìm.",
  "gaps": "- Nguồn không ghi message khi gõ quá 100 ký tự.",
  "sources": ["item:B1", "data:B1", "BR-2", "_common/loan-rules#BR-1"]
}
```

### `parts`

`key` (a reserved part — `ROLES`, `DEFAULTS`, `COMMON`, `ERRORS`, `RELATED`, `GLOSSARY`, `HISTORY`, `AC_CONTEXT` —, `BR-n`, `UI-n`, or another upper-case word; never an item-shaped key such as `B12`), `name`, `logic` (Markdown), optional `section`.

```json
{ "key": "ROLES", "name": "Role & quyền", "logic": "| Chức năng | Thủ thư | Nhân viên quầy |\n|---|---|---|\n| Tìm sách | Có | Có |\n| Thêm sách (A2) | Có | Không |", "sources": ["intro:role-quyền"] }
```

### `acs`

`key` (`AC-n`, or `AC-n.m` for a split), `title` (one line, up to 200), `given`, `when` (may be empty), `then` (Markdown, up to 4000 each), `target` (the one item or part key of this screen or call it tests; the AC goes in its section). Optional: `waitQuestion` (`Q3` / `I-1` of this screen, a full key `sc0102/Q1`, or `Q-<number>`), `verify` (`auto` or `manual`).

```json
{
  "key": "AC-6.1", "title": "45 sách thoả điều kiện → hiện tổng 45", "target": "C1",
  "given": "Có 45 sách thoả điều kiện tìm.", "when": "Nhân viên quầy mở sc0101 Tìm sách trong thư viện.",
  "then": "- Số kết quả (C1) hiện `全45件` (tổng 45 cuốn).",
  "sources": ["AC-6", "BR-3"]
}
```

```json
{ "key": "AC-7", "title": "Bấm một dòng → mở chi tiết sách", "target": "C2", "waitQuestion": "Q3", "given": "…", "when": "…", "then": "…", "sources": ["AC-7"] }
```

### `questions`

- `Qn`: a question of the spec file. You rewrite its `body` (and `item`); its status, answer and priority follow the file: no `priority` on a `Qn` (refused). An unknown `Qn` is refused: a question you raise is an `I-n`.
- `I-n`: a spec issue you found, created open. Optional `priority` (`high`, `normal`, `low`).

Fields: `key`, `body` (the question to the BrSE with its options, up to 8000), optional `item` (an item or part key; omitted: the screen), optional `issue`.

```json
{ "key": "Q3", "item": "C2", "body": "Bấm một dòng ở Tên sách (C2) thì chi tiết sách mở ở cùng tab hay tab mới? a) Cùng tab · b) Tab mới", "sources": ["Q3"] }
```

`issue` (`rules.md`, rule 6): `title` (up to 200), `context`, `impact` (up to 4000), `sides` (2–6, each `label`, `quote` and either `piece` or `url`), optional `box` (`designKey` and `x`, `y`, `w`, `h` as fractions 0–1 of the design image). A side's `piece` must be in the question's `sources`, and its `quote` in that piece's current text (whitespace aside), or the call is refused (`issue-quote`).

A spec issue (on sc0102: its pieces are sc0102's):

```json
{
  "key": "I-1", "item": "B3", "priority": "normal",
  "body": "Hạn trả (B3) hiện định dạng nào? a) `YYYY/MM/DD` · b) `YYYY/MM/DD|aaa` (kèm thứ)",
  "issue": {
    "title": "Nhân viên quầy mở sc0102 Đăng ký cho mượn sách: Hạn trả (B3) hiện thứ trong tuần hay không?",
    "context": "Quy tắc hạn trả và bảng dữ liệu của Hạn trả (B3) ghi hai định dạng khác nhau.",
    "sides": [
      { "label": "Quy tắc BR-2", "piece": "BR-2", "quote": "Dùng định dạng `YYYY/MM/DD|aaa`." },
      { "label": "Bảng dữ liệu B3", "piece": "data:B3", "quote": "Ngày `YYYY/MM/DD`" }
    ],
    "impact": "Hôm nay 2026/12/01: dev hiện `2026/12/15`, QA chờ `2026/12/15|火` (thứ Ba) → AC-2 fail."
  },
  "sources": ["BR-2", "data:B3"]
}
```

### `dropped`

The screen's pieces with nothing for a reader, each with a `reason` (3–300). A piece is a source or dropped, never both: a later call that names a dropped piece in `sources` ends its drop. A project piece is dropped with `write_reading_project`.

```json
{ "piece": "crosscheck", "reason": "ghi chú đối chiếu nội bộ của BrSE, không có gì cho người đọc" }
```

## `write_reading_project`: the project parts

`replace`, `reason` and `dropped` as above (project pieces). No `expectedFingerprint`. Limits: 100 shared, 50 actors, 50 flows, 60 steps per flow.

- `shared`: `key` (the shared spec's key in the folder, `_common/loan-rules`; a new key creates one), `name`, `logic`.
- `overview`: `body` (Markdown).
- `actors`: `key` (the roles-table name the actor was imported with; a new key creates one), `name`, optional `description`.
- `flows`: `key` (lower-case words joined by `-`, 2–61 characters), `name`, optional `purpose`, `steps` (1–60, each a `screen` id or an `external` step title, and a `note`, which may be empty).

```json
{
  "key": "muon-sach", "name": "Mượn sách tại quầy", "purpose": "Nhân viên quầy tìm sách rồi ghi lượt mượn.",
  "steps": [
    { "screen": "sc0101", "note": "Nhân viên quầy tìm sách và bấm dòng của sách cần mượn." },
    { "screen": "sc0102", "note": "Nhân viên quầy quét thẻ và mã sách rồi bấm Đăng ký (B4)." }
  ],
  "sources": ["docs/screen-flow#top"]
}
```

Every element of the project input also gives `sources` or `added`.
