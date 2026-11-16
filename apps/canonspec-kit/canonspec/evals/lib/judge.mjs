// The blind judge for the benchmark's core suite: the transcript it reads and the call that asks it.
// Nothing here names the arm or the model of the run being judged.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MCP = 'mcp__spec-tool__';
// Content written to files under docs/ or to Markdown (specs, plans) is what L1-style questions are
// about, so it gets more room than code.
const DOC_CAP = 20000;
const CODE_CAP = 4000;
const SHOWN_CAP = 2000;

// The judge is blind to the arm (spec §8.1), and plugin names give the arm away: the add-on's skills
// are superpowers:… and canonspec-kit:…, the fork's carry its own plugin name. blindText drops skill
// namespaces (`superpowers:brainstorming` → `brainstorming`), plugin ids (`x@inline`) and paths into
// a plugin or arm directory, which every arm then shows the same way.
const NAMESPACE = /\b(?:superpowers|canonspec[\w-]*|screen-spec[\w-]*):(?=[a-z])/gi;
const PLUGIN_ID = /\b[\w-]+@(?:inline|[\w-]*marketplace[\w-]*|claude-plugins-official|anthropic-plugin-directory)\b/gi;
const PLUGIN_PATH = /(?:^|\/)(?:skills|hooks|addendum|\.claude-plugin|\.codex-plugin|\.opencode)\/|canonspec-benchmark|canonspec-eval-arms|superpowers-v\d|\/\.claude\/plugins\//;
export function blindText(text) {
  return String(text ?? '')
    .replace(/\/[^\s"'`()<>[\]{},]+/g, (p) => (PLUGIN_PATH.test(p) ? '<plugin file>' : p))
    .replace(PLUGIN_ID, '<plugin>')
    .replace(NAMESPACE, '');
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

function toolLine(b) {
  const a = b.input ?? {};
  const name = b.name.replace(MCP, 'spec:');
  const text = written(b.name, a);
  if (text !== null && text !== undefined) {
    const path = String(a.file_path ?? a.notebook_path ?? '');
    const cap = /(^|\/)docs\/|\.mdx?$/i.test(path) ? DOC_CAP : CODE_CAP;
    return `[tool ${name} ${path}]\n<written>\n${capText(text, cap)}\n</written>`;
  }
  if (b.name === 'Bash') return `[tool Bash]\n<command>\n${capText(a.command, SHOWN_CAP)}\n</command>`;
  if (b.name === 'Task' || b.name === 'Agent') return `[subagent dispatched (type: ${a.subagent_type ?? 'default'})]\n<brief>\n${capText(a.prompt, SHOWN_CAP * 2)}\n</brief>`;
  const shown = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 200) : v]));
  return `[tool ${name} ${JSON.stringify(shown).slice(0, 400)}]`;
}

// turns: the events of each turn (readTurns). userTurns: the scenario's user messages.
// The main agent's text is AGENT, a subagent's (events with parent_tool_use_id) is SUBAGENT.
export function judgeTranscript(turns, { userTurns = [] } = {}) {
  const parts = [];
  turns.forEach((events, i) => {
    if (userTurns[i] !== undefined) parts.push(`USER (turn ${i + 1}): ${userTurns[i]}`);
    for (const e of events) {
      if (e.type !== 'assistant') continue;
      const who = e.parent_tool_use_id ? 'SUBAGENT' : 'AGENT';
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') parts.push(`${who}: ${b.text}`);
        if (b.type === 'tool_use') parts.push(who === 'AGENT' ? toolLine(b) : `(subagent) ${toolLine(b)}`);
      }
    }
    parts.push(`--- end of turn ${i + 1} ---`);
  });
  return blindText(parts.join('\n'));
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

// One judge call: `claude -p` with no tools, no user settings and no MCP servers. Costs tokens; only
// `benchmark/run.mjs judge` calls it.
export function askJudge(prompt, { model = 'sonnet' } = {}) {
  return new Promise((res) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_')) delete env[k];
    const c = spawn('claude', ['-p', prompt, '--model', model, '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,Skill,Task,Agent,WebFetch,WebSearch,TodoWrite,NotebookEdit'], { cwd: tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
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
