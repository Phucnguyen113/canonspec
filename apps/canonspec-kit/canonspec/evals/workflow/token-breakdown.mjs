#!/usr/bin/env node
// Where a workflow-benchmark run's tokens go: the main agent's API calls (deduplicated by message id),
// the context each call re-reads (cache read + cache write), and which tool the call used.
// No model call.
//
//   node canonspec/evals/workflow/token-breakdown.mjs <run dir> [<run dir> …]
//   node canonspec/evals/workflow/token-breakdown.mjs ~/php/kit-trials/workflow/main/S2-mvp_opus_kit_1
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const SPEC_WRITES = new Set(['create_spec_item', 'update_spec_item', 'create_acceptance_criteria', 'update_acceptance_criterion', 'anchor_spec_item', 'confirm_anchors', 'create_section', 'delete_spec_item', 'add_node_comment', 'resolve_node_comment', 'write_screen_spec']);
const DESIGN = new Set(['preview_design_html', 'create_design_from_html', 'replace_design_html', 'get_design_html']);

export function category(name) {
  if (name.startsWith('mcp__spec-tool__')) {
    const n = name.slice('mcp__spec-tool__'.length);
    if (SPEC_WRITES.has(n)) return 'spec: item/AC/comment writes';
    if (DESIGN.has(n)) return 'spec: design push/preview';
    return 'spec: reads & status';
  }
  if (['Agent', 'Task', 'SendMessage', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'].includes(name)) return 'subagents & task list';
  if (['Read', 'Grep', 'Glob'].includes(name)) return 'read files';
  if (['Write', 'Edit', 'MultiEdit'].includes(name)) return 'write files';
  if (['Bash', 'Skill', 'ToolSearch'].includes(name)) return name;
  return 'other';
}

export function breakdown(runDir) {
  const msgs = new Map();
  const turns = join(runDir, 'turns');
  for (const f of readdirSync(turns).filter((x) => /^turn-\d+\.jsonl$/.test(x)).sort()) {
    for (const line of readFileSync(join(turns, f), 'utf8').split('\n')) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== 'assistant' || e.parent_tool_use_id) continue;
      const m = e.message;
      const r = msgs.get(m.id) ?? { ctx: 0, tools: [] };
      const u = m.usage ?? {};
      r.ctx = Math.max(r.ctx, (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
      for (const b of m.content ?? []) if (b.type === 'tool_use') r.tools.push(b.name);
      msgs.set(m.id, r);
    }
  }
  const by = {};
  let total = 0;
  let peak = 0;
  for (const r of msgs.values()) {
    const k = r.tools.length ? category(r.tools[0]) : 'reply to user (no tool)';
    by[k] ??= { calls: 0, ctx: 0 };
    by[k].calls += 1;
    by[k].ctx += r.ctx;
    total += r.ctx;
    peak = Math.max(peak, r.ctx);
  }
  const summary = existsSync(join(runDir, 'summary.json')) ? JSON.parse(readFileSync(join(runDir, 'summary.json'), 'utf8')) : {};
  return { run: basename(runDir), mainCalls: msgs.size, contextRead: total, peakContext: peak, costUsd: summary.costUsd ?? null, userTurns: summary.userTurns ?? null, by };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const dir of process.argv.slice(2)) {
    const b = breakdown(dir);
    console.log(`== ${b.run}: ${b.mainCalls} main API calls, context re-read ${(b.contextRead / 1e6).toFixed(1)}M tokens, peak context ${Math.round(b.peakContext / 1000)}k, cost $${b.costUsd ?? '?'}, ${b.userTurns ?? '?'} user turns`);
    for (const [k, v] of Object.entries(b.by).sort((a, c) => c[1].ctx - a[1].ctx)) {
      console.log(`   ${k.padEnd(30)} calls ${String(v.calls).padStart(4)}  share of re-read ${Math.round((100 * v.ctx) / (b.contextRead || 1))}%`);
    }
  }
}
