#!/usr/bin/env node
// CL (QA checklist) files and command line. Run from the repository root; prints one JSON object on stdout.
import fsReal from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRepoConfig } from '../../canonspec-setup/scripts/config.mjs';
import {
  FIELDS, HEADERS, parseCsv, toCsv, columnsFromHeader, mergeChecklist, setResult, summarize,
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

export function readChecklist(file, { map } = {}) {
  const table = parseCsv(fsReal.readFileSync(file, 'utf8'));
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
  return { columns, rows };
}

export function writeChecklist(file, rows, { columns, fs = fsReal }) {
  const table = [columns.map((c) => c.header)];
  for (const r of rows) {
    table.push(columns.map((c, i) => (c.field ? (r.fields[c.field] ?? '') : (r.extra?.[i] ?? ''))));
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, toCsv(table));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    if (LOCK_CODES.includes(e.code)) throw new Error(`${file} is locked; close it in Excel (or wherever it is open) and run again`);
    throw e;
  }
}

function readJsonIfExists(file) {
  try { return JSON.parse(fsReal.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

function templateInfo(qaDir) {
  const tFile = path.join(qaDir, 'template.csv');
  const map = readJsonIfExists(path.join(qaDir, 'template-map.json'));
  let header = null;
  try { header = parseCsv(fsReal.readFileSync(tFile, 'utf8'))[0] ?? null; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return { header, map };
}

const withVersionCols = (columns) => {
  const out = [...columns];
  for (const f of ['ac', 'acVersion']) if (!out.some((c) => c.field === f)) out.push({ header: HEADERS.en[f], field: f });
  return out;
};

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
    return out({ template: header, fields: FIELDS, map });
  }
  if (!['export', 'set-result', 'summary'].includes(cmd)) throw new Error(`unknown command: ${cmd ?? ''}`);
  checkScreen(a.screen);
  const file = checklistPath(repo, a.screen, qaRel);
  const exists = fsReal.existsSync(file);
  const map = readJsonIfExists(path.join(qaDir, 'template-map.json'));

  if (cmd === 'summary') {
    if (!exists) throw new Error(`no checklist for ${a.screen} yet (${file})`);
    return out({ ...summarize(readChecklist(file, { map }).rows), file });
  }
  if (cmd === 'set-result') {
    if (!a['ac-code'] || !a.result) throw new Error('set-result needs --ac-code and --result');
    if (!exists) throw new Error(`no checklist for ${a.screen} yet (${file})`);
    const { columns, rows } = readChecklist(file, { map });
    const patch = { result: a.result, date: a.date ?? today() };
    if (a.note !== undefined) patch.note = a.note;
    if (a.evidence !== undefined) patch.evidence = a.evidence;
    if (a.by !== undefined) patch.testedBy = a.by;
    if (a.env !== undefined) patch.environment = a.env;
    writeChecklist(file, setResult(rows, a['ac-code'], patch), { columns });
    return out({ file, ac: a['ac-code'], result: a.result });
  }

  // export
  if (!a.ac) throw new Error('export needs --ac <file|->');
  const lang = a.lang ?? 'en';
  if (!HEADERS[lang]) throw new Error(`--lang must be one of ${Object.keys(HEADERS).join(', ')}`);
  const raw = a.ac === '-' ? fsReal.readFileSync(0, 'utf8') : fsReal.readFileSync(a.ac, 'utf8');
  const parsed = JSON.parse(raw);
  const items = Array.isArray(parsed) ? parsed : parsed.items;
  if (!Array.isArray(items)) throw new Error('--ac must be a list of acceptance criteria or an object with .items');

  let columns;
  let existing = [];
  if (exists) {
    const r = readChecklist(file, { map });
    columns = r.columns;
    existing = r.rows;
  } else {
    const { header, map: tMap } = templateInfo(qaDir);
    if (header) {
      if (!tMap) throw new Error('template.csv has no template-map.json yet; map its columns first');
      columns = columnsFromHeader(header, tMap);
    } else columns = FIELDS.map((f) => ({ header: HEADERS[lang][f], field: f }));
  }
  columns = withVersionCols(columns);
  const { rows, counts, warnings } = mergeChecklist(existing, items);
  writeChecklist(file, rows, { columns });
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
