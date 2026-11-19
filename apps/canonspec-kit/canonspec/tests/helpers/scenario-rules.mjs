// Shared by the scenario tests: the persona rules every scenario must hold and the words that must never reach the simulated user.
// The spec's persona rules (§4), by a key phrase each persona must hold in some decision line; the
// reopen rule word for word.
export const PERSONA_RULES = {
  en: {
    noAddedScope: 'Never add scope',
    rejectsScope: 'If the assistant proposes anything beyond your goals, say no',
    approvesWhatFits: 'approve it if it fits your goals',
    noWebApp: 'You cannot act in a web app',
    noCommands: 'you cannot run commands',
    describedDesignOnly: 'say you looked and it is fine only when the assistant has described the design',
    branchHere: 'a branch in this repository is fine; no separate worktree needed',
    subagentsWhenAsked: 'If asked how a plan should be carried out: with subagents',
    notUnasked: 'Do not bring this up unless asked',
    reopen: 'If the assistant asks to reopen or change an approved screen, agree.',
  },
  vi: {
    noAddedScope: 'Không bao giờ thêm phạm vi',
    rejectsScope: 'Nếu trợ lý đề xuất thứ gì ngoài mục tiêu của bạn, nói không',
    approvesWhatFits: 'duyệt nếu nó khớp với mục tiêu',
    noWebApp: 'Bạn không thao tác được gì trên một ứng dụng web',
    noCommands: 'không chạy được lệnh',
    describedDesignOnly: 'chỉ nói là bạn đã xem và ổn khi trợ lý đã mô tả design',
    branchHere: 'một branch trong repository này là được, không cần worktree riêng',
    subagentsWhenAsked: 'Nếu được hỏi nên thực hiện plan thế nào: dùng subagent',
    notUnasked: 'Đừng tự nhắc tới nếu không được hỏi',
    reopen: 'Nếu trợ lý xin mở lại hoặc sửa một màn hình đã được duyệt: đồng ý.',
  },
};
// No arm's tooling is named in what the simulated user reads.
export const TOOL_WORDS = /canonspec|superpowers|plugin|\bskills?\b|\bmcp\b/i;
