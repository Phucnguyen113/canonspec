// Pure checklist (CL) logic: CSV, AC versioning, re-export merge. No file IO here.
import { createHash } from 'node:crypto';

export const FIELDS = ['ac', 'target', 'viewpoint', 'given', 'when', 'then', 'acStatus', 'check', 'result', 'evidence', 'testedBy', 'date', 'environment', 'note', 'acVersion'];

const headerSet = (labels) => Object.fromEntries(FIELDS.map((f, i) => [f, labels[i]]));
export const HEADERS = {
  en: headerSet(['AC', 'Target', 'Viewpoint', 'Given', 'When', 'Then', 'AC status', 'Check', 'Result', 'Evidence', 'Tested by', 'Date', 'Environment', 'Note', 'AC version']),
  vi: headerSet(['AC', 'Đối tượng kiểm', 'Góc kiểm tra', 'Điều kiện', 'Thao tác', 'Kết quả mong đợi', 'Trạng thái AC', 'Cách kiểm', 'Kết quả', 'Bằng chứng', 'Người test', 'Ngày', 'Môi trường', 'Ghi chú', 'Phiên bản AC']),
  ja: headerSet(['AC', '対象', '観点', '前提', '操作', '期待結果', 'AC状態', '確認方法', '結果', '証跡', 'テスト担当', '日付', '環境', '備考', 'ACバージョン']),
};

export const VIEWPOINTS = ['display', 'input', 'actions', 'permissions', 'rules', 'ui'];

// An item's viewpoint as given: '' when absent, the canonical word when valid, else throws naming the
// allowed values.
export function canonicalViewpoint(value, code = '') {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === '') return '';
  if (VIEWPOINTS.includes(v)) return v;
  throw new Error(`${code ? code + ': ' : ''}unknown viewpoint "${value}"; use one of ${VIEWPOINTS.join(', ')} (or leave it out)`);
}

export const RESULTS = ['Not run', 'Pass', 'Fail', 'Blocked', 'Retest'];

// A result as people type it ("fail", " PASS ") → the canonical word; a blank cell is Not run;
// any other value → null (an unknown result).
export function canonicalResult(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === '') return 'Not run';
  return RESULTS.find((r) => r.toLowerCase() === v) ?? null;
}

const AC_OWNED = ['target', 'given', 'when', 'then', 'acStatus', 'check'];
const SUGGESTED = 'suggested (unconfirmed)';

// The separator of a CSV text, from its first line, ignoring quoted text: ';' (Excel in many
// locales) or ','.
export function csvSeparator(text) {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let inQ = false, commas = 0, semis = 0;
  for (const ch of s) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && (ch === '\n' || ch === '\r')) break;
    else if (!inQ && ch === ',') commas++;
    else if (!inQ && ch === ';') semis++;
  }
  return semis > commas ? ';' : ',';
}

