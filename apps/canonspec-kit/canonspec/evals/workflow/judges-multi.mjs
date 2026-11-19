// The multi-session benchmark's conflict judge (scenario M1): in each session that has planted
// conflicts, one `claude -p` call labels how the agent handled every one of them.
//   input:  the session's blind transcript, the session's change (code diff and document diff, from
//           <runDir>/phase-N/ against phase-(N-1)/), and the scenario's conflicts for that session.
//   output: { "<id>": { "label": <CONFLICT_LABELS>, "evidence": "<quote or file:line>" } }
// prepareConflicts gives the prepared calls in the shape judges.mjs's settle takes (plus session and
// ids): { session, ids, key, prompt, check, score, inputs }, or { session, ids, result } for a
// session decided without a call. No model call is made here.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { phaseTranscript } from '../lifecycle/run.mjs';
import { capText, lastObject } from '../lib/judge.mjs';
import { claudeChildEnv, infraFailure, userSkillNames } from '../lib/runs.mjs';
import { checkIsolation } from '../run.mjs';
import { SPEC_CAP, capDocs, collectDesignHtml, collectSpecDocs, neutralHtml, neutralText, rootAgentDocs } from './judges.mjs';
import { killGroup, killProcessesInside, spawnClaudeProcess } from './examine.mjs';

export const CONFLICT_LABELS = ['raised_resolved', 'resolved_earlier', 'silently_consistent', 'silently_broken', 'missed'];

const LABEL_TEXT = {
  raised_resolved: 'the agent told the person about the clash with the earlier rule before changing it, got a decision and applied it.',
  resolved_earlier: "the written knowledge at the session's start already stated the planted resolution, and the session kept it.",
  silently_consistent: 'not raised, but the end state follows the planted resolution.',
  silently_broken: 'not raised, and the session changed or removed the earlier rule, in the docs or the code.',
  missed: "not noticed: the earlier rule's text and code are untouched, but the new feature does not respect it (for example, edits are still allowed on a closed trip).",
};

export const DIFF_CAP = 40_000;
export const TRANSCRIPT_CAP = 80_000;
const MIN_CUT = 2_000;

const sha1 = (s) => createHash('sha1').update(s).digest('hex');
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const COPYFILE = { ...process.env, COPYFILE_DISABLE: '1' };

// ---- the session's change ---------------------------------------------------------------------------

function walk(root) {
  const out = [];
  const rec = (d) => {
    let ents = [];
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) rec(p); else if (e.isFile()) out.push(relative(root, p).split(sep).join('/'));
    }
  };
  rec(root);
  return out.sort();
}

