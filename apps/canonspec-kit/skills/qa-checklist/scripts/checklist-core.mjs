// Pure checklist (CL) logic: CSV, AC versioning, re-export merge. No file IO here.
import { createHash } from 'node:crypto';

export const FIELDS = ['ac', 'target', 'given', 'when', 'then', 'acStatus', 'check', 'result', 'evidence', 'testedBy', 'date', 'environment', 'note', 'acVersion'];

const headerSet = (labels) => Object.fromEntries(FIELDS.map((f, i) => [f, labels[i]]));
export const HEADERS = {
  en: headerSet(['AC', 'Target', 'Given', 'When', 'Then', 'AC status', 'Check', 'Result', 'Evidence', 'Tested by', 'Date', 'Environment', 'Note', 'AC version']),
  vi: headerSet(['AC', 'Đối tượng kiểm', 'Điều kiện', 'Thao tác', 'Kết quả mong đợi', 'Trạng thái AC', 'Cách kiểm', 'Kết quả', 'Bằng chứng', 'Người test', 'Ngày', 'Môi trường', 'Ghi chú', 'Phiên bản AC']),
  ja: headerSet(['AC', '対象', '前提', '操作', '期待結果', 'AC状態', '確認方法', '結果', '証跡', 'テスト担当', '日付', '環境', '備考', 'ACバージョン']),
};

export const RESULTS = ['Not run', 'Pass', 'Fail', 'Blocked', 'Retest'];

const AC_OWNED = ['target', 'given', 'when', 'then', 'acStatus', 'check'];
const SUGGESTED = 'suggested (unconfirmed)';

export function parseCsv(text) {
  let s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  // Pick the separator from the first line, ignoring quoted text.
  let inQ = false, commas = 0, semis = 0;
  for (const ch of s) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && (ch === '\n' || ch === '\r')) break;
    else if (!inQ && ch === ',') commas++;
    else if (!inQ && ch === ';') semis++;
  }
  const sep = semis > commas ? ';' : ',';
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
export function toCsv(rows) {
  return '﻿' + rows.map((r) => r.map((c) => quote(String(c ?? ''))).join(',')).join('\r\n') + '\r\n';
}

export function stripRefs(text) {
  return String(text ?? '').replace(/\[@([^\]]*)\]\(spec:[^)]*\)/g, '$1').replace(/[\r\n\t]+/g, ' ').trim();
}

export function acVersion(ac) {
  const payload = JSON.stringify([ac.given.trim(), ac.when.trim(), ac.then.trim(), ac.targets.map((t) => t.id).sort()]);
  return createHash('sha256').update(payload).digest('hex').slice(0, 8);
}

export function rowFromAc(ac) {
  return {
    ac: ac.code,
    target: ac.targets.map((t) => (t.code ? `${t.name} (${t.code})` : t.name)).join('; '),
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
    if (map) return { header: h, field: null };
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
    if (a.verify === 'manual') counts.manual++;
    const version = acVersion(a);
    const fresh = rowFromAc(a);
    const old = prev.get(a.code);
    if (!old) {
      counts.added++;
      return { fields: { ...fresh, acVersion: version }, extra: {} };
    }
    const oldVersion = fieldOf(old, 'acVersion');
    const base = { ...blankFields(), ...old.fields };
    if (oldVersion === '' || oldVersion === version) {
      counts.kept++;
      const f = { ...base, ac: a.code, acVersion: version };
      for (const k of AC_OWNED) f[k] = fresh[k];
      return { fields: f, extra: old.extra ?? {} };
    }
    const f = { ...base, ...fresh, acVersion: version };
    for (const k of ['evidence', 'testedBy', 'date', 'environment']) f[k] = base[k];
    f.result = base.result; f.note = base.note;
    const oldResult = base.result.trim();
    if (oldResult !== '' && oldResult !== 'Not run') {
      f.result = 'Retest';
      const was = ['was: ' + oldResult + ' ' + base.date].join('').trim();
      f.note = base.note ? `${was} | ${base.note}` : was;
      counts.retest++;
    } else f.result = 'Not run';
    return { fields: f, extra: old.extra ?? {} };
  });

  return { rows: [...active, ...removedRows, ...handRows], counts, warnings };
}

const SETTABLE = ['Not run', 'Pass', 'Fail', 'Blocked'];
export function setResult(rows, acCode, patch) {
  if (!SETTABLE.includes(patch.result)) throw new Error(`Result must be one of ${SETTABLE.join(', ')} (got "${patch.result}")`);
  if (!rows.some((r) => fieldOf(r, 'ac') === acCode)) throw new Error(`No row for ${acCode} in the checklist`);
  let done = false;
  return rows.map((r) => {
    if (done || fieldOf(r, 'ac') !== acCode) return r;
    done = true;
    const fields = { ...r.fields };
    for (const k of ['result', 'note', 'evidence', 'testedBy', 'date', 'environment']) if (patch[k] !== undefined) fields[k] = patch[k];
    return { ...r, fields };
  });
}

export function summarize(rows) {
  const out = { total: rows.length, byResult: {}, fails: [], unconfirmedFails: [], blocked: [] };
  for (const r of rows) {
    const res = fieldOf(r, 'result');
    const code = fieldOf(r, 'ac');
    out.byResult[res] = (out.byResult[res] ?? 0) + 1;
    if (res === 'Fail') {
      const st = fieldOf(r, 'acStatus');
      if (st === SUGGESTED) out.unconfirmedFails.push(code);
      else if (st !== 'removed' && code !== '' && !out.fails.includes(code)) out.fails.push(code);
    }
    if (res === 'Blocked') out.blocked.push(code);
  }
  return out;
}
