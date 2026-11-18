#!/usr/bin/env node
// Reads an .xlsx file and prints its sheets as JSON: rows of strings plus merged ranges.
// Zero dependencies (own zip + XML scan). Usage: node xlsx-to-json.mjs <file> [--list | --sheet <name>]
// --list prints only each sheet's name and row count. The output is compact, one row per line, so a
// large workbook is read a sheet at a time instead of overflowing the caller's output limit.
import fs from "node:fs";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

function fail(msg) {
  throw new Error(msg);
}

function readZip(buf) {
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) {
    if (buf.length >= 4 && buf.readUInt32BE(0) === 0xd0cf11e0) {
      fail("old .xls or password-protected file; save it as .xlsx first");
    }
    fail("not an xlsx file (expected a zip archive)");
  }
  let eocd = -1;
  for (let i = Math.max(0, buf.length - 22); i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail("not an xlsx file (zip directory not found)");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail("not an xlsx file (corrupt zip directory)");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, { method, csize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
    const data = buf.subarray(start, start + e.csize);
    if (e.method === 0) return data.toString("utf8");
    if (e.method === 8) return zlib.inflateRawSync(data).toString("utf8");
    return fail("unsupported zip compression");
  };
}

function decode(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, e) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return String.fromCodePoint(cp);
    }
    return { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[e];
  });
}

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = decode(m[2]);
  return out;
}

function texts(xml) {
  let out = "";
  xml = xml.replace(/<rPh(?:\s[^>]*)?>[\s\S]*?<\/rPh>/g, "");
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)) out += decode(m[1] ?? "");
  return out;
}

function colIndex(ref) {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "";
  let n = 0;
  for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

function parseSheet(xml, shared) {
  const rows = [];
  let nextRow = 0;
  for (const rm of xml.matchAll(/<row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttr = attrs(rm[1] ?? "").r;
    const r = rAttr ? parseInt(rAttr, 10) - 1 : nextRow;
    nextRow = r + 1;
    const row = [];
    let nextCol = 0;
    for (const cm of (rm[2] ?? "").matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = attrs(cm[1] ?? "");
      const col = a.r ? colIndex(a.r) : nextCol;
      nextCol = col + 1;
      const body = cm[2] ?? "";
      const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let text = "";
      if (a.t === "inlineStr") text = texts(body);
      else if (v !== undefined) {
        const val = decode(v);
        if (a.t === "s") text = shared[parseInt(val, 10)] ?? "";
        else if (a.t === "b") text = val === "1" ? "TRUE" : "FALSE";
        else text = val;
      }
      while (row.length < col) row.push("");
      row[col] = text;
    }
    while (row.length && row[row.length - 1] === "") row.pop();
    while (rows.length < r) rows.push([]);
    rows[r] = row;
  }
  return rows;
}

export function readXlsx(buf) {
  const read = readZip(buf);
  const wb = read("xl/workbook.xml");
  const rels = read("xl/_rels/workbook.xml.rels");
  if (wb === null || rels === null) fail("not an xlsx file (no workbook found)");
  const targets = {};
  for (const m of rels.matchAll(/<Relationship\s[^>]*>/g)) {
    const a = attrs(m[0]);
    if (a.Id && a.Target) targets[a.Id] = a.Target.startsWith("/") ? a.Target.slice(1) : `xl/${a.Target}`;
  }
  const ss = read("xl/sharedStrings.xml");
  const shared = ss === null ? [] : [...ss.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\s*\/>/g)].map((m) => texts(m[1] ?? ""));
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\s[^>]*>/g)) {
    const a = attrs(m[0]);
    const target = targets[a["r:id"]];
    const xml = target ? read(target) : null;
    if (xml === null) fail(`sheet "${a.name}" is missing from the file`);
    const merges = [...xml.matchAll(/<mergeCell\s[^>]*>/g)].map((x) => attrs(x[0]).ref).filter(Boolean);
    sheets.push({ name: a.name, rows: parseSheet(xml, shared), merges });
  }
  return { sheets };
}

// Valid JSON with one line per row (and per sheet header), no indentation.
export function formatSheets({ sheets }) {
  const sheet = ({ rows, ...head }) => {
    const open = `${JSON.stringify(head).slice(0, -1)},"rows":[`;
    return rows.length ? `${open}\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}` : `${open}]}`;
  };
  return `{"sheets":[\n${sheets.map(sheet).join(",\n")}\n]}\n`;
}

function main(argv) {
  const args = argv.slice(2);
  let file = null;
  let sheetName = null;
  let list = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--list") list = true;
    else if (args[i] === "--sheet") {
      sheetName = args[++i];
      if (sheetName === undefined) fail("--sheet needs a sheet name");
    }
    else file ??= args[i];
  }
  if (!file) fail("usage: xlsx-to-json.mjs <file> [--list | --sheet <name>]");
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (e) {
    fail(`cannot read ${file}: ${e.code ?? e.message}`);
  }
  const result = readXlsx(buf);
  if (list) {
    const names = result.sheets.map((s) => JSON.stringify({ name: s.name, rowCount: s.rows.length }));
    process.stdout.write(`{"sheets":[\n${names.join(",\n")}\n]}\n`);
    return;
  }
  if (sheetName !== null) {
    const hit = result.sheets.filter((s) => s.name === sheetName);
    if (!hit.length) fail(`no sheet named "${sheetName}"; sheets: ${result.sheets.map((s) => s.name).join(", ")}`);
    result.sheets = hit;
  }
  process.stdout.write(formatSheets(result));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  try {
    main(process.argv);
  } catch (e) {
    process.stderr.write(`xlsx-to-json: ${String(e.message).split("\n")[0]}\n`);
    process.exit(1);
  }
}
