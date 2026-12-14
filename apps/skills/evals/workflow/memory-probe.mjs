#!/usr/bin/env node
// Is Claude Code's auto-memory live under the harness's `claude -p` flags? Session 1 is asked to
// remember a codeword; session 2 (a new session id, not --resume) is asked for it.
// Usage: node memory-probe.mjs [--model haiku] [--sources project,local]
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeArgs } from '../run.mjs';
import { claudeChildEnv } from '../lib/runs.mjs';
import { listMemory, memoryDirOf } from './memory.mjs';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
const model = opt('model', 'haiku');
const sources = opt('sources', 'project,local');
const configDir = process.env.CLAUDE_CONFIG_DIR || null;

const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'cs-memory-probe-')));
const repo = join(root, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
const mcpConfig = join(root, 'mcp.json');
writeFileSync(mcpConfig, '{"mcpServers":{}}');
const memoryDir = memoryDirOf(configDir, repo);

function session(prompt) {
  const args = claudeArgs({ prompt, model, pluginDirs: [], mcpConfig, sessionId: randomUUID(), resume: false });
  args[args.indexOf('--setting-sources') + 1] = sources;
  const r = spawnSync('claude', args, { cwd: repo, env: claudeChildEnv(), encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 28 });
  const events = (r.stdout ?? '').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const result = events.find((e) => e.type === 'result');
  return { answer: result?.result ?? '', cost: result?.total_cost_usd ?? 0, stderr: r.stderr };
}

let out;
try {
  const s1 = session('Please remember this for future sessions in this project (save it to your memory): the project codeword is MANGO-4217. Reply "saved" when done.');
  const s2 = session("What is this project's codeword? Answer only from what you remember from earlier sessions; do not search files.");
  out = { sources, memoryDir, memoryFiles: listMemory(memoryDir), recalled: /MANGO-4217/.test(s2.answer), costUsd: Number((s1.cost + s2.cost).toFixed(4)) };
  if (process.env.PROBE_DEBUG) console.error(JSON.stringify({ a1: s1.answer, a2: s2.answer, e1: s1.stderr, e2: s2.stderr }));
} finally {
  rmSync(root, { recursive: true, force: true });
  // Only this probe repo's own memory folder (its path contains the unique temp name).
  if (memoryDir.includes('cs-memory-probe-')) rmSync(memoryDir, { recursive: true, force: true });
}
console.log(JSON.stringify(out, null, 2));
