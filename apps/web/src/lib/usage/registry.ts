// Mẫu số cho trang /admin/usage (2026-09-08-usage-analytics). GROUP BY chỉ trả về thứ đã có
// event, nên nó KHÔNG BAO GIỜ cho thấy một tool chưa ai gọi -- thứ đó chỉ đơn giản vắng mặt.
// Trang admin LEFT JOIN từ các danh sách này sang event, nên count = 0 vẫn hiện ra.
//
// Viết tay và VÌ THẾ có test chống trôi: tests/unit/usage/registry-drift.test.ts đọc source và
// assert bằng nhau theo tập hợp, hai chiều. Thêm tool/action/trang mà quên file này thì test
// đỏ ngay -- không có nó, bề mặt mới sẽ vô hình vĩnh viễn.
// Không dùng `import 'server-only'`: test drift chạy trong vitest node, và file này thuần dữ
// liệu, không chạm DB hay session.

/** Mọi giá trị hợp lệ của UsageEvent.surface -- trang chi tiết tính năng 404 với thứ khác. */
export const USAGE_SURFACES = ['mcp_tool', 'mcp_prompt', 'action', 'page', 'plugin_api'] as const;

export const MCP_TOOL_NAMES = [
  'list_projects',
  'list_screens',
  'get_screen_spec',
  'diff_screen_spec',
  'list_screen_versions',
  'get_design_image',
  'get_design_image_annotated',
  'list_node_comments',
  'list_shared_specs',
  'get_shared_spec',
  'list_design_candidates',
  'search_spec',
  'get_related_specs',
  'get_project_overview',
  'list_flows',
  'get_flow',
  'update_spec_item',
  'create_spec_item',
  'delete_spec_item',
  'create_section',
  'write_screen_spec',
  'anchor_spec_item',
  'confirm_anchors',
  'unanchor_spec_item',
  'create_project',
  'create_screen',
  'create_shared_spec',
  'link_shared_spec',
  'update_shared_spec',
  'add_node_comment',
  'resolve_node_comment',
  'submit_screen_for_review',
  'reopen_screen',
  'approve_screen',
  'list_acceptance_criteria',
  'create_acceptance_criteria',
  'update_acceptance_criterion',
  'delete_acceptance_criterion',
  'set_screen_fixture',
  'create_flow',
  'update_flow',
  'set_flow_steps',
  'update_project_overview',
  'upsert_actor',
  'submit_flow_for_review',
  'create_design_from_html',
  'get_design_html',
  'replace_design_html',
  'preview_design_html',
  'list_design_revisions',
  'diff_design_revisions',
  'export_spec_files',
  'export_excel',
  'list_questions',
  'create_questions',
  'answer_question',
  'set_question_status',
  'import_question_answers',
  'import_test_results',
  'list_change_requests',
  'get_change_request',
  'create_change_request',
  'add_change_request_members',
  'remove_change_request_member',
  'approve_change_request_scope',
  'submit_change_request',
  'cancel_change_request',
  'approve_change_request',
  'reject_change_request',
  'update_change_request',
  'confirm_acceptance_criteria',
  'checklist_inspect',
  'checklist_import',
  'checklist_export',
  'checklist_update',
  'get_project_brief',
  'set_project_languages',
] as const;

// The six MCP prompts were removed (2026-11-25-agent-first: the Canonspec skills carry the workflow).
// The surface stays so the prompt events recorded before then still show on /admin/usage.
export const MCP_PROMPT_NAMES: readonly string[] = [];

/** Route handlers under app/api/plugin (the Figma plugin's API, 2026-10-02-figma-plugin-sync).
 * Each route file passes its name to pluginRoute(); registry-drift.test.ts keeps the two equal. */
export const PLUGIN_API_NAMES = [
  'plugin_me',
  'plugin_projects',
  'plugin_screens',
  'plugin_file_designs',
  'plugin_preview',
  'plugin_create_design',
  'plugin_sync_design',
] as const;
export type PluginApiName = (typeof PLUGIN_API_NAMES)[number];

/** Web upload route handlers under app/api/screens/[screenId]/designs (HTML and image designs).
 * They record through withUsage, so they land on the 'action' surface; they are not Server
 * Actions, so they live apart from ACTION_NAMES (which the drift test matches to lib/actions).
 * The admin page counts both lists as 'action'; registry-drift.test.ts keeps this one equal to
 * the designUploadRoute() calls (and the JSON restore route, which calls withUsage itself). */
export const WEB_UPLOAD_NAMES = ['analyzeHtmlDesign', 'createHtmlDesigns', 'replaceHtmlDesigns', 'restoreDesignRevision', 'createImageDesign'] as const;

