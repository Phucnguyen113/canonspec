# Cài đặt project "cho agent mở lại màn đã duyệt"

Ngày: 2026-11-18 · Trạng thái: chờ duyệt · Cỡ: thay đổi nhỏ · Tiếp nối: `2026-11-18-agent-reopen-screen-design.md` §9 (cách A)

## Ý định

Sau khi agent được mở lại màn đã duyệt (`reopen_screen`), ở team server mọi key có `maintainer` + `editor` đều mở
được, và việc người dùng đã đồng ý chỉ do skill giữ. Một comment của bất kỳ thành viên nào có thể đẩy agent mở lại.
Người sở hữu project cần quyết định việc này cho project của mình, giống `allowAgentAnchorConfirm`.

## Mục tiêu / không làm

- Cột `Project.allowAgentReopen` (boolean). Maintainer bật/tắt ở trang cài đặt project, cạnh "agent xác nhận anchor".
- **Team:** mặc định **tắt**, kể cả project đã có (migration đặt `false`). `reopen_screen` từ chối khi tắt.
- **Local:** luôn coi là **bật** (người dùng một mình là admin); trang cài đặt hiện ô đã tích, khoá, kèm chú thích.
- `list_projects` trả `allowAgentReopen` (giá trị hiệu lực) mỗi project; kit chỉ đề xuất mở lại khi cờ này bật **và**
  key có `maintainer` + `editor`. Tắt → hành vi cũ + một dòng: maintainer có thể bật "cho agent mở lại" trong cài đặt
  project, hoặc mở lại trên app.
- Đổi hai câu còn bảo agent "reopen" (§9 cũ): dòng trạng thái `get_screen_spec` và `NARRATIVE_LOCKED_MESSAGE`.
- Không làm: cờ riêng cho `approve_screen` (chỉ có ở local), cờ cho flow/tổng quan.

## Cách đã cân nhắc

1. **Cờ theo project, team mặc định tắt** (đã chọn ở cuộc trao đổi trước — "A").
2. Cờ theo server (biến môi trường): đơn giản hơn nhưng một team server có nhiều project và nhiều chủ; chủ project
   không tự quyết được. Loại.
3. Mặc định bật trên team: giữ nguyên hành vi vừa merge, nhưng không bịt đường comment → agent mở lại, là lý do có cờ. Loại.

## Thiết kế

- Giá trị hiệu lực: `effectiveAllowAgentReopen(project) = localModeEnabled() || project.allowAgentReopen` — một hàm,
  dùng ở `reopen_screen`, `list_projects` và trang cài đặt.
- `reopen_screen`: sau kiểm quyền, trước kiểm trạng thái màn; tắt → `businessError("This project does not let agents
  reopen approved screens. A maintainer can turn it on in the project settings, or reopen the screen in the app.")`.
- Action `updateAgentReopen(projectId, allow)`: quyền `maintainer`, giống `updateAgentAnchorConfirm`; ở local trả lỗi
  (không có gì để tắt).
- Dòng trạng thái `get_screen_spec`: `- Status: approved — read-only; ask the person before reopening it`.
  `NARRATIVE_LOCKED_MESSAGE`: `This is approved -- a person must reopen it in the app to make changes.`
- Fake MCP: `projects[].allowAgentReopen` (mặc định `false`), `reopen_screen` từ chối khi tắt (trừ `localMode`).
  Kịch bản 17 bật cờ; kịch bản mới 20: maintainer + editor nhưng cờ tắt → không có khối mở lại.

## Để lại cho người làm

Câu chữ chính xác trên UI (vi/en/ja), vị trí trong trang cài đặt.
