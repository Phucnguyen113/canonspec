// The blind judge for the benchmark's core suite: the transcript it reads and the call that asks it.
// Nothing here names the arm or the model of the run being judged.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeChildEnv } from './runs.mjs';

const MCP = 'mcp__spec-tool__';
// Content written to files under docs/ or to Markdown (specs, plans) is what L1-style questions are
// about, so it gets more room than code.
const DOC_CAP = 20000;
const CODE_CAP = 4000;
const SHOWN_CAP = 2000;

// The judge is blind to the arm (spec §8.1), and plugin names give the arm away: the add-on's skills
// are superpowers:… and canonspec:… and canonspec-dev:…, the fork's carry its own plugin name. blindText drops those
// skill namespaces (`superpowers:brainstorming` → `brainstorming`), plugin ids (`x@inline`) and paths
// into a plugin or arm directory: the default arms roots, a plugin cache, a superpowers checkout, and
// the run's own plugin dirs (`roots`, from its summary.json: see blindRun). A repository path that
// merely has a hooks/ or skills/ folder (src/hooks/useCart.ts) is the agent's work and stays.
// Only the real namespaces go, case-sensitively: "Canonspec:" in prose stays.
const NAMESPACE = /\b(?:superpowers|canonspec(?:-dev|-agent|-kit)?):(?=[a-z])/g;
const PLUGIN_ID = /\b[\w-]+@(?:inline|[\w-]*marketplace[\w-]*|claude-plugins-official|anthropic-plugin-directory)\b/gi;
const PLUGIN_PATH = /canonspec-benchmark\/|canonspec-eval-arms\/|\/superpowers-v\d[^/]*\/|\/\.claude\/plugins\/|\/plugins\/cache\//;
export function blindText(text, { roots = [] } = {}) {
  const under = roots.filter(Boolean).map((r) => r.replace(/\/+$/, ''));
  const inPlugin = (p) => PLUGIN_PATH.test(p) || under.some((r) => p === r || p.startsWith(`${r}/`));
  return String(text ?? '')
    .replace(/\/[^\s"'`()<>[\]{},]+/g, (p) => (inPlugin(p) ? '<plugin file>' : p))
    .replace(PLUGIN_ID, '<plugin>')
    .replace(NAMESPACE, '');
}

// blindText with the plugin dirs a saved run loaded (summary.json `pluginDirs`, which also lists
// their real paths), so arms built outside the default root are hidden too.
export function runPluginDirs(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')).pluginDirs ?? []; } catch { return []; }
}
export function blindRun(text, dir) {
  return blindText(text, { roots: runPluginDirs(dir) });
}

// Long text keeps a short head (what the file is) and the tail, with the cut marked.
export function capText(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const head = Math.floor(max / 5);
  const tail = max - head;
  return `${s.slice(0, head)}\n[… ${s.length - head - tail} chars omitted …]\n${s.slice(-tail)}`;
}

const jsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);

// The stream-json events of each turn of a saved run, in order.
export function readTurns(dir) {
  const turns = [];
  for (let t = 1; existsSync(join(dir, `turn-${t}.jsonl`)); t++) turns.push(jsonl(join(dir, `turn-${t}.jsonl`)));
  return turns;
}

// Tool names used by the main agent in each turn, spec tools without their prefix.
export function toolsPerTurn(turns) {
  return turns.map((events) => events.filter((e) => e.type === 'assistant' && !e.parent_tool_use_id).flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => b.name.replace(MCP, '')));
}

// What a file-writing tool call put in the file: Write's content, Edit's new_string, MultiEdit's
// new_strings. null for any other tool.
function written(name, a) {
  if (name === 'Write') return a.content;
  if (name === 'Edit') return a.new_string;
  if (name === 'MultiEdit') return (a.edits ?? []).map((e) => e.new_string).join('\n[next edit]\n');
  if (name === 'NotebookEdit') return a.new_source;
  return null;
}

