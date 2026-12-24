# Merge Read mode into Table, collapsed details in both modes

Date: 2026-12-24. Status: approved 2026-12-24. Replaces the third mode of
`2026-12-14-reading-mode-design.md` and §5.9, P1, P7 and P9 of `2026-12-22-spec-rewrite-design.md`.

## Why

Decided by the owner on 2026-12-24:

- Table and Read have almost the same layout, so two modes make the reader choose for no reason.
- The questions, ACs and BRs of an item should be reachable from Explore and Table, **collapsed**,
  opened when needed.
- Only Read says that the source changed, and its `Nguồn` button is hard to find.

## Goals

- Two modes: **Explore** (one item at a time) and **Table** (the whole screen). `Đọc` is gone.
- In both, an item has collapsed sections with counts: `AC (3)`, `Câu hỏi (1)`,
  `BR liên quan (2)`, `Nguồn (2)`. An empty section is not shown.
- `Nguồn đã đổi`, `Nguồn đã bị xoá` and `Chưa viết lại` are always visible, in both modes.
- ACs, questions and BRs work on every screen in the app, imported or made by hand.
- Nothing Read shows today is lost.

## Non-goals

- No editing from the viewer, no database change, no change to the source page's counts.
- Explore's layout, spotlight and step buttons stay as they are.
- No dev/QA export for hand-made screens. The option stays limited to projects with a source.

## Anti-goals

- A customer export must not gain a question, an AC in the viewer, a draft or a source link.
- An item, AC or question must not disappear because it has no place on the design.

## What the reader sees

Table, one row at rest and with `AC` opened:

```
B3  Email                                [Nguồn đã đổi]  L208
    textbox · Bắt buộc · Max 255
    Kiểm tra định dạng khi rời ô…
    ▸ AC (3)   ▸ Câu hỏi (1)   ▸ BR liên quan (2)   ▸ Nguồn (2)

B3  Email                                [Nguồn đã đổi]  L208
    …
    ▾ AC (3)   ▸ Câu hỏi (1)   ▸ BR liên quan (2)   ▸ Nguồn (2)
      AC-03  Given … When … Then …        Chờ Q1
      AC-04  …                            Cũng áp dụng cho B4
```

### Both modes

- Each section opens on its own. In Explore they sit at the end of the item's card, which scrolls.
- **AC**: the ACs that target the item. Today the block puts an AC under its first target only. A
  count of 0 on the second target would be wrong, so it is shown under every target, with
  `Cũng áp dụng cho …`. The AC context is a collapsed line at the top of the section.
- **Câu hỏi**: open and answered questions; closed ones stay a count. When at least one is open,
  the label is highlighted.
- **BR liên quan**: rules the item's text mentions, and rules that mention the item, each once.
  Existing references decide this; nothing is guessed. Explore's "mentioned in" list keeps only
  what is not already listed here.
- **Nguồn**: the verbatim text, its place, the reason for added content and the acks. No second
  click on a key. The short line links in the heading stay.
- A click on the state badge opens the text before and after, as in Read.

### Table only

- **Mở hết / Thu gọn hết** opens or closes every section. The choice is remembered per viewer.
  This is how to read a screen from top to bottom.
- It takes over from Read: area tabs, focus that follows the scroll, the Japanese name switch,
  the counts header with its two filters, facts, and `Spec còn thiếu` (both visible at rest).
- With a filter on, the matching sections are open.
- Items not on the design are listed at the end of their area. A hand-made item whose position is
  only suggested says `Chưa xác nhận vị trí`, not `Không có trên thiết kế`.
- Rules come last as the group `Quy tắc màn`, so the rules panel above is shown in Explore only.
  ACs and questions that belong to no item go to the group `Màn hình`.
- A screen with no design opens in Table, without the design panel.
- Counts about the source, and the source filters, show only on a screen with a source.

## Export and old links

| Case | Result |
|---|---|
| Customer export | Same content as today: no AC, question or source sections in the viewer. It gets `BR liên quan`, built only from rules already in the file. The rules panel stays above Table |
| Dev/QA export | Opens in Table with every section available |
| Old link `?mode=read&filter=…` | Opens Table with the filter. New links use `?mode=table` |
| Files already exported | Not affected: each carries its own viewer |

## Approaches

1. **Merge Read into Table; same sections in Explore** (chosen by the owner). One place to read a
   screen. Table's code changes the most.
2. Keep three modes and add the sections to Explore and Table. Less work now, but Table and Read
   become near copies.
3. Keep Read and drop Table. Same end result, but hand-made screens and customer exports, which
   have only Table today, would have to move to another mode.

## How

- The server builds the existing reading block for every screen on the view page. Without source
  pieces it skips the source half: no states, source counts or check warnings.
- The block's optional fields grow: the AC's other targets, and whether a position is only
  suggested. An AC or item without an original ID shows its number or badge.
- Places that use "has a reading block" to mean "has a source" (the source page link on the view
  page) check the source instead.
- Table renders the block's cards when there is a block, and today's rows when there is none
  (customer export, or the block failed to build). The section component is shared with Explore.
- `read.tsx`, the `read` mode value and the `Đọc` label are removed. The source page's note that
  names `Đọc` is reworded in vi, en and ja.

## Risks to check

- The view page now builds the block for every screen: measure load time on the largest one.
- Hand-made screens will show draft rules and unplaced items to the team in Table. They are hidden
  there today.
- `Mở hết` on a dense screen (75 items) must still scroll smoothly.

## Done when

- Tests cover: an AC with two targets, BRs in both directions without duplicates, a hand-made
  screen, a screen without a design, an old `mode=read` link, and a customer export whose file
  holds no AC, question or source data from the block.
- Checked in the browser on one imported and one hand-made screen, in both modes.

## Left to the builder

Styling within the viewer's look, whether the sections wrap or stack on a narrow card, file split.

## Results (2026-12-24)

- Checked in the browser on a hand-made screen (39 cards, 59 ACs) and on the same screen with
  invented source data (some of it changed), in both modes, light and dark, at 1500 px; Table also
  at 390 px. No page overflow. An old `?mode=read&filter=stale` link opens Table with the filter.
- View page response, median: about 0.10 s with the block for a hand-made screen, 0.073 s without.
- `Mở hết` on that screen: 23–42 ms, worst frame while scrolling to the end under 30 ms. On an
  invented screen of 120 items and 363 ACs: 72 ms, worst frame 30 ms over 800 scroll steps.
- Settled while building:
  - A suggested AC says so.
  - An item with nothing written says `Chưa spec`, a rule `Chưa có nội dung`.
  - A rule that only Table holds (a draft) opens Table when followed from Explore. A filter that
    hides it is cleared, and set again by the way back.
  - `Thu gọn hết` also closes what a filter opened.
  - Choosing a design scrolls the cards to its first item.
- `BR liên quan` also finds a rule whose code an item writes out (`BR-3`, `UI-2`), as imported text
  does with no link, and a rule that writes the item's own code (`B9`). Whole codes of this screen
  only: `B9 của sc0103` is left out, and so are parts that are not rules (error list, history).
  Of a range (`B1 đến B12`) only the two ends are found. Nothing stored changes.
- Known gaps: a screen with no design no longer says it has none; a link to a rule is replaced in
  the address bar by a nearby item once the focus moves; a remembered `Mở hết` also opens the
  sections of a customer file's Table, which has no button to close them all; a rule followed in a
  customer file goes nowhere while the reader has the rules panel collapsed.
