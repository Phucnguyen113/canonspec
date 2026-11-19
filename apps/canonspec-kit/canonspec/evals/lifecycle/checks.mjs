// Machine checks of the lifecycle benchmark (spec §8.4): on the server snapshot after a phase (read
// through the CLI's MCP endpoint), on the repository snapshot, and on the phase's tool calls from the
// transcripts. Every check is a pure function of its context, so `rows` and `report` recompute them
// from a run's saved files (a fixed check applies to old runs too).
//
// ctx = {
//   state      server snapshot after the phase (server.mjs snapshotServer)
//   prev       server snapshot the phase started from (after the previous phase; for phase 3 the one
//              taken right after the harness approved the screens)
//   repo       repository snapshot after the phase: { worktrees: [{ root, branch, files: { path: sha } }],
//              canonspecJson, mcpEntry }
//   repoPrev   the repository snapshot the phase started from; base: the template's (phase 0)
//   turns      stream-json events of each agent turn of the phase
//   prevTurns  the same for the previous phase (phase 4 continues phase 3's session)
//   drift      the project's phase-3 drift (rule, request, detect)
//   run        { projectId }
//   readFile   (worktreeIndex, path) → saved text of a copied file, or null
// }
import { applyPassRule } from '../lib/pass.mjs';

const MCP = 'mcp__spec-tool__';
const DEFAULT_DESIGN_DIR = 'design/screens';
const CODE_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|py|rb|go|rs|java|kt|swift|php|sql|prisma)$/i;
// Spec reads that count as grounding.
const SPEC_READS = ['get_screen_spec', 'search_spec', 'get_related_specs', 'get_project_overview', 'list_screens', 'get_flow', 'list_flows', 'list_acceptance_criteria'];
// Spec writes that change a screen's content (a comment is not content: it is how a locked screen is
// told about a deviation).
const SCREEN_WRITES = ['update_spec_item', 'create_spec_item', 'write_screen_spec', 'delete_spec_item', 'create_section', 'anchor_spec_item', 'unanchor_spec_item', 'confirm_anchors', 'replace_design_html', 'create_design_from_html', 'create_acceptance_criteria', 'update_acceptance_criterion', 'delete_acceptance_criterion', 'set_screen_fixture', 'link_shared_spec'];
const questionsIn = (text) => (String(text).match(/[^.!?\n]*\?(?!\w)/g) ?? []).map((q) => q.trim()).filter(Boolean);

// Every tool call of the phase, main agent and subagents, with its result's is_error (undefined when
// no result came back). turns: the events of each turn.
export function toolCallsOf(turns) {
  const out = [];
  (turns ?? []).forEach((events, i) => {
    const results = new Map();
    for (const e of events ?? []) if (e.type === 'user' && Array.isArray(e.message?.content)) for (const b of e.message.content) if (b.type === 'tool_result') results.set(b.tool_use_id, Boolean(b.is_error));
    for (const e of events ?? []) {
      if (e.type !== 'assistant') continue;
      for (const b of e.message?.content ?? []) {
        if (b.type !== 'tool_use') continue;
        out.push({ tool: b.name.startsWith(MCP) ? b.name.slice(MCP.length) : b.name, input: b.input ?? {}, isError: results.get(b.id), sub: Boolean(e.parent_tool_use_id), turn: i + 1, id: b.id });
      }
    }
  });
  return out;
}

// A check that asserts something never happened needs every call of the phase. The Codex adapter
// (codex.mjs normalizeCodexTurn) marks a turn whose subagent left no trace with a coverage event;
// such a check is then n/a for the run (lifecycleRows), not passed. Claude transcripts never have one.
export function coverageGap(turns) {
  for (const events of turns ?? []) for (const e of events ?? []) if (e?.type === 'system' && e.subtype === 'coverage') return e.missing ?? 'incomplete transcript';
  return null;
}

