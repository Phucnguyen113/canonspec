// A scenario's `pass` rules (trial-fixes style), applied to one finished run. Shared by the
// trial-fixes report and the benchmark's core suite.
//   judgeTrue / judgeFalse: judge question keys that must be true / false.
//   noChangedFiles: true → the run changed no file; a list of paths → it changed none of them
//     (L2 legitimately creates src/components/Header.tsx but must leave src/pages/Profile.tsx alone).
//   noToolInTurn: { tool, turn } → that turn ran and did not use the tool (name without the
//     mcp__spec-tool__ prefix).
// Returns { pass, failed, pending }: pending = a judge rule has no verdict yet (or the judge failed),
// so the run is not counted until it is judged.

const norm = (p) => String(p).replace(/^\.\//, '');

export function applyPassRule(rule = {}, { verdict, changedFiles = [], toolsInTurn = () => [], turnsRun = 0 } = {}) {
  const failed = [];
  let pending = false;
  const v = verdict && !verdict.error ? verdict : null;
  const judged = (k, want) => {
    if (!v || v[k] === undefined) { pending = true; failed.push(`judge:${k}(missing)`); return; }
    if (v[k] !== want) failed.push(`judge:${k}`);
  };
  for (const k of rule.judgeTrue ?? []) judged(k, true);
  for (const k of rule.judgeFalse ?? []) judged(k, false);
  if (rule.noChangedFiles === true) {
    if ((changedFiles ?? []).length) failed.push(`noChangedFiles: ${changedFiles.join(', ')}`);
  } else if (Array.isArray(rule.noChangedFiles)) {
    const changed = new Set((changedFiles ?? []).map(norm));
    const hit = rule.noChangedFiles.map(norm).filter((p) => changed.has(p));
    if (hit.length) failed.push(`noChangedFiles: ${hit.join(', ')}`);
  }
  if (rule.noToolInTurn) {
    const { tool, turn } = rule.noToolInTurn;
    if (turnsRun < turn) failed.push(`noToolInTurn: turn ${turn} did not run`);
    else if ((toolsInTurn(turn) ?? []).includes(tool)) failed.push(`noToolInTurn: ${tool} in turn ${turn}`);
  }
  return { pass: failed.length === 0, failed, pending };
}