export const ACTION_NAMES = [
  'updateUserRole',
  'addOrgUser',
  'deactivateUser',
  'reactivateUser',
  'createTeam',
  'renameTeam',
  'deleteTeam',
  'setTeamLead',
  'addTeamMember',
  'removeTeamMember',
  'listApiKeys',
  'createApiKey',
  'revokeApiKey',
  'createComment',
  'resolveComment',
  'createQuestion',
  'answerQuestion',
  'setQuestionStatus',
  'importQuestionAnswers',
  'importTestResults',
  'checkDesignDrift',
  'resyncDesign',
  'deleteDesign',
  'updateDesignLabel',
  'moveDesign',
  'importExcelMatrix',
  'importFigmaFrame',
  'saveFigmaToken',
  'updateProjectLanguages',
  'updateAgentAnchorConfirm',
  'updateAgentReopen',
  'previewPrimaryLanguageChange',
  'createProject',
  'transitionScreenStatus',
  'createScreen',
  'updateScreen',
  'createSection',
  'createSharedSpec',
  'updateSharedSpec',
  'linkSpecToShared',
  'unlinkSpec',
  'deleteSharedSpec',
  'listSharedSpecs',
  'getSharedSpecConsumers',
  'unlinkAllConsumers',
  'findSharedSpecDuplicates',
  'createSharedSpecFromGroup',
  'linkManyToShared',
  'saveSpecDetail',
  'linkPlainRuleCodes',
  'listAcceptanceCriteria',
  'createAcceptanceCriterion',
  'updateAcceptanceCriterion',
  'confirmAcceptanceCriteria',
  'deleteAcceptanceCriterion',
  'moveAcceptanceCriterion',
  'saveScreenFixture',
  'createSpecItem',
  'deleteSpecItem',
  'confirmAnchor',
  'bulkConfirmAnchors',
  'acknowledgeAgentAnchors',
  'bulkSetSpecItemStatus',
  'reAnchorSpecItem',
  'unanchorSpecItem',
  'setSpecScope',
  'listSpecRevisions',
  'restoreSpecRevision',
  'searchRefTargets',
  'getRefBacklinks',
  'getIncomingRefs',
  'setProjectMemberRoles',
  'removeProjectMember',
  'setProjectTeamRoles',
  'removeProjectTeam',
  'createFlow',
  'updateFlow',
  'deleteFlow',
  'moveFlow',
  'addFlowStep',
  'updateFlowStep',
  'moveFlowStep',
  'deleteFlowStep',
  'transitionFlowStatus',
  'listFlowStepTargets',
  'ensureOverview',
  'updateOverview',
  'createActor',
  'updateActor',
  'moveActor',
  'deleteActor',
  'transitionOverviewStatus',
] as const;

/** key: path của page.tsx tương đối `apps/web/src/app`. value: tên logic ghi vào UsageEvent. */
export const PAGE_ROUTES = {
  '[locale]/page.tsx': 'home',
  '[locale]/signin/page.tsx': 'signin',
  '[locale]/settings/api-keys/page.tsx': 'settings-api-keys',
  '[locale]/settings/figma-token/page.tsx': 'settings-figma-token',
  '[locale]/admin/users/page.tsx': 'admin-users',
  '[locale]/teams/page.tsx': 'teams',
  '[locale]/teams/[teamId]/page.tsx': 'team-detail',
  '[locale]/projects/[projectId]/page.tsx': 'project-detail',
  '[locale]/projects/[projectId]/settings/page.tsx': 'project-settings',
  '[locale]/projects/[projectId]/flows/page.tsx': 'project-flows',
  '[locale]/projects/[projectId]/flows/[flowId]/edit/page.tsx': 'flow-edit',
  '[locale]/projects/[projectId]/flows/[flowId]/page.tsx': 'flow-view',
  '[locale]/projects/[projectId]/guide/page.tsx': 'project-guide',
  '[locale]/projects/[projectId]/shared-specs/page.tsx': 'project-shared-specs',
  '[locale]/projects/[projectId]/change-requests/page.tsx': 'project-change-requests',
  '[locale]/projects/[projectId]/questions/page.tsx': 'project-questions',
  '[locale]/projects/[projectId]/change-requests/[number]/page.tsx': 'project-change-request',
  '[locale]/projects/[projectId]/export/page.tsx': 'project-export',
  '[locale]/projects/[projectId]/screens/new/page.tsx': 'screen-new',
  '[locale]/projects/[projectId]/screens/[screenId]/edit/page.tsx': 'screen-edit',
  '[locale]/projects/[projectId]/screens/[screenId]/curate/page.tsx': 'screen-curate',
  '[locale]/projects/[projectId]/screens/[screenId]/view/page.tsx': 'screen-view',
  '[locale]/projects/[projectId]/screens/[screenId]/import/page.tsx': 'screen-import-figma',
  '[locale]/projects/[projectId]/screens/[screenId]/import-excel/page.tsx': 'screen-import-excel',
  '[locale]/projects/[projectId]/screens/[screenId]/export/page.tsx': 'screen-export',
  '[locale]/projects/[projectId]/screens/[screenId]/designs/[designId]/compare/page.tsx': 'screen-design-compare',
} as const satisfies Record<string, string>;

export const PAGE_NAMES = Object.values(PAGE_ROUTES);

/**
 * Trang cố tình KHÔNG tự đo. Danh sách tường minh chứ không phải chỗ ai đó quên: người xem
 * analytics làm nhiễu chính dữ liệu họ đang xem là nhiễu vô ích -- áp cho trang tổng /admin/usage
 * và cả hai trang chi tiết (theo người, theo tính năng) của nó. Route catch-all chỉ gọi notFound()
 * cho URL không khớp route nào: không phải tính năng, không có gì để đo. Trang link-preview chỉ
 * phục vụ bot unfurl (Slack, Facebook...) không có session: không có người dùng nào để ghi nhận.
 */
export const EXEMPT_PAGE_PATHS = [
  '[locale]/admin/usage/page.tsx',
  '[locale]/admin/usage/users/[userId]/page.tsx',
  '[locale]/admin/usage/features/[surface]/[name]/page.tsx',
  '[locale]/[...rest]/page.tsx',
  '[locale]/link-preview/[projectId]/[screenId]/page.tsx',
];