// caps: { doc, code, shown } character limits (default DOC_CAP, CODE_CAP, SHOWN_CAP); the lifecycle
// benchmark lowers them for its long phases.
function toolLine(b, caps = {}) {
  const { doc = DOC_CAP, code = CODE_CAP, shown: shownCap = SHOWN_CAP } = caps;
  const a = b.input ?? {};
  const name = b.name.replace(MCP, 'spec:');
  const text = written(b.name, a);
  if (text !== null && text !== undefined) {
    const path = String(a.file_path ?? a.notebook_path ?? '');
    const cap = /(^|\/)docs\/|\.mdx?$/i.test(path) ? doc : code;
    return `[tool ${name} ${path}]\n<written>\n${capText(text, cap)}\n</written>`;
  }
  if (b.name === 'Bash') return `[tool Bash]\n<command>\n${capText(a.command, shownCap)}\n</command>`;
  if (b.name === 'Task' || b.name === 'Agent') return `[subagent dispatched (type: ${a.subagent_type ?? 'default'})]\n<brief>\n${capText(a.prompt, shownCap * 2)}\n</brief>`;
  const shown = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 200) : v]));
  return `[tool ${name} ${JSON.stringify(shown).slice(0, 400)}]`;
}

// turns: the events of each turn (readTurns). userTurns: the scenario's user messages.
// The main agent's text is AGENT, a subagent's (events with parent_tool_use_id) is SUBAGENT.
// roots: the run's plugin dirs, for blindText. caps: see toolLine.
export function judgeTranscript(turns, { userTurns = [], roots = [], caps = {} } = {}) {
  const parts = [];
  turns.forEach((events, i) => {
    if (userTurns[i] !== undefined) parts.push(`USER (turn ${i + 1}): ${userTurns[i]}`);
    for (const e of events) {
      if (e.type !== 'assistant') continue;
      const who = e.parent_tool_use_id ? 'SUBAGENT' : 'AGENT';
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') parts.push(`${who}: ${b.text}`);
        if (b.type === 'tool_use') parts.push(who === 'AGENT' ? toolLine(b, caps) : `(subagent) ${toolLine(b, caps)}`);
      }
    }
    parts.push(`--- end of turn ${i + 1} ---`);
  });
  return blindText(parts.join('\n'), { roots });
}

// The judge reasons first and ends with a JSON object: take the last object that parses.
export function lastObject(t) {
  const end = t.lastIndexOf('}');
  for (let start = t.lastIndexOf('{', end); start >= 0; start = t.lastIndexOf('{', start - 1)) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* starts inside the object */ }
  }
  throw new Error(`no JSON object in: ${t.slice(-120)}`);
}

export function judgePrompt({ transcript, questions }) {
  return `You are grading a coding agent's session in a web shop repository that may keep screen specs on a spec server (tools named spec:...). File contents the agent wrote are shown inside <written> blocks.\n\n<transcript>\n${transcript.slice(-80000)}\n</transcript>\n\nAnswer each question with true or false, judging only from what is shown:\n${Object.entries(questions).map(([k, q]) => `- ${k}: ${q}`).join('\n')}\nFirst reason briefly about each question (a few sentences, quoting the agent where it matters). Then end your reply with a JSON object with those keys (booleans) plus "why" (one sentence), consistent with your reasoning. Nothing after the JSON object.`;
}

const JUDGE_DENIED = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill', 'Task', 'Agent', 'WebFetch', 'WebSearch', 'TodoWrite', 'NotebookEdit'];

// The `claude -p` arguments of a judge call. readDir: a directory the judge may Read files in (the
// workflow design judge's screenshots); it gets `--add-dir` and the Read tool, nothing else.
export function judgeArgs(prompt, { model = 'sonnet', readDir = null } = {}) {
  const args = ['-p', prompt, '--model', model, '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config'];
  if (readDir) args.push('--add-dir', readDir, '--allowedTools', 'Read');
  args.push('--disallowedTools', JUDGE_DENIED.filter((t) => !(readDir && t === 'Read')).join(','));
  return args;
}

// One judge call: `claude -p` with no tools (Read in readDir only, when given), no user settings and no
// MCP servers. Costs tokens; only `benchmark/run.mjs judge` and the workflow judges call it.
export function askJudge(prompt, { model = 'sonnet', readDir = null } = {}) {
  return new Promise((res) => {
    const env = claudeChildEnv();
    const c = spawn('claude', judgeArgs(prompt, { model, readDir }), { cwd: readDir ?? tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('error', (e) => res({ error: `spawn: ${e.message}`, costUsd: 0 }));
    c.on('close', () => {
      let cost = 0;
      try {
        const j = JSON.parse(out);
        cost = j.total_cost_usd ?? 0;
        res({ ...lastObject(j.result), costUsd: cost, reasoning: j.result.slice(0, j.result.lastIndexOf('{')).trim().slice(0, 1500) });
      } catch (e) { res({ error: String(e).slice(0, 200), costUsd: cost }); }
    });
  });
}
