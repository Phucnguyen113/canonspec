#!/usr/bin/env node
// Runs one stage of the workflow benchmark (run.mjs run, examine or judge) again and again through
// usage limits: whenever it exits with the infrastructure exit code (3: a limit, an outage, a failed
// export), it waits and runs the same command again, until it exits 0 (done), exits with any other
// code (stopped: a usage error, a crash), or the attempts run out. Each attempt is logged.
//
//   node canonspec/evals/workflow/run-until-done.mjs --stage run|examine|judge [--wait-min 20] [--max-attempts 30] -- …run.mjs flags…
//
// Every attempt makes model calls: ask the user before starting it, as for the stage itself.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const RUN_SCRIPT = join(here, 'run.mjs');
export const INFRA_EXIT_CODE = 3;
export const STAGES = ['run', 'examine', 'judge'];
export const DEFAULT_WAIT_MIN = 20;
export const DEFAULT_MAX_ATTEMPTS = 30;
const USAGE = 'usage: run-until-done.mjs --stage run|examine|judge [--wait-min 20] [--max-attempts 30] -- …run.mjs flags…';

// { stage, waitMin, maxAttempts, args }: args are what follows `--` (passed to run.mjs unchanged).
export function parseUntilDoneArgs(argv) {
  const sep = argv.indexOf('--');
  const own = sep >= 0 ? argv.slice(0, sep) : argv;
  const args = sep >= 0 ? argv.slice(sep + 1) : [];
  const opt = (name) => { const i = own.indexOf(name); return i >= 0 ? own[i + 1] : undefined; };
  const known = new Set(['--stage', '--wait-min', '--max-attempts']);
  for (let i = 0; i < own.length; i += 2) if (!known.has(own[i])) throw new Error(`unknown option ${own[i]} (run.mjs flags go after --)`);
  const stage = opt('--stage');
  if (!STAGES.includes(stage)) throw new Error(`--stage must be one of ${STAGES.join(', ')}`);
  const num = (name, def) => {
    const v = opt(name);
    if (v === undefined) return def;
    const x = Number(v);
    if (!Number.isFinite(x) || x < 0) throw new Error(`${name} must be a number ≥ 0`);
    return x;
  };
  const waitMin = num('--wait-min', DEFAULT_WAIT_MIN);
  const maxAttempts = num('--max-attempts', DEFAULT_MAX_ATTEMPTS);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('--max-attempts must be a whole number ≥ 1');
  return { stage, waitMin, maxAttempts, args };
}

// `node run.mjs <stage> …args` with the terminal attached; resolves its exit code (null when killed
// by a signal).
export function spawnStage(stage, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RUN_SCRIPT, stage, ...args], { stdio: 'inherit' });
    child.on('error', () => resolve(null));
    child.on('exit', (code) => resolve(code));
  });
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// The loop. Returns { code, attempts }: code 0 when the stage finished, the stage's own code when it
// stopped for another reason, INFRA_EXIT_CODE when the attempts ran out.
// deps: spawn(stage, args) → exit code, sleep(ms), log, now() (Date, for the log).
export async function runUntilDone({ stage, args = [], waitMin = DEFAULT_WAIT_MIN, maxAttempts = DEFAULT_MAX_ATTEMPTS }, { spawn: run = spawnStage, sleep = sleepMs, log = console.log, now = () => new Date() } = {}) {
  for (let attempt = 1; ; attempt++) {
    log(`[run-until-done ${now().toISOString()}] ${stage}: attempt ${attempt} of ${maxAttempts}: node run.mjs ${[stage, ...args].join(' ')}`);
    const code = await run(stage, args);
    if (code === 0) { log(`[run-until-done ${now().toISOString()}] ${stage}: done after ${attempt} attempt(s)`); return { code: 0, attempts: attempt }; }
    if (code !== INFRA_EXIT_CODE) { log(`[run-until-done ${now().toISOString()}] ${stage}: exited with ${code === null ? 'a signal' : `code ${code}`} (not a limit or an outage): stopping`); return { code: code ?? 1, attempts: attempt }; }
    if (attempt >= maxAttempts) { log(`[run-until-done ${now().toISOString()}] ${stage}: still stopped by a limit or an outage after ${attempt} attempt(s): giving up`); return { code: INFRA_EXIT_CODE, attempts: attempt }; }
    log(`[run-until-done ${now().toISOString()}] ${stage}: stopped by a limit or an outage (exit ${INFRA_EXIT_CODE}); waiting ${waitMin} min before attempt ${attempt + 1}`);
    await sleep(waitMin * 60_000);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let parsed;
  try { parsed = parseUntilDoneArgs(process.argv.slice(2)); } catch (e) { console.error(`${USAGE}\n${e.message}`); process.exit(2); }
  const { code } = await runUntilDone(parsed);
  process.exitCode = code;
}
