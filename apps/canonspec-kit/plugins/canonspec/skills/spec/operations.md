# Operation names used by canonspec-dev

The `canonspec-dev` skills (spec-grounding, spec-drift-guard, spec-audit and its superpowers sections) name Canonspec work by operation. Each maps to server operations, run with `canonspec call <operation>` as `reference.md` (next to this file) says; its rules (connection, read before write, read-back, failures, images, opening pages, repository copy) apply. Write rules are in `reference.md`, "Read before you write or answer".

| Operation | Server operations |
|---|---|
| `listProjects` | `list_projects` |
| `listScreens` | `list_screens` (every project of `.canonspec.json`), `search_spec` |
| `readScreenSpec` | `get_screen_spec`, `list_acceptance_criteria`. Keep `contentFingerprint`. |
| `readScreenHistory` | `list_screen_versions`, `get_screen_spec` with `version` or `at`, `diff_screen_spec` |
| `readOverview` / `writeOverview` | `get_project_overview` / `update_project_overview`, `upsert_actor` |
| `readFlows` / `writeFlow` | `get_flow`, `list_flows` / `create_flow`, `update_flow`, `set_flow_steps` |
| `readSharedSpec` / `writeSharedSpec` | `list_shared_specs`, `get_shared_spec` / `create_shared_spec`, `link_shared_spec` (never `update_shared_spec`) |
| `screenState` | `get_screen_spec` (`screen.status`) |
| `writeSpecItem` | `write_screen_spec` (one call per screen), `create_section`, `create_spec_item`, `update_spec_item`, `create_screen`; pass `reason` |
| `writeAC` | `create_acceptance_criteria`, `update_acceptance_criterion`, `set_screen_fixture` |
| `noteDrift` / `listDriftNotes` / `resolveDriftNote` | `add_node_comment` (body starts with `[spec-drift]` or `[not-in-code]`) / `list_node_comments` / `resolve_node_comment` |
| `reopenScreen` / `approveScreen` | `reopen_screen` / `approve_screen` (local only), as the change-request skill says |
| `createDesign`, `replaceDesign`, `previewDesign`, `readDesignHtml` | `create_design_from_html`, `replace_design_html`, `preview_design_html`, `get_design_html`, as `design.md` says |
| `listDesignCandidates`, `anchorItem`, `confirmAnchors` | `list_design_candidates`, `anchor_spec_item` / `unanchor_spec_item`, `confirm_anchors` |
| `readQuestions` | `list_questions` |

"Feature detection": `canonspec tools` lists what the server has; a missing operation disables only what needs it.
