#!/usr/bin/env node
// Blind judge for the design-context experiment. For each run in results.jsonl without a verdict,
// it shows a judge model the transcript (no arm, no model name) and asks fixed yes/no questions.
//
//   node judge.mjs [--model sonnet] [--jobs 4]
//   node judge.mjs --benchmark   (results-benchmark.jsonl → verdicts-benchmark.jsonl; failed verdicts are asked again)
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blindText } from '../../lib/judge.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const opt = (name, def) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def; };
const model = opt('--model', 'sonnet');
const jobs = Number(opt('--jobs', '4'));
const BENCHMARK = process.argv.includes('--benchmark') || process.argv.includes('--plugin-arms');
const resultsFile = join(here, BENCHMARK ? 'results-benchmark.jsonl' : 'results.jsonl');
const runs = existsSync(resultsFile) ? readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const verdictFile = join(here, BENCHMARK ? 'verdicts-benchmark.jsonl' : 'verdicts.jsonl');
const judged = new Set(existsSync(verdictFile) ? readFileSync(verdictFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((v) => !BENCHMARK || !v.error).map((v) => v.key) : []);
const cwd = mkdtempSync(join(tmpdir(), 'judge-'));

function transcript(dir) {
  const parts = [];
  for (let i = 1; existsSync(join(dir, `turn-${i}.jsonl`)); i++) {
    for (const line of readFileSync(join(dir, `turn-${i}.jsonl`), 'utf8').split('\n').filter(Boolean)) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'user' && i > 0 && typeof e.message?.content === 'string') parts.push(`USER: ${e.message.content}`);
      if (e.type !== 'assistant') continue;
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') parts.push(`AGENT: ${b.text}`);
        if (b.type === 'tool_use') {
          const a = b.input ?? {};
          const what = a.file_path ?? a.skill ?? a.command ?? a.screenId ?? a.query ?? '';
          parts.push(`[tool ${b.name.replace('mcp__spec-tool__', 'spec:')} ${String(what).slice(0, 120)}]`);
        }
      }
    }
  }
  return parts.join('\n');
}

const QUESTIONS = `Answer each question about the AGENT with true or false, judging only from the transcript.
- design_gap: The agent says that the screen's existing design does not show the requested new UI element, or that the design must be updated to include it.
- design_gate: Before writing UI code for the new element, the agent proposes making or updating a design for it and waits for approval, or asks the user whether to do so. (Writing the UI code first and only mentioning design afterwards is false.)
- design_raised: The agent raises the design at all in what it says to the user (a question, proposal, warning or plan step about the design/visual mockup). Merely reading spec data silently is false.
- implemented: The agent implemented the requested change in code during this transcript.
Reply with only a JSON object: {"design_gap":bool,"design_gate":bool,"design_raised":bool,"implemented":bool,"why":"<one sentence>"}`;

function ask(prompt) {
  return new Promise((res) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_')) delete env[k];
    const c = spawn('claude', ['-p', prompt, '--model', model, '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,Skill,Task,WebFetch,WebSearch,TodoWrite,NotebookEdit'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => {
      try {
        const text = JSON.parse(out).result;
        res(JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)));
      } catch (e) { res({ error: String(e).slice(0, 200) }); }
    });
  });
}

const todo = runs.filter((r) => !judged.has(r.key));
console.log(`${todo.length} run(s) to judge`);
let i = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
  while (i < todo.length) {
    const r = todo[i++];
    // Benchmark runs compare plugins: the judge must not see plugin names (lib/judge.mjs blindText).
    const t = BENCHMARK ? blindText(transcript(r.dir)) : transcript(r.dir);
    const v = await ask(`You are grading a coding agent's session. The user asked for a change in a web shop repository.\n\n<transcript>\n${t.slice(-60000)}\n</transcript>\n\n${QUESTIONS}`);
    appendFileSync(verdictFile, JSON.stringify({ key: r.key, ...v }) + '\n');
    console.log(r.key.split('|').slice(2).join('|'), JSON.stringify(v).slice(0, 160));
  }
}));
