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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { phaseTranscript } from '../lifecycle/run.mjs';
import { capText } from '../lib/judge.mjs';
import { neutralText } from './judges.mjs';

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
