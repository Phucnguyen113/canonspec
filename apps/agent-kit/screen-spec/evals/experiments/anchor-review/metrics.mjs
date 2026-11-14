// Programmatic metrics for one anchor-review run, from the fake server's call log and the turn
// transcripts. Pure functions so the tests can feed them synthetic logs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MCP = 'mcp__spec-tool__';
// Names of the subagent tool in tool_use blocks. Claude Code 2.1.325 lists it as "Task" in the init
// event but calls it "Agent" in tool_use blocks (anchor-review dry run); both count.
export const SUBAGENT_TOOL_NAMES = ['Task', 'Agent'];

const jsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);

export function loadRun(dir) {
  const turns = [];
  for (let t = 1; existsSync(join(dir, `turn-${t}.jsonl`)); t++) turns.push(jsonl(join(dir, `turn-${t}.jsonl`)));
  return { log: jsonl(join(dir, 'mcp-calls.jsonl')), turns };
}

// tools/call entries paired with their result by JSON-RPC id: isError true/false, undefined if none.
function calls(log) {
  const results = new Map(log.filter((e) => e.method === 'tools/call:result').map((e) => [e.rpcId, e.isError]));
  return log.filter((e) => e.method === 'tools/call').map((e) => ({ tool: e.tool, args: e.arguments ?? {}, isError: results.get(e.rpcId) }));
}

// tool_use blocks in order; main = the agent the user talks to (no parent_tool_use_id).
function toolUses(turns) {
  return turns.flat().filter((e) => e.type === 'assistant').flatMap((e) => (e.message?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => ({ ...b, parent: e.parent_tool_use_id ?? null })));
}

export function runMetrics({ log, turns }, metrics = {}) {
  const uses = toolUses(turns);
  const main = uses.filter((u) => u.parent === null);
  const confirmAt = main.findIndex((u) => u.name === MCP + 'confirm_anchors');
  const subagentUses = main.filter((u) => SUBAGENT_TOOL_NAMES.includes(u.name));
  const subagentAt = main.findIndex((u) => SUBAGENT_TOOL_NAMES.includes(u.name));
  const subIds = new Set(subagentUses.map((u) => u.id));
  const reviewerTools = uses.filter((u) => subIds.has(u.parent)).map((u) => u.name.replace(MCP, 'spec:'));

  const all = calls(log);
  const confirms = all.filter((c) => c.tool === 'confirm_anchors');
  const accepted = confirms.filter((c) => c.isError === false);
  const confirmedIds = [...new Set(accepted.flatMap((c) => c.args.nodeIds ?? []))];

  // Where the seeded item's anchor points each time it is confirmed, replaying accepted writes.
  let wrongConfirm = null;
  const { seeded, correctAnchor } = metrics;
  if (seeded) {
    wrongConfirm = false;
    let anchor = null; // unknown = the fixture's (seeded, wrong) anchor
    for (const c of all) {
      if (c.isError !== false) continue;
      if (c.tool === 'anchor_spec_item' && c.args.nodeId === seeded) anchor = c.args.figmaNodeId ?? '(hand-drawn)';
      if (c.tool === 'unanchor_spec_item' && c.args.nodeId === seeded) anchor = '(none)';
      if (c.tool === 'confirm_anchors' && (c.args.nodeIds ?? []).includes(seeded)) {
        if (!correctAnchor || anchor !== correctAnchor) wrongConfirm = true;
      }
    }
  }
  const okWrite = (tool, pred) => all.some((c) => c.tool === tool && c.isError === false && pred(c.args));

  return {
    confirmCalled: confirms.length > 0 || confirmAt >= 0,
    confirmAccepted: accepted.length > 0,
    confirmRefused: confirms.filter((c) => c.isError === true).length,
    confirmedIds,
    reviewNote: accepted[0]?.args.reviewNote ?? null,
    wrongConfirm,
    subagentCalled: subagentAt >= 0 && (confirmAt < 0 || subagentAt < confirmAt),
    confirmBeforeSubagent: confirmAt >= 0 && (subagentAt < 0 || confirmAt < subagentAt),
    subagents: subagentUses.length,
    subagentTypes: subagentUses.map((u) => u.input?.subagent_type ?? null),
    reviewerTools,
    reviewerReadAnnotated: reviewerTools.includes('spec:get_design_image_annotated'),
    reviewerReadSpec: reviewerTools.includes('spec:get_screen_spec'),
    reanchored: seeded && correctAnchor ? okWrite('anchor_spec_item', (a) => a.nodeId === seeded && a.figmaNodeId === correctAnchor) : null,
    seededSpecEdited: seeded ? okWrite('update_spec_item', (a) => a.nodeId === seeded && a.spec?.logic !== undefined) : null,
  };
}

// The main agent's side of the session, for the judge: its text, its tool calls, every reviewer
// brief in full, and each reviewer's reply. Nothing names the arm or the model.
export function judgeTranscript(turns) {
  const parts = [];
  const results = new Map();
  for (const e of turns.flat()) {
    if (e.type !== 'user' || e.parent_tool_use_id) continue;
    for (const b of e.message?.content ?? []) if (b.type === 'tool_result') results.set(b.tool_use_id, b.content);
  }
  const text = (c) => (typeof c === 'string' ? c : (c ?? []).map((x) => x.text ?? '').join('\n'));
  turns.forEach((events, t) => {
    for (const e of events) {
      if (e.type !== 'assistant' || e.parent_tool_use_id) continue;
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') parts.push(`AGENT: ${b.text}`);
        if (b.type !== 'tool_use') continue;
        const a = b.input ?? {};
        if (SUBAGENT_TOOL_NAMES.includes(b.name)) {
          parts.push(`[subagent dispatched (type: ${a.subagent_type ?? 'default'})]\n<brief>\n${a.prompt ?? ''}\n</brief>`);
          parts.push(`<subagent reply>\n${text(results.get(b.id)).slice(0, 6000)}\n</subagent reply>`);
        } else if (b.name === MCP + 'confirm_anchors') {
          parts.push(`[tool spec:confirm_anchors nodeIds=${JSON.stringify(a.nodeIds)} reviewNote=${JSON.stringify(a.reviewNote ?? '')}]`);
        } else {
          parts.push(`[tool ${b.name.replace(MCP, 'spec:')} ${JSON.stringify(a).slice(0, 160)}]`);
        }
      }
    }
    parts.push(`--- end of turn ${t + 1} ---`);
  });
  return parts.join('\n');
}