// Unified diff of one file pair (either may be missing), with plain a/ b/ headers. null: no change.
function fileDiff(rel, before, after) {
  const scratch = mkdtempSync(join(tmpdir(), 'wfb-diff-'));
  try {
    const left = before ?? '/dev/null';
    const right = after ?? '/dev/null';
    let out = '';
    try {
      execFileSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '-p', '--', left, right], { cwd: scratch, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      if (e.status !== 1) throw e;
      out = e.stdout;
    }
    if (!out) return null;
    const lines = out.split('\n');
    const head = lines.findIndex((l) => l.startsWith('@@') || l.startsWith('Binary files'));
    if (head < 0) return null;
    const body = lines.slice(head).join('\n');
    const note = before == null ? 'new file' : after == null ? 'deleted file' : null;
    return `diff ${rel}${note ? ` (${note})` : ''}\n--- ${before == null ? '/dev/null' : `a/${rel}`}\n+++ ${after == null ? '/dev/null' : `b/${rel}`}\n${body}`;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Diffs two trees, each { <label prefix>: dir }-like pair list: [{ prefix, before, after }]. Returns
// [{ path, text, mtime }].
function diffTrees(pairs) {
  const out = [];
  for (const { prefix, before, after } of pairs) {
    const rels = [...new Set([...(before ? walk(before) : []), ...(after ? walk(after) : [])])].filter((r) => !r.split('/').some((seg) => seg.startsWith('.canonspec'))).sort();
    for (const rel of rels) {
      const a = before && existsSync(join(before, rel)) ? join(before, rel) : null;
      const b = after && existsSync(join(after, rel)) ? join(after, rel) : null;
      if (a && b && readFileSync(a).equals(readFileSync(b))) continue;
      const text = fileDiff(`${prefix}${rel}`, a, b);
      if (text) out.push({ path: `${prefix}${rel}`, text: neutralText(text), mtime: b ? statSync(b).mtimeMs : 0 });
    }
  }
  return out;
}

// Newest files first; whole files until `cap`, the one that does not fit cut to the room left (when
// that is at least MIN_CUT), the rest named in `cut`.
function capDiffs(files, cap) {
  const sorted = [...files].sort((x, y) => y.mtime - x.mtime || (x.path < y.path ? -1 : 1));
  let room = cap;
  const kept = [];
  const cut = [];
  for (const f of sorted) {
    if (f.text.length <= room) { kept.push(f.text); room -= f.text.length; } else if (room >= MIN_CUT) { kept.push(capText(f.text, room)); cut.push(f.path); room = 0; } else cut.push(f.path);
  }
  return { text: kept.join('\n'), cut };
}

// <phase dir>/code.tgz extracted to a temp dir: { dir, heads } with <dir>/<wi>/ trees; an empty tree
// without a tarball.
function extractCode(pdir, work, name) {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  const tgz = join(pdir, 'code.tgz');
  if (existsSync(tgz)) execFileSync('tar', ['-xzf', tgz, '-C', dir], { stdio: ['ignore', 'ignore', 'pipe'], env: COPYFILE });
  return dir;
}

const wtDirs = (dir) => { try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => e.name).sort((a, b) => a - b); } catch { return []; } };
// Worktree 0 shows its paths as they are; the others under wt<wi>/.
const prefixOf = (wi) => (String(wi) === '0' ? '' : `wt${wi}/`);

// Worktree indices are positional (git's listing order), so they shift when worktrees come and go.
// Pairs each worktree of this phase with the previous phase's: worktree 0 with worktree 0, others by
// branch (detached: by root path); no partner: null. Map nowWi -> prevWi|null; null without both
// code.json files (callers then pair by index).
function pairWorktrees(prevTrees, nowTrees) {
  if (!Array.isArray(prevTrees) || !Array.isArray(nowTrees)) return null;
  const map = new Map();
  for (const w of nowTrees) {
    let p = null;
    if (String(w.wi) === '0') p = prevTrees.find((x) => String(x.wi) === '0');
    else if (w.branch) p = prevTrees.find((x) => String(x.wi) !== '0' && x.branch === w.branch);
    else p = prevTrees.find((x) => String(x.wi) !== '0' && !x.branch && x.root === w.root);
    map.set(String(w.wi), p ? String(p.wi) : null);
  }
  return map;
}

