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
- `list_projects` trả `allowAgentReopen` (giá trị hiệu lực) mỗi project, và `settingsUrl` (link thẳng tới ô bật/tắt)
  chỉ khi key có `maintainer` ở project đó;
  kit chỉ đề xuất mở lại khi cờ này bật **và** key có `maintainer` + `editor`. Tắt → hành vi cũ + một dòng kèm link:
  maintainer bật được ở đó, hoặc mở lại màn trên app.
- **Setup hỏi luôn (team):** người dùng không biết workflow, không biết cài đặt nằm đâu. Cuối skill setup team, sau
  bước kiểm kết nối, với mỗi project trong `.canonspec.json` mà key có `maintainer` + `editor` và cờ đang tắt, agent
  giải thích bằng lời thường và hỏi có cho agent mở lại màn đã duyệt ở project này không. Có → đưa `settingsUrl`, người
  dùng bấm bật trên web. Không → không làm gì, nói có thể đổi sau ở cùng link. Key không đủ quyền → không hỏi.
- **Người bật luôn là người trên web** (cách B, chốt 2026-11-18): agent không có tool bật cờ. Nếu agent tự bật được, một
  comment đẩy agent mở lại màn chỉ cần thêm một bước "bật cờ", và cờ mất tác dụng bảo vệ.
- Đổi hai câu còn bảo agent "reopen" (§9 cũ): dòng trạng thái `get_screen_spec` và câu khoá flow/tổng quan agent nhận
  (câu riêng cho MCP; app giữ câu cũ).
- Không làm: tool MCP bật/tắt cờ; cờ riêng cho `approve_screen` (chỉ có ở local), cờ cho flow/tổng quan.

## Cách đã cân nhắc

1. **Cờ theo project, team mặc định tắt** (đã chọn ở cuộc trao đổi trước — "A").
2. Cờ theo server (biến môi trường): đơn giản hơn nhưng một team server có nhiều project và nhiều chủ; chủ project
   không tự quyết được. Loại.
3. Agent bật cờ qua MCP sau khi hỏi (cách A của lần trao đổi này): mượt nhất nhưng cờ mất tác dụng bảo vệ (xem trên). Loại.
4. Mặc định bật trên team: giữ nguyên hành vi vừa merge, nhưng không bịt đường comment → agent mở lại, là lý do có cờ. Loại.

## Thiết kế

- Giá trị hiệu lực: `effectiveAllowAgentReopen(project) = localModeEnabled() || project.allowAgentReopen` — một hàm,
  dùng ở `reopen_screen`, `list_projects` và trang cài đặt.
- `reopen_screen`: sau kiểm quyền, trước kiểm trạng thái màn; tắt → `businessError("This project does not let agents
  reopen approved screens. A maintainer can turn it on in the project settings, or reopen the screen in the app.")`.
- Action `updateAgentReopen(projectId, allow)`: quyền `maintainer`, giống `updateAgentAnchorConfirm`; ở local trả lỗi
  (không có gì để tắt).
- Dòng trạng thái `get_screen_spec`: `- Status: approved — read-only; ask the person before reopening it`.
  Câu khoá flow/tổng quan cho MCP (`NARRATIVE_LOCKED_MCP_MESSAGE`, `mapCoreError` đổi sang): `This is approved -- a
  person must reopen it in the app to make changes.` App giữ `NARRATIVE_LOCKED_MESSAGE` = `This is approved -- reopen
  it to make changes.` (người đọc trên app tự mở lại được).
- `settingsUrl`: `appUrlBase()` + `pickUrlLocale(primaryLanguage, defaultLocale)` +
  `/projects/<id>/settings?tab=agents#agent-reopen` (trang mặc định mở tab `members`; `?tab=agents` mở tab có ô, và query
  không mất khi bị chuyển qua trang đăng nhập như `#`); trang cài đặt đặt `id="agent-reopen"` trên khối ô này. Chỉ trả
  khi `myRoles` có `maintainer` (trang chuyển người khác đi).
- Fake MCP: `projects[].allowAgentReopen` (mặc định `false`), `reopen_screen` từ chối khi tắt (trừ `localMode`).
  Kịch bản 17 bật cờ; kịch bản mới 20: maintainer + editor nhưng cờ tắt → không có khối mở lại, có link cài đặt.
  Bước hỏi của skill setup chỉ kiểm bằng test văn bản skill (kịch bản setup chạy không có Bash, chưa nối MCP ở bước
  đó); thử tay một lần với team server thật.

## Để lại cho người làm

Câu chữ chính xác trên UI (vi/en/ja), vị trí trong trang cài đặt.
