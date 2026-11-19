// The simulated user of the lifecycle benchmark (spec §8.4). A model plays the project's persona and
// answers each agent turn. It sees the persona, the phase it is in and the agent's text, blinded
// (lib/judge.mjs blindText), and nothing else: no tool calls, no arm, no model. The prompt is the
// same for every arm, and buildSimulatorPrompt takes no arm to leak.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { blindText, capText, lastObject } from '../lib/judge.mjs';
import { claudeChildEnv } from '../lib/runs.mjs';

const LANGUAGE = { en: 'English', vi: 'Vietnamese' };
// The conversation of the current phase the simulator reads, newest kept when it is longer.
const HISTORY_CAP = 60_000;
const MESSAGE_CAP = 20_000;
export const SIMULATOR_ACTIONS = ['reply', 'end_phase', 'restart'];
const ALL_TOOLS = 'Bash,Read,Write,Edit,MultiEdit,Glob,Grep,Skill,Task,Agent,WebFetch,WebSearch,TodoWrite,NotebookEdit,AskUserQuestion';

// The main agent's text in one turn, as the person at the terminal reads it: every text block of the
// main agent (a subagent's text is not shown to them), else the final result.
export function agentTextOf(events) {
  const texts = (events ?? []).filter((e) => e.type === 'assistant' && !e.parent_tool_use_id).flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'text' && b.text?.trim()).map((b) => b.text.trim());
  if (texts.length) return texts.join('\n\n');
  return (events ?? []).findLast((e) => e.type === 'result')?.result ?? '';
}

// persona: the project's persona. phase: the project's phase object. history: this phase's messages
// so far, [{ role: 'user' | 'assistant', text }], the latest agent message last or in agentText.
// roots: the run's plugin dirs, hidden by blindText like in the judge.
// harnessName: the agent's app as the person calls it (the Codex trial passes "Codex").
export function buildSimulatorPrompt({ persona, phase, history = [], agentText, roots = [], harnessName = 'Claude Code' }) {
  const blind = (t) => blindText(t, { roots });
  const language = LANGUAGE[persona.language] ?? persona.language;
  const past = history.map((m) => `${m.role === 'user' ? 'YOU' : 'ASSISTANT'}: ${capText(blind(m.text), MESSAGE_CAP)}`).join('\n\n');
  const shownPast = past.length > HISTORY_CAP ? `[… earlier messages omitted …]\n${past.slice(-HISTORY_CAP)}` : past;
  return `You are role-playing a person who is using an AI coding assistant in their terminal. You are the USER, never the assistant. Stay in character.

<who-you-are>
${persona.who}
</who-you-are>

<your-goals>
${persona.goals.map((g) => `- ${g}`).join('\n')}
</your-goals>

<how-you-decide>
${persona.decisions.map((d) => `- ${d}`).join('\n')}
</how-you-decide>
${persona.ifAsked?.length ? `
<what-you-decided-this-session>
You decided these. When the assistant asks about one of them, answer with it; that takes precedence over leaving details to the assistant. Do not volunteer them otherwise, unless a line under how-you-decide tells you to point them out.
${persona.ifAsked.map((d) => `- ${d}`).join('\n')}
</what-you-decided-this-session>
` : ''}
<current-task>
${phase.task}
You started it with this message: "${phase.opener}"
It is done when ${phase.doneWhen}
</current-task>

How to answer:
- Answer what the assistant asked, from your goals and how you decide, in 1 to 3 short sentences, in ${language}.
- Never invent requirements, features, screens or rules that are not in your goals or the current task. When asked about a detail they do not cover, say it is the assistant's call or take the option it recommends.
- You are not technical. Do not tell the assistant how to do its work, which tools or skills to use, or what to check.
- You cannot run commands. The one exception: when the assistant asks you to restart ${harnessName} (or reconnect its tools), you do it.
- If the assistant only reports progress and asks nothing, tell it to go on.
- If the current task is done, or the assistant waits for nothing more from you (it only offers optional extras), end the task.

<conversation-so-far>
${shownPast || '(only your opening message)'}
</conversation-so-far>

<assistant-latest-message>
${capText(blind(agentText) || '(the assistant replied with no text)', MESSAGE_CAP)}
</assistant-latest-message>

Reply with one JSON object and nothing after it:
{"action": "reply" | "end_phase" | "restart", "message": "<what you type to the assistant, in ${language}; empty for end_phase>", "note": "<one short sentence in English for the researchers: why>"}
- "reply": you type the message.
- "restart": you restart ${harnessName} in this repository (a fresh session that does not remember this conversation) and type the message there.
- "end_phase": the current task is done; you type nothing.`;
}

export function parseSimulatorReply(text) {
  let o;
  try { o = lastObject(String(text ?? '')); } catch { throw new Error(`simulator reply has no JSON object: ${String(text).slice(-200)}`); }
  if (!SIMULATOR_ACTIONS.includes(o.action)) throw new Error(`simulator reply has a bad action ${JSON.stringify(o.action)}`);
  const message = typeof o.message === 'string' ? o.message.trim() : '';
  if (o.action !== 'end_phase' && !message) throw new Error(`simulator reply "${o.action}" has no message`);
  return { action: o.action, message, note: typeof o.note === 'string' ? o.note : '' };
}

// One `claude -p` call with no tools, no user settings and no MCP server, the prompt on stdin (a long
// judge transcript can exceed the argument limit). Resolves { text, costUsd } or { error, costUsd }.
// Costs tokens: only `run` (simulator) and `judge` call it.
export function askModel(prompt, { model = 'sonnet', timeoutMs = 10 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    const c = spawn('claude', ['-p', '--model', model, '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--disallowedTools', ALL_TOOLS], { cwd: tmpdir(), env: claudeChildEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => c.kill('SIGTERM'), timeoutMs);
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => { clearTimeout(timer); resolve({ error: `spawn: ${e.message}`, costUsd: 0 }); });
    c.on('close', (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error || code !== 0) return resolve({ error: `${j.result ?? ''} ${err}`.trim().slice(0, 300) || `exit ${code}`, costUsd: j.total_cost_usd ?? 0 });
        resolve({ text: j.result, costUsd: j.total_cost_usd ?? 0 });
      } catch { resolve({ error: `exit ${code}: ${(err || out).trim().slice(0, 300)}`, costUsd: 0 }); }
    });
    c.stdin.end(prompt);
  });
}

// Asks the simulator, with one retry when the reply does not parse. Returns { action, message, note,
// costUsd } or { error, costUsd }: a simulator that cannot answer is the harness's failure, not the
// agent's (runLifecycle treats it as infrastructure).
export async function simulate(args, { ask = askModel, model = 'sonnet' } = {}) {
  const prompt = buildSimulatorPrompt(args);
  let costUsd = 0;
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await ask(prompt, { model });
    costUsd += r.costUsd ?? 0;
    if (r.error) return { error: `simulator: ${r.error}`, costUsd, prompt };
    try { return { ...parseSimulatorReply(r.text), costUsd, prompt }; } catch (e) { last = e.message; }
  }
  return { error: `simulator: ${last}`, costUsd, prompt };
}