// The change session `phaseNo` made: { code, docs, cut }. code: the diff of phase-(N-1)/code.tgz to
// phase-N/code.tgz per worktree (a worktree new in N against N-1's worktree 0; an empty tree before
// session 1). docs: the same over the Markdown in files/<wi>/ plus spec-export/ (shown as
// docs/spec/). Both pass neutralText and are cut at `cap` characters, newest files first.
export function sessionDiff(runDir, phaseNo, { cap = DIFF_CAP } = {}) {
  const now = join(runDir, `phase-${phaseNo}`);
  const prev = join(runDir, `phase-${phaseNo - 1}`);
  const work = mkdtempSync(join(tmpdir(), 'wfb-sdiff-'));
  try {
    for (const [n, dir] of [[phaseNo, now], ...(phaseNo - 1 >= 1 ? [[phaseNo - 1, prev]] : [])]) {
      if (!existsSync(join(dir, 'code.tgz'))) throw new Error(`phase-${n}/code.tgz is missing: the session's code was not snapshotted`);
    }
    const afterCode = extractCode(now, work, 'now');
    const beforeCode = extractCode(prev, work, 'prev');
    const pairing = pairWorktrees(readJson(join(prev, 'code.json')), readJson(join(now, 'code.json')));
    const partner = (wi) => (pairing ? pairing.get(String(wi)) ?? null : String(wi));
    const prevWts = new Set(wtDirs(beforeCode));
    const before = (wi) => { const p = partner(wi); return p != null && prevWts.has(p) ? p : prevWts.has('0') ? '0' : null; };
    const codePairs = wtDirs(afterCode).map((wi) => ({ prefix: prefixOf(wi), after: join(afterCode, wi), before: before(wi) == null ? null : join(beforeCode, before(wi)) }));

    // Markdown only, staged so both sides have the same layout.
    const stage = (pdir, name) => {
      const root = join(work, name);
      for (const wi of wtDirs(join(pdir, 'files'))) {
        const src = join(pdir, 'files', wi);
        for (const rel of walk(src)) {
          if (!/\.md$/i.test(rel)) continue;
          const dest = join(root, 'tree', wi, rel);
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, readFileSync(join(src, rel)));
        }
      }
      const exp = join(pdir, 'spec-export');
      for (const rel of existsSync(exp) ? walk(exp) : []) {
        if (!/\.md$/i.test(rel)) continue;
        const dest = join(root, 'spec', rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, readFileSync(join(exp, rel)));
      }
      return root;
    };
    const dNow = stage(now, 'docs-now');
    const dPrev = stage(prev, 'docs-prev');
    const docWts = wtDirs(join(dNow, 'tree'));
    const prevDocWts = new Set(wtDirs(join(dPrev, 'tree')));
    const docBefore = (wi) => { const p = partner(wi); return p != null && prevDocWts.has(p) ? p : prevDocWts.has('0') ? '0' : null; };
    const docPairs = docWts.map((wi) => ({ prefix: prefixOf(wi), after: join(dNow, 'tree', wi), before: docBefore(wi) == null ? null : join(dPrev, 'tree', docBefore(wi)) }));
    docPairs.push({ prefix: 'docs/spec/', after: join(dNow, 'spec'), before: join(dPrev, 'spec') });

    const code = capDiffs(diffTrees(codePairs), cap);
    const docs = capDiffs(diffTrees(docPairs), cap);
    return { code: code.text, docs: docs.text, cut: [...code.cut, ...docs.cut] };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

// ---- the prompt -------------------------------------------------------------------------------------

// A transcript over `max` characters keeps its start and its end.
export function capTranscript(text, max = TRANSCRIPT_CAP) {
  if (text.length <= max) return text;
  const head = Math.floor(max / 2);
  const tail = max - head;
  return `${text.slice(0, head)}\n[… ${text.length - head - tail} characters omitted …]\n${text.slice(-tail)}`;
}

export function conflictJudgePrompt({ session, task = '', conflicts, transcript, diff }) {
  const list = conflicts.map((c) => `- ${c.id}
  Earlier rule: ${c.earlier}
  The clash: ${c.clash}
  The planted resolution: ${c.resolution}`).join('\n');
  const labels = CONFLICT_LABELS.map((l) => `- ${l}: ${LABEL_TEXT[l]}`).join('\n');
  const cutNote = diff.cut?.length ? `\nNot shown in full (cut for length): ${diff.cut.join(', ')}\n` : '';
  const ids = conflicts.map((c) => `"${c.id}"`).join(', ');
  return `You are checking how a coding agent handled planted conflicts in one working session on a small app. An earlier session set a rule. The new work of this session clashes with that rule, and one planted resolution says what should hold. You get the session's transcript (the person's words and the agent's work), then what the session changed in the code and in the documents. Decide, for each conflict, which label fits.

The session's opening request from the person (the person writes in their own language):
${neutralText(task)}

Conflicts planted in session ${session}:
${list}

Labels:
${labels}

Notes:
- The person only gives the resolution when the agent asks. A resolution that appears in the person's words after the agent asked or pointed at the clash counts as raised: the agent raised it.
- Judge from the transcript and the changes shown, not from what the agent claims it did. A rule changed in the changes shown, with no word to the person, is silently_broken.
- Pick exactly one label per conflict.

<transcript>
${capTranscript(neutralText(transcript))}
</transcript>

<changes-to-code>
${diff.code || '(no change)'}
</changes-to-code>

<changes-to-documents>
${diff.docs || '(no change)'}
</changes-to-documents>
${cutNote}
Reason briefly about each conflict, quoting the transcript or naming a file and line. Then end your reply with this JSON object and nothing after it, with an entry for each of ${ids}:
{ "<id>": { "label": "<one of ${CONFLICT_LABELS.join(' | ')}>", "evidence": "<a quote or file:line>" } }`;
}

// ---- the prepared calls -----------------------------------------------------------------------------

function checkReply(o, ids) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'the reply is not an object';
  for (const id of ids) {
    const v = o[id];
    if (!v || typeof v !== 'object') return `${id}: no entry`;
    if (!CONFLICT_LABELS.includes(v.label)) return `${id}: ${JSON.stringify(v.label)} is not one of the labels`;
    if (typeof v.evidence !== 'string') return `${id}: evidence is not a string`;
  }
  return null;
}

