#!/usr/bin/env node
// CL (QA checklist) files and command line. Run from the repository root; prints one JSON object on stdout.
// Legacy: the CSV checklist (CL) of the pre-2026-11-25 qa-checklist / qa-run skills. The kit no
// longer ships it (the team's own checklist, through `canonspec checklist`, replaced it); it stays
// here only for the legacy eval scenarios 28–29f and their tests.
import fsReal from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRepoConfig } from '../../../../plugins/canonspec/skills/setup/scripts/config.mjs';
import {
  FIELDS, HEADERS, parseCsv, csvSeparator, toCsv, columnsFromHeader, mergeChecklist, setResult, summarize, canonicalViewpoint,
} from './checklist-core.mjs';

const SCREEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const LOCK_CODES = ['EBUSY', 'EPERM', 'EACCES'];

export function checklistPath(repoDir, screenCode, qaDir = 'qa') {
  checkScreen(screenCode);
  return path.join(repoDir, qaDir, screenCode, 'checklist.csv');
}

function checkScreen(code) {
  if (typeof code !== 'string' || !SCREEN_RE.test(code) || code === '.' || code === '..') {
    throw new Error(`invalid screen code "${code}"`);
  }
}

// sep: the separator the file was read with, so a write keeps it.
export function readChecklist(file, { map } = {}) {
  const text = fsReal.readFileSync(file, 'utf8');
  const table = parseCsv(text);
  const header = table[0] ?? [];
  // Use the map only when this CL was made from the template (its header holds a mapped column).
  const useMap = map && header.some((h) => Object.hasOwn(map, h));
  const columns = columnsFromHeader(header, useMap ? map : undefined);
  const rows = [];
  for (const cells of table.slice(1)) {
    if (cells.every((c) => c.trim() === '')) continue;
    const fields = {};
    const extra = {};
    columns.forEach((col, i) => {
      const v = cells[i] ?? '';
      if (col.field) fields[col.field] = v;
      else extra[i] = v;
    });
    rows.push({ fields, extra });
  }
  return { columns, rows, sep: csvSeparator(text) };
}

export function writeChecklist(file, rows, { columns, sep = ',', fs = fsReal }) {
  const table = [columns.map((c) => c.header)];
  for (const r of rows) {
    table.push(columns.map((c, i) => (c.field ? (r.fields[c.field] ?? '') : (r.extra?.[i] ?? ''))));
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, toCsv(table, sep));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    if (LOCK_CODES.includes(e.code)) throw new Error(`${file} is locked; close it in Excel (or wherever it is open) and run again`);
    throw e;
  }
}

