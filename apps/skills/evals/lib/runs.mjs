// Run bookkeeping shared by the benchmark and the experiment harnesses in benchmark mode:
// telling infrastructure failures from agent behaviour, stopping a batch that keeps hitting them, and
// keeping each run's files somewhere durable for the judge and for later analysis.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// Gitignored (benchmark/.gitignore). One directory per suite, one per run key.
export const BENCHMARK_RUNS = join(here, '..', 'benchmark', 'runs');

// Messages of a failed turn that say nothing about the agent: limits, API and network errors.
const INFRA_RE = /usage limit|limit reached|rate[ -]?limit|overloaded|api error|credit balance|out of credits|insufficient credits|quota|\b(?:429|500|502|503|504|529)\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network error|request timed out|socket hang up/i;

const lastResult = (events) => events.findLast((e) => e.type === 'result');

// A results or verdicts JSONL file, one object per line. A line that does not parse (the last one,
// cut short when a batch was killed hard) is skipped with a warning on stderr instead of stopping
// every later read of the file. A missing file is empty.
export function readJsonl(file, { warn = (m) => console.warn(m) } = {}) {
  if (!existsSync(file)) return [];
  const out = [];
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    try { out.push(JSON.parse(line)); } catch { warn(`${file}:${i + 1}: skipped a line that does not parse (cut short by a killed batch?)`); }
  });
  return out;
}

// The environment of a `claude` child process (eval runs and judges). A parent Claude Code session
// leaks its identity through CLAUDECODE and CLAUDE_* variables, so those go, except the two that let a
// batch run isolated from the user's ~/.claude: CLAUDE_CONFIG_DIR (a temp config dir) and
// CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`, since a fresh config dir has no login).
export const CLAUDE_ENV_PASS_THROUGH = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'];
export function claudeChildEnv(base = process.env, extra = {}) {
  const env = { ...base, ...extra };
  for (const k of Object.keys(env)) if ((k === 'CLAUDECODE' || k.startsWith('CLAUDE_')) && !CLAUDE_ENV_PASS_THROUGH.includes(k)) delete env[k];
  return env;
}

// The skill directories of the Claude config the eval sessions use (CLAUDE_CONFIG_DIR, else
// ~/.claude), read only. A session that lists one of these names loaded a user-level skill, which no
// arm has: run.mjs checkIsolation fails it.
export function userSkillNames(env = process.env) {
  const dir = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills');
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

// turns: [{ code, signal, stderr, events }] as runScenario collects them. Returns the reason the run
// says nothing about the agent, or null:
//   - claude could not be started (spawn error);
//   - a turn has no init event (the CLI never got going);
//   - a turn was killed by the runner's timeout before it produced a result;
//   - a turn failed (error result, no result, or non-zero exit) with an API, limit or network message
//     in stderr, the result's errors[], or the text of an error result (is_error: the CLI's own
//     message). The final text of a result that is not an error is the agent's, and a scenario about
//     a failing server makes the agent write "500" or "ECONNRESET" there: it is never matched.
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
    const errorText = r?.is_error && typeof r.result === 'string' ? r.result : '';
    const errors = (r?.errors ?? []).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    const msg = `${errorText} ${errors} ${stderr}`.trim();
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

// ---- labels and arm provenance ----------------------------------------------------------------------
//
// A label names one benchmark batch series (`--label`, default `main`). Each label has its own results
// and verdicts files and its own runs/ directory, so a CP1 smoke batch (`--label cp1-smoke`) never
// fills the done set of the real batches, and `report` reads one label at a time.
export const DEFAULT_LABEL = 'main';
export function checkLabel(label) {
  if (typeof label !== 'string' || !/^[A-Za-z0-9][\w.-]*$/.test(label)) throw new Error(`bad --label ${JSON.stringify(label)}: letters, digits, ".", "_" or "-", starting with a letter or digit`);
  return label;
}
// <dir>/<base>.jsonl for the default label, <dir>/<base>-<label>.jsonl for any other.
export function benchmarkFile(dir, base, label = DEFAULT_LABEL) {
  checkLabel(label);
  return join(dir, label === DEFAULT_LABEL ? `${base}.jsonl` : `${base}-${label}.jsonl`);
}

// What every benchmark result row records besides its measures: the label, the kit commit the arms
// were built from, the arm's content hash (benchmark/arms.mjs hashArm: analyze refuses an arm whose
// rows carry two hashes), and whether the addendum header was in the run's events (run.mjs
// addendumSeen). kitArm is the arm from the plugin-arms file; summary is runScenario's.
export function benchmarkFields(kitArm, label, summary) {
  return { label, kitCommit: kitArm?.kitCommit ?? null, armHash: kitArm?.armHash ?? null, addendumSeen: summary?.addendumSeen ?? null };
}
// The same fields copied from a result row into a normalized row.
export function rowFields(r) {
  return { label: r.label, kitCommit: r.kitCommit, armHash: r.armHash, addendumSeen: r.addendumSeen };
}