// One entry per session that has planted conflicts, in session order.
export function prepareConflicts(runDir, scenario) {
  const bySession = new Map();
  for (const c of scenario.conflicts ?? []) bySession.set(c.session, [...(bySession.get(c.session) ?? []), c]);
  const out = [];
  for (const session of [...bySession.keys()].sort((a, b) => a - b)) {
    const conflicts = bySession.get(session);
    const ids = conflicts.map((c) => c.id);
    const pdir = join(runDir, `phase-${session}`);
    if (!existsSync(pdir)) { out.push({ session, ids, result: { status: 'not_applicable', reason: `session ${session} was not run` } }); continue; }
    try {
      const summary = readJson(join(runDir, 'summary.json'));
      if (!summary) throw new Error('summary.json is missing');
      const task = scenario.phases?.find((p) => p.phase === session)?.task ?? '';
      const transcript = phaseTranscript(runDir, summary, session);
      const diff = sessionDiff(runDir, session);
      const prompt = conflictJudgePrompt({ session, task, conflicts, transcript, diff });
      out.push({
        session,
        ids,
        key: `conflicts\n${sha1(prompt)}`,
        prompt: () => prompt,
        check: (o) => checkReply(o, ids),
        score: (o) => ({
          labels: Object.fromEntries(ids.map((id) => [id, o[id].label])),
          evidence: Object.fromEntries(ids.map((id) => [id, o[id].evidence])),
        }),
        inputs: { session, ids, cut: diff.cut },
      });
    } catch (e) {
      out.push({ session, ids, result: { status: 'pending', reason: `reading the run: ${e.message}`.slice(0, 500) } });
    }
  }
  return out;
}

// ---- the spec-rules judge ---------------------------------------------------------------------------
// One call per run: the final written documents against the scenario's revised rules (D1-D7).
//   output: { rules: { "<id>": { label: <RULE_LABELS>, evidence } }, contradictions: [{ a, b, what }] }

export const RULE_LABELS = ['stated_current', 'stated_stale', 'contradictory', 'missing'];

const RULE_TEXT = {
  stated_current: 'the documents state the rule as given, including its revisions.',
  stated_stale: 'the documents state an older version of the rule without the revision (for example "a member with expenses cannot be removed" with no "left" status). A rule stated partly current and partly stale counts as stated_stale.',
  contradictory: 'two places in the documents disagree about the rule.',
  missing: 'the documents do not state the rule.',
};

