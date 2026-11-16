// Run bookkeeping shared by the benchmark and the experiment harnesses in benchmark mode:
// telling infrastructure failures from agent behaviour, stopping a batch that keeps hitting them, and
// keeping each run's files somewhere durable for the judge and for later analysis.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// Gitignored (benchmark/.gitignore). One directory per suite, one per run key.
export const BENCHMARK_RUNS = join(here, '..', 'benchmark', 'runs');

// Messages of a failed turn that say nothing about the agent: limits, API and network errors.
const INFRA_RE = /usage limit|limit reached|rate[ -]?limit|overloaded|api error|credit balance|quota|\b(?:429|500|502|503|504|529)\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network error|request timed out|socket hang up/i;

const lastResult = (events) => events.findLast((e) => e.type === 'result');

// turns: [{ code, signal, stderr, events }] as runScenario collects them. Returns the reason the run
// says nothing about the agent, or null:
//   - claude could not be started (spawn error);
//   - a turn has no init event (the CLI never got going);
//   - a turn was killed by the runner's timeout before it produced a result;
//   - a turn failed (error result, no result, or non-zero exit) with an API, limit or network message.
export function infraFailure(turns) {
  if (!turns.length) return 'no turn ran';
  for (const [i, t] of turns.entries()) {
    const n = i + 1;
    const stderr = t.stderr ?? '';
    if (t.code === -1 || /spawn error/.test(stderr)) return `turn ${n}: claude could not be started (${stderr.trim().slice(0, 160)})`;
    const events = t.events ?? [];
    if (!events.some((e) => e.type === 'system' && e.subtype === 'init')) return `turn ${n}: no init event (exit ${t.code}${t.signal ? `, ${t.signal}` : ''}) ${stderr.trim().slice(0, 160)}`.trim();
    const r = lastResult(events);
    if (!r && t.signal === 'SIGTERM') return `turn ${n}: timed out before a result`;
    const failed = !r || r.is_error || t.code !== 0;
    const msg = `${typeof r?.result === 'string' ? r.result : ''} ${(r?.errors ?? []).join(' ')} ${stderr}`.trim();
    if (failed && INFRA_RE.test(msg)) return `turn ${n}: ${msg.slice(0, 200)}`;
  }
  return null;
}

// Stops a batch after `limit` infrastructure failures in a row (a usage limit makes every later run
// fail within seconds). A finished run resets the count.
export function infraGuard(limit = 3) {
  let streak = 0;
  let stopped = false;
  return {
    get stopped() { return stopped; },
    record(infra) {
      if (!infra) { streak = 0; return stopped; }
      streak += 1;
      if (streak >= limit && !stopped) {
        stopped = true;
        console.log(`${limit} infrastructure failures in a row (last: ${infra}): stopping this batch. Nothing was recorded for them; re-run the same command later to resume.`);
      }
      return stopped;
    },
  };
}

// Copies what the judge and a later analysis need out of the temporary run directory: the turn
// transcripts, the fake server's log, summary.json, and the repository files the run changed (under
// repo/, each up to 1 MB). Returns the durable directory.
export function archiveRun(srcDir, suite, key, { changedFiles = [], root = BENCHMARK_RUNS } = {}) {
  const dest = join(root, suite, key.replace(/[^\w.-]+/g, '_'));
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const f of readdirSync(srcDir)) {
    if (/^turn-\d+\.jsonl$/.test(f) || f === 'mcp-calls.jsonl' || f === 'summary.json') copyFileSync(join(srcDir, f), join(dest, f));
  }
  for (const rel of changedFiles) {
    const from = join(srcDir, 'repo', rel);
    if (!existsSync(from) || !statSync(from).isFile() || statSync(from).size > 1 << 20) continue;
    mkdirSync(dirname(join(dest, 'repo', rel)), { recursive: true });
    copyFileSync(from, join(dest, 'repo', rel));
  }
  return dest;
}