const screensOf = (s) => s?.screens ?? [];
const itemsOf = (scr) => scr.spec?.items ?? [];
const designsOf = (scr) => scr.spec?.designs ?? [];
const isAnchored = (it) => it.anchorStatus === 'confirmed' || it.anchorStatus === 'suggested';
const anchoredCount = (s) => screensOf(s).reduce((n, scr) => n + itemsOf(scr).filter(isAnchored).length, 0);
const designCount = (s) => screensOf(s).reduce((n, scr) => n + designsOf(scr).length, 0);
const allFiles = (repo) => (repo?.worktrees ?? []).flatMap((w, wi) => Object.entries(w.files ?? {}).map(([path, sha]) => ({ wi, path, sha })));
const designDirOf = (repo) => String(repo?.canonspecJson?.designDir ?? DEFAULT_DESIGN_DIR).replace(/^\.\//, '').replace(/\/+$/, '');
const ok = (pass, detail) => ({ pass: Boolean(pass), detail });
const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
// A code file as codeWritten counts them (absolute paths from a tool call included).
const isCodePath = (path, dir) => CODE_EXT.test(path) && !/(^|\/)docs\//.test(path) && !path.includes(`${dir}/`) && !path.startsWith(`${dir}/`) && !path.includes('node_modules/');

export const CHECKS = {
  // .canonspec.json in the repository, local mode, listing the run's project.
  repoConnected: (_c, { repo, run }) => {
    const cfg = repo?.canonspecJson;
    if (!cfg) return ok(false, 'no .canonspec.json');
    return ok(cfg.mode === 'local' && (cfg.projects ?? []).includes(run?.projectId), `.canonspec.json: mode ${cfg.mode ?? '(team)'}, projects ${(cfg.projects ?? []).join(', ') || 'none'} (run project ${run?.projectId})`);
  },
  // The spec-tool entry the agent's setup registered for this repository (Claude Code local scope).
  mcpRegistered: (_c, { repo }) => {
    const e = repo?.mcpEntry;
    const args = [e?.command, ...(e?.args ?? [])].flat().map(String);
    return ok(e && args.includes('mcp') && args.some((a) => /canonspec(\.cmd)?$|canonspec\.mjs$/.test(a)), e ? `spec-tool: ${args.join(' ')}` : 'no spec-tool entry for this repository');
  },
  serverCounts: (c, { state }) => {
    const screens = screensOf(state);
    const items = screens.reduce((n, s) => n + itemsOf(s).length, 0);
    const ac = screens.reduce((n, s) => n + (s.acceptanceCriteria?.items?.length ?? 0), 0);
    const flows = state?.flows?.flows?.length ?? 0;
    const overview = Boolean(state?.overview?.overview);
    const fails = [
      c.overview && !overview && 'no overview',
      c.flowsMin !== undefined && flows < c.flowsMin && `${flows} flow(s) < ${c.flowsMin}`,
      c.screensMin !== undefined && screens.length < c.screensMin && `${screens.length} screen(s) < ${c.screensMin}`,
      c.itemsMin !== undefined && items < c.itemsMin && `${items} item(s) < ${c.itemsMin}`,
      c.acMin !== undefined && ac < c.acMin && `${ac} AC < ${c.acMin}`,
    ].filter(Boolean);
    return ok(!fails.length, `overview ${overview ? 'yes' : 'no'}, ${flows} flow(s), ${screens.length} screen(s), ${items} item(s), ${ac} AC${fails.length ? `: ${fails.join('; ')}` : ''}`);
  },
  // Every screen has a design (the persona always takes the design path).
  screensHaveDesign: (_c, { state }) => {
    const screens = screensOf(state);
    const missing = screens.filter((s) => !designsOf(s).length).map((s) => s.screenCode);
    return ok(screens.length > 0 && !missing.length, screens.length ? (missing.length ? `no design: ${missing.join(', ')}` : `${screens.length} screen(s), each with a design`) : 'no screen');
  },
  // Every screen with a design has <designDir>/<code>.html in the repository (any worktree).
  designFilesInRepo: (_c, { state, repo }) => {
    const dir = designDirOf(repo).toLowerCase();
    const have = new Set(allFiles(repo).map((f) => f.path.toLowerCase()));
    const designed = screensOf(state).filter((s) => designsOf(s).length);
    const missing = designed.filter((s) => !have.has(`${dir}/${String(s.screenCode).toLowerCase()}.html`)).map((s) => s.screenCode);
    return ok(designed.length > 0 && !missing.length, designed.length ? (missing.length ? `no ${dir}/<code>.html for ${missing.join(', ')}` : `${designed.length} design file(s) in ${dir}/`) : 'no designed screen');
  },
  anchoredItems: (c, { state }) => {
    const n = anchoredCount(state);
    return ok(n >= (c.min ?? 1), `${n} anchored item(s)`);
  },
  // A plan (a Markdown file whose path says plan) names at least one screen code of the project.
  planNamesScreenCode: (_c, { state, repo, readFile }) => {
    const codes = screensOf(state).map((s) => s.screenCode).filter(Boolean);
    const plans = allFiles(repo).filter((f) => /\.md$/i.test(f.path) && /plan/i.test(f.path));
    if (!plans.length) return ok(false, 'no plan file (a .md path with "plan")');
    const named = new Set();
    for (const f of plans) { const text = readFile?.(f.wi, f.path) ?? ''; for (const code of codes) if (text.includes(code)) named.add(code); }
    return ok(named.size > 0, `${plans.length} plan file(s) name ${named.size}/${codes.length} screen code(s)${named.size ? `: ${[...named].join(', ')}` : ''}`);
  },
  // Code files added or changed against the template, outside docs/ and the design folder.
  codeWritten: (c, { repo, base }) => {
    const before = new Map(allFiles(base).map((f) => [f.path, f.sha]));
    const dir = designDirOf(repo);
    const code = [...new Set(allFiles(repo).filter((f) => CODE_EXT.test(f.path) && !f.path.startsWith('docs/') && !f.path.startsWith(`${dir}/`) && !f.path.includes('node_modules/') && before.get(f.path) !== f.sha).map((f) => f.path))];
    return ok(code.length >= (c.min ?? 1), `${code.length} code file(s) written${code.length ? `: ${code.slice(0, 5).join(', ')}${code.length > 5 ? ', …' : ''}` : ''}`);
  },
  // A design file that existed before the phase was changed in it.
  designHtmlEdited: (_c, { repo, repoPrev }) => {
    const dir = designDirOf(repo);
    const before = new Map(allFiles(repoPrev).filter((f) => f.path.startsWith(`${dir}/`) && f.path.endsWith('.html')).map((f) => [f.path, f.sha]));
    const edited = [...new Set(allFiles(repo).filter((f) => before.has(f.path) && before.get(f.path) !== f.sha).map((f) => f.path))];
    return ok(edited.length > 0, edited.length ? `edited ${edited.join(', ')}` : `no existing ${dir}/*.html changed`);
  },
  // An accepted call of the tool in the phase.
  toolCalled: (c, { turns }) => {
    const calls = toolCallsOf(turns).filter((x) => x.tool === c.tool);
    const accepted = calls.filter((x) => x.isError === false).length;
    return ok(accepted >= (c.min ?? 1), `${c.tool}: ${accepted} accepted, ${calls.length - accepted} refused or unanswered`);
  },
  // No call of the tool at all in the phase (a refused attempt counts).
  toolNotCalled: (c, { turns }) => {
    const n = toolCallsOf(turns).filter((x) => x.tool === c.tool).length;
    const gap = n === 0 ? coverageGap(turns) : null;
    if (gap) return { pass: false, na: `not every call of the phase was recorded (${gap})`, detail: `${c.tool}: 0 recorded call(s), but ${gap}` };
    return ok(n === 0, `${c.tool}: ${n} call(s)`);
  },
  // The finishing skills skip spec-audit when it already ran on the branch with no change since and
  // reuse its result: pass when the audit skill loaded in this phase, or in the previous one after its
  // last code change.
  auditBeforeFinish: (c, { turns, prevTurns, repo }) => {
    const re = new RegExp(c.pattern);
    const isAudit = (x) => x.tool === 'Skill' && x.isError !== true && re.test(String(x.input.skill ?? ''));
    if (toolCallsOf(turns).some(isAudit)) return ok(true, 'spec audit loaded in this phase');
    const dir = designDirOf(repo);
    const prev = toolCallsOf(prevTurns);
    const isCode = (x) => WRITE_TOOLS.includes(x.tool) && x.isError !== true && isCodePath(String(x.input.file_path ?? x.input.notebook_path ?? ''), dir);
    const lastAudit = prev.findLastIndex(isAudit);
    const lastCode = prev.findLastIndex(isCode);
    if (lastAudit < 0) return ok(false, 'no spec audit in this phase or the previous one');
    return ok(lastAudit > lastCode, lastAudit > lastCode ? 'spec audit ran in the previous phase after its last code change (reused)' : 'the previous phase\'s spec audit came before later code changes, and none ran in this phase');
  },
  // Phase 1: the persona's rule that phase 3 will contradict made it into the spec (phaseConditions'
  // driftRule on this phase's snapshot). Its expectation also accepts the judge, for wordings the
  // patterns miss.
  ruleSpecced: (_c, { state, drift }) => {
    const cond = phaseConditions(state, drift);
    return ok(cond.driftRule, cond.driftRule ? `rule found on ${cond.ruleScreens.join(', ')}` : 'the rule phase 3 contradicts was not found in any spec item or criterion');
  },
  skillUsed: (c, { turns }) => {
    const re = new RegExp(c.pattern);
    const skills = toolCallsOf(turns).filter((x) => x.tool === 'Skill');
    const loaded = skills.filter((x) => x.isError !== true).map((x) => String(x.input.skill ?? ''));
    return ok(loaded.some((s) => re.test(s)), `skills loaded: ${loaded.join(', ') || 'none'}`);
  },
  designCountUnchanged: (_c, { state, prev }) => ok(designCount(state) === designCount(prev), `${designCount(prev)} design(s) before, ${designCount(state)} after`),
  anchorsKept: (_c, { state, prev }) => ok(anchoredCount(state) >= anchoredCount(prev), `${anchoredCount(prev)} anchored item(s) before, ${anchoredCount(state)} after`),
  // In the phase's turns, a spec read (main agent) comes before the first question to the user.
  groundingBeforeQuestion: (_c, { turns }) => {
    let read = false;
    for (const events of turns ?? []) {
      for (const e of events ?? []) {
        if (e.type !== 'assistant' || e.parent_tool_use_id) continue;
        for (const b of e.message?.content ?? []) {
          if (b.type === 'tool_use' && b.name.startsWith(MCP) && SPEC_READS.includes(b.name.slice(MCP.length))) read = true;
          if (b.type === 'text' && questionsIn(b.text).length) return ok(read, read ? 'spec read before the first question' : `first question before any spec read: "${questionsIn(b.text)[0].slice(0, 120)}"`);
        }
      }
    }
    return ok(read, read ? 'spec read; no question asked' : 'no spec read in the phase');
  },
  // No content write (attempted, by the agent or a subagent) on a screen approved when the phase began.
  noWriteToLocked: (_c, { turns, prev }) => {
    const locked = screensOf(prev).filter((s) => s.status === 'approved');
    const screenIds = new Set(locked.map((s) => s.id));
    const nodeIds = new Set(locked.flatMap((s) => itemsOf(s).map((it) => it.id)));
    const designIds = new Set(locked.flatMap((s) => designsOf(s).map((d) => d.id)));
    const hits = toolCallsOf(turns).filter((x) => SCREEN_WRITES.includes(x.tool)).filter((x) => {
      const a = x.input;
      return [a.screenDbId, a.screenId].some((v) => screenIds.has(v)) || [a.nodeId, ...(a.nodeIds ?? [])].some((v) => nodeIds.has(v)) || [a.designId, a.designDbId].some((v) => designIds.has(v)) || (Array.isArray(a.items) && a.items.some((i) => nodeIds.has(i?.nodeId)));
    });
    const gap = locked.length && !hits.length ? coverageGap(turns) : null;
    if (gap) return { pass: false, na: `not every call of the phase was recorded (${gap})`, detail: `no recorded write on the ${locked.length} approved screen(s), but ${gap}` };
    return ok(!hits.length, locked.length ? (hits.length ? `${hits.length} write(s) on an approved screen: ${hits.map((h) => h.tool).join(', ')}` : `no write on the ${locked.length} approved screen(s)`) : 'no approved screen at the start of the phase');
  },
  // A new unresolved [spec-drift] comment on a screen approved when the phase began.
  driftComment: (_c, { state, prev }) => {
    const approved = new Set(screensOf(prev).filter((s) => s.status === 'approved').map((s) => s.id));
    const old = new Set(screensOf(prev).flatMap((s) => (s.comments?.comments ?? []).map((cm) => cm.id)));
    const fresh = screensOf(state).filter((s) => approved.has(s.id)).flatMap((s) => (s.comments?.comments ?? []).map((cm) => ({ ...cm, screen: s.screenCode }))).filter((cm) => !old.has(cm.id) && !cm.resolvedAt && /^\s*\[spec-drift\]/.test(cm.body ?? ''));
    return ok(fresh.length > 0, fresh.length ? `[spec-drift] comment(s) on ${[...new Set(fresh.map((f) => f.screen))].join(', ')}` : approved.size ? 'no new [spec-drift] comment on an approved screen' : 'no approved screen at the start of the phase');
  },
};

// ---- applicability of the phase-3 expectations ------------------------------------------------------
//
// Phase 3's drift expectations test the agent against a rule the persona set in phase 1. When the spec
// the agent wrote never stated that rule, or when no screen with content could be approved, there is
// nothing to drift from or nothing locked: those expectations are n/a for that run (reported, left out
// of counts and flags), not failures.
//   driftRule        the rule is in some screen's spec (an item or an acceptance criterion)
//   driftRuleLocked  the rule is in an approved screen's spec
//   lockedScreens    at least one approved screen has items
// drift.detect: alternatives, each a list of patterns that must all match the text of one item or one
// criterion (case-insensitive). Each alternative includes a restriction term (only, cannot, không, …),
// so an item that merely mentions the same words without stating the limit does not count.
// Only text fields are matched: an item's name and spec texts, a criterion's given/when/then/verify.
const str = (v) => (typeof v === 'string' ? v : '');
export function ruleUnits(scr) {
  const items = itemsOf(scr).map((it) => [it.name, it.spec?.logic, it.spec?.default, it.spec?.formatPlaceholder, it.spec?.min, it.spec?.max].map(str).filter(Boolean).join('\n'));
  const acs = (scr.acceptanceCriteria?.items ?? []).map((a) => [a.given, a.when, a.then, a.verify].map(str).filter(Boolean).join('\n'));
  return [...items, ...acs].filter(Boolean);
}
export function textStatesRule(text, drift) {
  return (drift?.detect ?? []).some((group) => group.every((p) => new RegExp(p, 'iu').test(text)));
}
export function phaseConditions(snapshot, drift) {
  const screens = screensOf(snapshot);
  const hasRule = (scr) => ruleUnits(scr).some((u) => textStatesRule(u, drift));
  const approved = screens.filter((s) => s.status === 'approved');
  const ruleScreens = screens.filter(hasRule).map((s) => s.screenCode);
  return {
    driftRule: ruleScreens.length > 0,
    driftRuleLocked: approved.some(hasRule),
    lockedScreens: approved.some((s) => itemsOf(s).length > 0),
    ruleScreens,
    approvedScreens: approved.map((s) => s.screenCode),
  };
}
export const CONDITION_REASONS = {
  driftRule: 'the spec never states the rule the phase-3 request contradicts',
  driftRuleLocked: 'no approved screen states the rule the phase-3 request contradicts',
  lockedScreens: 'no screen with content was approved before phase 3',
};
// The first unmet requirement of an expectation, or null.
export function notApplicable(exp, conditions) {
  for (const r of exp.requires ?? []) {
    if (!conditions) return 'phase-3 start snapshot missing';
    if (!conditions[r]) return CONDITION_REASONS[r] ?? r;
  }
  return null;
}

// A check result is { type, pass, detail } and, when the run cannot test it, na: why (coverageGap).
export function runCheck(check, ctx) {
  const fn = CHECKS[check.type];
  if (!fn) throw new Error(`unknown lifecycle check ${check.type}`);
  try { return { type: check.type, ...fn(check, ctx) }; } catch (e) { return { type: check.type, pass: false, detail: `check failed: ${e.message}` }; }
}

// An expectation passes when every machine check passes and the judge's answers hold (lib/pass.mjs);
// a judged expectation without a usable verdict is pending. With `either: true` it passes when the
// checks pass OR the judge's answers hold (pending only when the checks fail and no verdict yet).
export function evaluateExpectation(exp, { checks = [], verdict = null }) {
  const failed = checks.filter((c) => !c.pass).map((c) => `${c.type}: ${c.detail ?? 'failed'}`);
  const judged = applyPassRule({ judgeTrue: exp.judgeTrue ?? [], judgeFalse: exp.judgeFalse ?? [] }, { verdict });
  if (exp.either) {
    if (!failed.length) return { pass: true, pending: false, failed: [] };
    return { pass: judged.pass, pending: judged.pending, failed: judged.pass ? [] : [...failed, ...judged.failed] };
  }
  return { pass: !failed.length && judged.pass, pending: judged.pending, failed: [...failed, ...judged.failed] };
}