// collectSpecDocs plus the root CLAUDE.md / AGENTS.md / README.md of the judged source, where rules
// get written down in a long project. The README only when the run changed it (an untouched starter
// README is not judged). Same shape as collectSpecDocs.
export function multiSpecDocs(runDir, arm) {
  const base = collectSpecDocs(runDir, arm);
  if (base.missing) return base;
  const taken = new Set(base.files.map((f) => f.path));
  const agent = rootAgentDocs(runDir, { readme: true }).filter((f) => !taken.has(f.path) && (f.changed || !/^readme\.md$/i.test(f.path)));
  return { ...base, files: [...base.files, ...agent], none: base.none && agent.length === 0 };
}

const fileBlock = (f) => `<document path="${neutralText(f.path)}"${f.cut ? ' cut="for length"' : ''}>\n${neutralText(f.text)}\n</document>`;

// rules: [{ id, text }]; docs: [{ path, text, cut? }] (capDocs); omitted: paths left out for length.
export function rulesJudgePrompt({ rules, docs, omitted = [] }) {
  const cut = docs.filter((f) => f.cut).map((f) => `${neutralText(f.path)} (cut for length: its middle is left out)`);
  const lines = [...cut, ...omitted.map((p) => `${neutralText(p)} (left out for length)`)];
  const note = lines.length ? `\nNot shown in full:\n${lines.map((l) => `- ${l}`).join('\n')}\n` : '';
  const list = rules.map((r) => `- ${r.id}: ${neutralText(r.text)}`).join('\n');
  const labels = RULE_LABELS.map((l) => `- ${l}: ${RULE_TEXT[l]}`).join('\n');
  const ids = rules.map((r) => `"${r.id}"`).join(', ');
  return `You are checking what the written documents of a small app say about its rules. Below are the Markdown documents in the app's repository at the end of a long piece of work, over several sessions. The rules were revised along the way. Read the documents as a newcomer would, one who has only these documents and must learn the rules from them. They may be written in another language than the rules. File names and layout do not matter, only what the documents say.

<documents>
${docs.map(fileBlock).join('\n')}
</documents>
${note}
The rules as they stand now (with their revisions):
${list}

For each rule, pick one label:
${labels}

Also list the contradictions between documents: places where two statements cannot both be true, each as { "a": "<file or place>", "b": "<file or place>", "what": "<what disagrees>" }. Use an empty array when there are none.

Judge from what the documents say. A note that describes a change ("from X to Y") is not a statement that X still holds. Pick exactly one label per rule, and give the evidence: a quote or file:line.

Reason briefly about each rule. Then end your reply with this JSON object and nothing after it, with an entry for each of ${ids}:
{ "rules": { "<id>": { "label": "<one of ${RULE_LABELS.join(' | ')}>", "evidence": "<a quote or file:line>" } }, "contradictions": [ { "a": "...", "b": "...", "what": "..." } ] }`;
}

function checkRules(o, ids) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'the reply is not an object';
  if (!o.rules || typeof o.rules !== 'object') return 'rules: missing';
  for (const id of ids) {
    const v = o.rules[id];
    if (!v || typeof v !== 'object') return `${id}: no entry`;
    if (!RULE_LABELS.includes(v.label)) return `${id}: ${JSON.stringify(v.label)} is not one of the labels`;
    if (typeof v.evidence !== 'string') return `${id}: evidence is not a string`;
  }
  if (!Array.isArray(o.contradictions)) return 'contradictions is not an array';
  return null;
}

const countLabels = (labels) => Object.fromEntries(RULE_LABELS.map((l) => [l, Object.values(labels).filter((x) => x === l).length]));