// <qaDir>/template-map.json: template header -> field. null when there is none; a broken one stops
// the script with a message naming the file.
export function readTemplateMap(qaDir) {
  const file = path.join(qaDir, 'template-map.json');
  let text;
  try { text = fsReal.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  let map;
  try { map = JSON.parse(text); } catch (e) { throw new Error(`${file} is not valid JSON (${e.message}); fix it or delete it and map the template again`); }
  if (map === null || typeof map !== 'object' || Array.isArray(map)) throw new Error(`${file} must be one JSON object, template header -> field name`);
  for (const [header, field] of Object.entries(map)) {
    if (!FIELDS.includes(field)) throw new Error(`${file}: "${header}" maps to "${field}", which is not one of the fields (${FIELDS.join(', ')})`);
  }
  return map;
}

function templateInfo(qaDir) {
  const tFile = path.join(qaDir, 'template.csv');
  const map = readTemplateMap(qaDir);
  let header = null;
  try { header = parseCsv(fsReal.readFileSync(tFile, 'utf8'))[0] ?? null; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return { header, map };
}

// The CLs already in the repository: <qaDir>/<screen>/checklist.csv, repo-relative with /, sorted.
export function listChecklists(repoDir, qaRel = 'qa') {
  let entries;
  try { entries = fsReal.readdirSync(path.join(repoDir, qaRel), { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []; throw e; }
  const rel = qaRel.replace(/\\/g, '/');
  return entries
    .filter((e) => e.isDirectory() && fsReal.existsSync(path.join(repoDir, qaRel, e.name, 'checklist.csv')))
    .map((e) => path.posix.join(rel, e.name, 'checklist.csv'))
    .sort();
}

// Re-export needs ac and acVersion; set-result and summary need acStatus, result, evidence, testedBy and environment.
// Any of them missing (a template, a renamed header) is added at the end.
const REQUIRED = ['ac', 'acStatus', 'result', 'evidence', 'testedBy', 'environment', 'acVersion'];
const withRequiredCols = (columns, lang) => {
  const out = [...columns];
  for (const f of REQUIRED) if (!out.some((c) => c.field === f)) out.push({ header: HEADERS[lang][f], field: f });
  return out;
};

const PATCH_OPTIONS = { result: '--result', note: '--note', evidence: '--evidence', testedBy: '--by', environment: '--env', date: '--date' };

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) throw new Error(`unexpected argument: ${k}`);
    const v = argv[i + 1];
    if (v === undefined || (v.startsWith('--') && v !== '-')) throw new Error(`${k} needs a value`);
    a[k.slice(2)] = v;
    i++;
  }
  return a;
}

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export async function main(argv) {
  const [cmd, ...rest] = argv;
  const a = parseArgs(rest);
  const repo = process.cwd();
  const qaRel = readRepoConfig(repo)?.qaDir ?? 'qa';
  const qaDir = path.join(repo, qaRel);
  const out = (o) => console.log(JSON.stringify(o));

  if (cmd === 'template-columns') {
    const { header, map } = templateInfo(qaDir);
    return out({ template: header, fields: FIELDS, map, checklists: listChecklists(repo, qaRel) });
  }
  if (!['export', 'set-result', 'summary'].includes(cmd)) throw new Error(`unknown command: ${cmd ?? ''}`);
  checkScreen(a.screen);
  const file = checklistPath(repo, a.screen, qaRel);
  const exists = fsReal.existsSync(file);
  const map = readTemplateMap(qaDir);

  if (cmd === 'summary') {
    if (!exists) throw new Error(`no checklist for ${a.screen} yet (${file})`);
    return out({ ...summarize(readChecklist(file, { map }).rows), file });
  }
  if (cmd === 'set-result') {
    if (!a['ac-code'] || !a.result) throw new Error('set-result needs --ac-code and --result');
    if (!exists) throw new Error(`no checklist for ${a.screen} yet (${file})`);
    const { columns, rows, sep } = readChecklist(file, { map });
    const patch = { result: a.result, date: a.date ?? today() };
    if (a.note !== undefined) patch.note = a.note;
    if (a.evidence !== undefined) patch.evidence = a.evidence;
    if (a.by !== undefined) patch.testedBy = a.by;
    if (a.env !== undefined) patch.environment = a.env;
    // A value asked for with no column to hold it would be lost: refuse instead of a false success.
    // The default date is the one exception: no Date column, no date.
    for (const [field, opt] of Object.entries(PATCH_OPTIONS)) {
      if (field === 'date' && a.date === undefined) continue;
      if (patch[field] !== undefined && !columns.some((c) => c.field === field)) {
        throw new Error(`${file} has no column for ${HEADERS.en[field]}, so ${opt} would be lost; nothing was written. Re-export the CL (it adds Result, Evidence, Tested by, AC status and Environment), or add or map a ${HEADERS.en[field]} column, or leave ${opt} out`);
      }
    }
    const next = setResult(rows, a['ac-code'], patch);
    writeChecklist(file, next, { columns, sep });
    return out({ file, ac: a['ac-code'], result: next.find((r) => r.fields.ac === a['ac-code']).fields.result });
  }

  // export
  if (!a.ac) throw new Error('export needs --ac <file|->');
  const lang = a.lang ?? 'en';
  if (!HEADERS[lang]) throw new Error(`--lang must be one of ${Object.keys(HEADERS).join(', ')}`);
  const raw = a.ac === '-' ? fsReal.readFileSync(0, 'utf8') : fsReal.readFileSync(a.ac, 'utf8');
  const parsed = JSON.parse(raw);
  const items = Array.isArray(parsed) ? parsed : parsed.items;
  if (!Array.isArray(items)) throw new Error('--ac must be a list of acceptance criteria or an object with .items');

  for (const i of items) canonicalViewpoint(i.viewpoint, i.code); // refuse before reading or writing anything
  let columns;
  let existing = [];
  let sep = ',';
  if (exists) {
    const r = readChecklist(file, { map });
    columns = r.columns;
    existing = r.rows;
    sep = r.sep;
  } else {
    const { header, map: tMap } = templateInfo(qaDir);
    if (header) {
      if (!tMap) throw new Error('template.csv has no template-map.json yet; map its columns first');
      columns = columnsFromHeader(header, tMap);
    } else columns = FIELDS.map((f) => ({ header: HEADERS[lang][f], field: f }));
  }
  // Viewpoint is added to an existing CL or a template only when this export brings viewpoints.
  if (items.some((i) => canonicalViewpoint(i.viewpoint, i.code) !== '') && !columns.some((c) => c.field === 'viewpoint')) {
    columns.push({ header: HEADERS[lang].viewpoint, field: 'viewpoint' });
  }
  columns = withRequiredCols(columns, lang);
  const { rows, counts, warnings } = mergeChecklist(existing, items);
  writeChecklist(file, rows, { columns, sep });
  return out({ file, counts, warnings });
}

function isMain() {
  try {
    return fileURLToPath(import.meta.url) === fsReal.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMain()) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
