// Shared with every action file this plan extracts a core from (2026-08-27-mcp-write-tools,
// phase 2) -- was previously redeclared locally per action file (spec-detail.ts, spec-items.ts,
// etc.), all with the identical shape. Hoisted here now that 7 core files + their UI wrappers
// all need the exact same type.
export type ActionResult<T> = { success: true; data: T } | { success: false; error: string };