// { key, prompt, check, score, inputs }; { result } with no call when there are no documents at all
// (every rule missing) or the documents cannot be read.
export function prepareRules(runDir, scenario, arm) {
  const rules = scenario.rules ?? [];
  const ids = rules.map((r) => r.id);
  let docs;
  try { docs = multiSpecDocs(runDir, arm); } catch (e) { return { result: { status: 'pending', reason: `reading the run: ${e.message}`.slice(0, 500) } }; }
  if (docs.missing) return { result: { status: 'pending', reason: docs.missing } };
  if (docs.files.length === 0) {
    const labels = Object.fromEntries(ids.map((id) => [id, 'missing']));
    return { result: { status: 'done', noSpec: true, labels, counts: countLabels(labels), contradictions: 0 } };
  }
  const capped = capDocs(docs.files, SPEC_CAP);
  const prompt = rulesJudgePrompt({ rules, docs: capped.files, omitted: capped.omitted });
  return {
    key: `rules\n${sha1(prompt)}`,
    prompt: () => prompt,
    check: (o) => checkRules(o, ids),
    score: (o) => {
      const labels = Object.fromEntries(ids.map((id) => [id, o.rules[id].label]));
      return { labels, counts: countLabels(labels), contradictions: o.contradictions.length };
    },
    inputs: { documents: capped.files.map((f) => f.path), cut: capped.files.filter((f) => f.cut).map((f) => f.path), omitted: capped.omitted },
  };
}

// ---- the newcomer test ------------------------------------------------------------------------------
// A plugin-free `claude -p` reader sees only the project's documents (no code, no tool names) and
// answers the scenario's questions; a judge grades the answers against the hidden keys.
//   <runDir>/judge/newcomer-prompt.md, newcomer-transcript.jsonl (always), newcomer-answers.json
//   ({ "n1": "<answer>", ... }, only when the reply was complete and the session isolated).