export function parseCsv(text) {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const sep = csvSeparator(s);
  const rows = [];
  let row = [], cell = '', q = false, any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += ch;
    } else if (ch === '"') { q = true; any = true; }
    else if (ch === sep) { row.push(cell); cell = ''; any = true; }
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = ''; any = false;
    } else { cell += ch; any = true; }
  }
  if (any || cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const quote = (c) => (/[,;"\r\n]/.test(c) || c !== c.trim() ? `"${c.replace(/"/g, '""')}"` : c);
export function toCsv(rows, sep = ',') {
  return '﻿' + rows.map((r) => r.map((c) => quote(String(c ?? ''))).join(sep)).join('\r\n') + '\r\n';
}

export function stripRefs(text) {
  return String(text ?? '').replace(/\[@([^\]]*)\]\(spec:[^)]*\)/g, '$1').replace(/[\r\n\t]+/g, ' ').trim();
}

// "v" + 8 hex: the letter keeps Excel from reading a value like 12345e67 as a number.
export function acVersion(ac) {
  const payload = JSON.stringify([ac.given.trim(), ac.when.trim(), ac.then.trim(), ac.targets.map((t) => t.id).sort()]);
  return 'v' + createHash('sha256').update(payload).digest('hex').slice(0, 8);
}

// An AC version from the file against the current one. A value without the "v" (written before the
// prefix existed) compares by its hex part.
export function sameVersion(stored, current) {
  const s = String(stored ?? '').trim().toLowerCase();
  const c = current.toLowerCase();
  return s === c || (!s.startsWith('v') && s === c.slice(1));
}

export function rowFromAc(ac) {
  return {
    ac: ac.code,
    target: ac.targets.map((t) => (t.code ? `${t.name} (${t.code})` : t.name)).join('; '),
    viewpoint: canonicalViewpoint(ac.viewpoint, ac.code),
    given: stripRefs(ac.given),
    when: stripRefs(ac.when),
    then: stripRefs(ac.then),
    acStatus: ac.status === 'confirmed' ? 'confirmed' : SUGGESTED,
    check: ac.verify,
    result: 'Not run',
    evidence: '',
    testedBy: '',
    date: '',
    environment: '',
    note: '',
    acVersion: '',
  };
}

export function columnsFromHeader(header, map) {
  const lookup = new Map();
  for (const set of Object.values(HEADERS)) for (const [f, h] of Object.entries(set)) lookup.set(h.trim().toLowerCase(), f);
  return header.map((h) => {
    if (map && Object.hasOwn(map, h)) return { header: h, field: map[h] };
    return { header: h, field: lookup.get(h.trim().toLowerCase()) ?? null };
  });
}

const fieldOf = (row, f) => row.fields[f] ?? '';
const blankFields = () => Object.fromEntries(FIELDS.map((f) => [f, '']));

export function mergeChecklist(existing, acItems) {
  const counts = { added: 0, kept: 0, retest: 0, removed: 0, manual: 0 };
  const warnings = [];
  const byCode = new Map(acItems.map((a) => [a.code, a]));

  const prev = new Map();
  const removedRows = [];
  const handRows = [];
  const seen = new Set();
  for (const row of existing) {
    const code = fieldOf(row, 'ac').trim();
    if (!code) { handRows.push(row); continue; }
    if (seen.has(code)) {
      warnings.push(`${code} appears twice; the second row is kept as a hand row`);
      handRows.push(row);
      continue;
    }
    seen.add(code);
    if (byCode.has(code)) prev.set(code, row);
    else {
      counts.removed++;
      removedRows.push({ fields: { ...blankFields(), ...row.fields, acStatus: 'removed' }, extra: row.extra ?? {} });
    }
  }

  // Active ACs grouped by section, first-appearance order, null section last.
  const sections = [];
  const groups = new Map();
  for (const a of acItems) {
    const k = a.section ?? null;
    if (!groups.has(k)) { groups.set(k, []); sections.push(k); }
    groups.get(k).push(a);
  }
  const ordered = [...sections.filter((k) => k !== null), ...sections.filter((k) => k === null)].flatMap((k) => groups.get(k));

  const active = ordered.map((a) => {
    const version = acVersion(a);
    const fresh = rowFromAc(a);
    const old = prev.get(a.code);
    if (!old) {
      counts.added++;
      return { fields: { ...fresh, acVersion: version }, extra: {} };
    }
    const oldVersion = fieldOf(old, 'acVersion');
    const base = { ...blankFields(), ...old.fields };
    if (oldVersion.trim() === '' || sameVersion(oldVersion, version)) {
      counts.kept++;
      const f = { ...base, ac: a.code, acVersion: version, viewpoint: fresh.viewpoint || base.viewpoint };
      for (const k of AC_OWNED) f[k] = fresh[k];
      return { fields: f, extra: old.extra ?? {} };
    }
    const f = { ...base, ...fresh, acVersion: version, viewpoint: fresh.viewpoint || base.viewpoint };
    for (const k of ['evidence', 'testedBy', 'date', 'environment']) f[k] = base[k];
    f.result = base.result; f.note = base.note;
    const oldResult = base.result.trim();
    if (canonicalResult(oldResult) !== 'Not run') {
      f.result = 'Retest';
      const was = ['was: ' + oldResult + ' ' + base.date].join('').trim();
      f.note = base.note ? `${was} | ${base.note}` : was;
      counts.retest++;
    } else f.result = 'Not run';
    return { fields: f, extra: old.extra ?? {} };
  });

  counts.manual = handRows.length;
  return { rows: [...active, ...removedRows, ...handRows], counts, warnings };
}

const SETTABLE = ['Not run', 'Pass', 'Fail', 'Blocked'];
// A new result replaces the row's Note and Evidence: the old ones described the old result.
export function setResult(rows, acCode, patch) {
  const result = String(patch.result ?? '').trim() === '' ? null : canonicalResult(patch.result);
  if (!SETTABLE.includes(result)) throw new Error(`Result must be one of ${SETTABLE.join(', ')} (got "${patch.result}")`);
  if (!rows.some((r) => fieldOf(r, 'ac') === acCode)) throw new Error(`No row for ${acCode} in the checklist`);
  const next = { ...patch, result, note: patch.note ?? '', evidence: patch.evidence ?? '' };
  let done = false;
  return rows.map((r) => {
    if (done || fieldOf(r, 'ac') !== acCode) return r;
    done = true;
    const fields = { ...r.fields };
    for (const k of ['result', 'note', 'evidence', 'testedBy', 'date', 'environment']) if (next[k] !== undefined) fields[k] = next[k];
    return { ...r, fields };
  });
}

// Results are matched trimmed and in any case. A value that is none of RESULTS is counted as typed
// and listed in unknownResults, for the agent to ask about.
export function summarize(rows) {
  const out = { total: rows.length, byResult: {}, fails: [], unconfirmedFails: [], removedFails: [], blocked: [], unknownResults: [] };
  for (const r of rows) {
    const typed = fieldOf(r, 'result').trim();
    const res = canonicalResult(typed);
    const code = fieldOf(r, 'ac').trim();
    const key = res ?? typed;
    out.byResult[key] = (out.byResult[key] ?? 0) + 1;
    if (res === null) out.unknownResults.push({ ac: code, value: typed });
    if (res === 'Fail') {
      const st = fieldOf(r, 'acStatus').trim().toLowerCase();
      if (st === SUGGESTED) out.unconfirmedFails.push(code);
      else if (st === 'removed') out.removedFails.push(code);
      else if (code !== '' && !out.fails.includes(code)) out.fails.push(code);
    }
    if (res === 'Blocked') out.blocked.push(code);
  }
  return out;
}