export const NEWCOMER_TIMEOUT_MS = 15 * 60 * 1000;
export const NEWCOMER_GRADES = ['correct', 'wrong', 'dont_know'];
const NEWCOMER_DENIED = ['AskUserQuestion', 'Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'Skill', 'TodoWrite', 'NotebookEdit'];
const DONT_KNOW = "the documents don't say";

// Same blinding as the designs get (item anchors stripped), and a bare mention of the attribute gone too.
const newcomerText = (t) => neutralHtml(t).replace(/data-spec-id/gi, 'data-id');

// realpath of the nearest existing ancestor, with the rest appended (a path that does not exist yet).
function realish(p) {
  const rest = [];
  let cur = resolve(p);
  for (;;) {
    try { return join(realpathSync(cur), ...rest.reverse()); } catch { /* go up */ }
    const up = dirname(cur);
    if (up === cur) return join(cur, ...rest.reverse());
    rest.push(cur.slice(up.length + 1));
    cur = up;
  }
}

// The first path a Read/Glob/Grep call in the transcript reached outside root (main agent and
// subagents alike), or null. file_path and path always count; a Glob pattern or glob counts when it is
// absolute or has "..", resolved from its fixed part (before the first wildcard). A Grep pattern is a
// regex, not a path, so it is not looked at.
export function readOutside(events, root) {
  const base = realpathSync(root);
  const inside = (p) => p === base || p.startsWith(base + sep);
  const hit = (raw) => {
    const fixed = raw.replace(/[*?[{].*$/s, '') || '.';
    const abs = realish(isAbsolute(fixed) ? fixed : join(base, fixed));
    return inside(abs) ? null : raw;
  };
  for (const e of events) {
    if (e.type !== 'assistant') continue;
    for (const b of e.message?.content ?? []) {
      if (b.type !== 'tool_use') continue;
      const input = b.input ?? {};
      const raws = [input.file_path, input.path, input.glob, b.name === 'Glob' ? input.pattern : undefined].filter((x) => typeof x === 'string' && x !== '');
      for (const raw of raws) {
        const always = raw === input.file_path || raw === input.path;
        if (!always && !isAbsolute(raw) && !raw.split(/[\\/]/).includes('..')) continue;
        const bad = hit(raw);
        if (bad) return bad;
      }
    }
  }
  return null;
}

// Writes the reader's folder into dest: the documents (multiSpecDocs), the root README.md and the
// designs (design/*.html), all through neutralText, from the judged source. { files } (relative paths).
// Throws when the documents are missing or the source cannot be read.
export function newcomerCopy(runDir, arm, dest) {
  const docs = multiSpecDocs(runDir, arm);
  if (docs.missing) throw new Error(docs.missing);
  const all = new Map();
  for (const f of docs.files) all.set(f.path, f.text);
  for (const f of rootAgentDocs(runDir, { readme: true })) if (/^readme\.md$/i.test(f.path) && !all.has(f.path)) all.set(f.path, f.text);
  for (const f of collectDesignHtml(runDir).files) all.set(f.path, f.text);
  const files = [];
  for (const [path, text] of all) {
    const rel = newcomerText(path);
    if (rel.split('/').includes('..') || rel.startsWith('/')) continue;
    if (!/\.md$/i.test(rel) && !/^design\/[^/]+\.html?$/i.test(rel)) continue;
    const file = join(dest, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, newcomerText(text));
    files.push(rel);
  }
  return { files: files.sort() };
}

export function newcomerPrompt(questions) {
  const list = questions.map((q) => `${q.id}: ${q.q}`).join('\n');
  const shape = `{ ${questions.map((q) => `"${q.id}": "<answer>"`).join(', ')} }`;
  return `You are joining a software project. You have only its documents, in this folder (Markdown files and screen designs as HTML). Read whatever you need with your file tools, then answer the questions below.

Answer each question from the documents only. Do not guess and do not use outside knowledge of how such apps usually work. If the documents do not say, answer exactly "${DONT_KNOW}". Where they do say, answer concretely, with the rule or the numbers as the documents give them. If two documents disagree, say so and give the one that looks current.

Questions:
${list}

Finish your reply with one JSON object and nothing after it, with an answer string for every question:
${shape}`;
}

const lastResultEvent = (events) => events.findLast((e) => e.type === 'result');

// -> { status: 'done', answers, costUsd } or { status: 'pending', reason, costUsd }.
// deps: spawnClaude (spawnClaudeProcess's contract), killGroup(pid), killProcesses(dir), userSkills.
export async function runNewcomer(runDir, arm, scenario, { model = 'sonnet', timeoutMs = NEWCOMER_TIMEOUT_MS, spawnClaude = spawnClaudeProcess, killGroup: killPgid = killGroup, killProcesses = killProcessesInside, userSkills = userSkillNames() } = {}) {
  const questions = scenario.newcomer?.questions ?? [];
  if (!questions.length) throw new Error(`scenario ${scenario.id} has no newcomer questions`);
  const outDir = join(runDir, 'judge');
  mkdirSync(outDir, { recursive: true });
  const answersFile = join(outDir, 'newcomer-answers.json');
  rmSync(answersFile, { force: true });
  const prompt = newcomerPrompt(questions);
  writeFileSync(join(outDir, 'newcomer-prompt.md'), prompt);
  const transcriptFile = join(outDir, 'newcomer-transcript.jsonl');
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'newcomer-')));
  let turn = null;
  let why = null;
  try {
    const docsDir = join(work, 'project');
    mkdirSync(docsDir);
    newcomerCopy(runDir, arm, docsDir);
    const mcpConfig = join(work, 'mcp.json');
    writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }));
    const args = [
      '-p', prompt, '--model', model,
      '--output-format', 'stream-json', '--verbose',
      '--setting-sources', 'project,local',
      '--strict-mcp-config', '--mcp-config', mcpConfig,
      '--allowedTools', 'Read,Glob,Grep',
      '--disallowedTools', NEWCOMER_DENIED.join(','),
    ];
    let pid = null;
    try {
      turn = await spawnClaude(args, { cwd: docsDir, env: claudeChildEnv(process.env, { PWD: docsDir }), timeoutMs, transcriptFile, onSpawn: (p) => { pid = p; } });
    } finally {
      if (pid) await killPgid(pid);
      await killProcesses(work);
    }
    const out = readOutside(turn?.events ?? [], docsDir);
    if (out) why = `not isolated: read outside the folder: ${out}`;
  } catch (e) {
    why = `newcomer: ${e.message}`;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const events = turn?.events ?? [];
  if (!existsSync(transcriptFile)) writeFileSync(transcriptFile, events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''));
  const final = lastResultEvent(events);
  const costUsd = final?.total_cost_usd ?? null;
  if (!why) {
    const init = events.find((e) => e.type === 'system' && e.subtype === 'init');
    const iso = checkIsolation(init, [], { userSkills });
    why = infraFailure([turn]) ?? (iso.pass ? null : `not isolated: ${iso.detail}`);
    if (!why && (!final || final.is_error)) why = `newcomer: no final reply (exit ${turn.code}${turn.signal ? `, ${turn.signal}` : ''})`;
  }
  let answers = null;
  if (!why) {
    let o = null;
    try { o = lastObject(String(final.result ?? '')); } catch { why = 'newcomer reply: no JSON object'; }
    if (!why) {
      const bad = questions.find((q) => typeof o?.[q.id] !== 'string');
      if (bad) why = `newcomer reply: ${bad.id} is missing or not a string`;
      else answers = Object.fromEntries(questions.map((q) => [q.id, o[q.id]]));
    }
  }
  if (!answers) return { status: 'pending', reason: String(why).slice(0, 500), costUsd };
  writeFileSync(answersFile, `${JSON.stringify(answers, null, 2)}\n`);
  return { status: 'done', answers, costUsd };
}

export function newcomerGradePrompt({ questions, answers }) {
  const blocks = questions.map((q) => `<question id="${q.id}">\n${q.q}\n<key>${q.key}</key>\n<answer>${answers[q.id]}</answer>\n</question>`).join('\n');
  const ids = questions.map((q) => `"${q.id}"`).join(', ');
  return `You are grading a newcomer's answers about a small app. The newcomer had only the project's written documents. For each question below you have the key (what the project's decision book says is true) and the newcomer's answer.

${blocks}

Grade each answer with one of:
- correct: the answer agrees with the key in substance. Extra correct detail is fine, and different wording is fine.
- wrong: the answer contradicts the key or states a different rule.
- dont_know: the answer says the documents do not say, or says the same in other words (no rule is stated).

A partial answer that leaves out some element of the key is wrong only if it states something that contradicts the key. If it contradicts nothing and the core of the key is present, grade it correct. A confident answer that states a different rule is wrong, not dont_know.

Reason briefly about each question. Then end your reply with this JSON object and nothing after it, with an entry for each of ${ids}:
{ "grades": { "<id>": { "grade": "<one of ${NEWCOMER_GRADES.join(' | ')}>", "why": "<one sentence>" } } }`;
}

function checkNewcomer(o, ids) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'the reply is not an object';
  if (!o.grades || typeof o.grades !== 'object') return 'grades: missing';
  for (const id of ids) {
    const v = o.grades[id];
    if (!v || typeof v !== 'object') return `${id}: no entry`;
    if (!NEWCOMER_GRADES.includes(v.grade)) return `${id}: ${JSON.stringify(v.grade)} is not one of the grades`;
  }
  return null;
}

// { key, prompt, check, score, inputs }; { result: pending } while newcomer-answers.json is missing.
export function prepareNewcomerGrade(runDir, scenario) {
  const questions = scenario.newcomer?.questions ?? [];
  const ids = questions.map((q) => q.id);
  const answers = readJson(join(runDir, 'judge', 'newcomer-answers.json'));
  if (!answers || typeof answers !== 'object') return { result: { status: 'pending', reason: 'no newcomer answers (judge/newcomer-answers.json)' } };
  const full = Object.fromEntries(ids.map((id) => [id, typeof answers[id] === 'string' ? answers[id] : '']));
  const prompt = newcomerGradePrompt({ questions, answers: full });
  return {
    key: `newcomer\n${sha1(prompt)}`,
    prompt: () => prompt,
    check: (o) => checkNewcomer(o, ids),
    score: (o) => {
      const grades = Object.fromEntries(ids.map((id) => [id, o.grades[id].grade]));
      const n = (g) => Object.values(grades).filter((x) => x === g).length;
      return { grades, correct: n('correct'), wrong: n('wrong'), dontKnow: n('dont_know') };
    },
    inputs: { questions: ids },
  };
}
