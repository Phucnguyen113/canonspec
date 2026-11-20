import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, "..", "..", "plugins", "canonspec", "skills", "spec-adopt", "scripts", "xlsx-to-json.mjs");
const TEMPLATE = path.join(here, "fixtures", "xlsx", "template.xlsx");
const { readXlsx } = await import(SCRIPT);

// Tiny zip writer for hand-built xlsx parts.
function zip(files, { deflate = true } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(content);
    const data = deflate ? zlib.deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const local = Buffer.concat([lh, nameBuf, data]);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, nameBuf]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length, 8);
  end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function xlsx(sheetXml, { sharedStrings, target = "worksheets/sheet1.xml", deflate = true } = {}) {
  const files = {
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns:r="x"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="t" Target="${target}"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${sheetXml}</sheetData></worksheet>`,
  };
  if (sharedStrings) files["xl/sharedStrings.xml"] = `<sst>${sharedStrings}</sst>`;
  return zip(files, { deflate });
}

const rows0 = (buf) => readXlsx(buf).sheets[0].rows;

test("reads the generated template: sheet names, merged header, data rows", () => {
  const { sheets } = readXlsx(fs.readFileSync(TEMPLATE));
  assert.deepEqual(sheets.map((s) => s.name), ["Profile", "Common spec"]);
  const profile = sheets[0];
  assert.ok(profile.merges.includes("C1:D1"));
  assert.deepEqual(profile.rows[0], ["ID", "Name", "Validation", "", "Logic"]);
  assert.deepEqual(profile.rows[1], ["", "", "Required", "Max"]);
  assert.deepEqual(profile.rows[2], ["P-01", "Display name", "Yes", "30", "Show the name"]);
});

test("rich-text shared strings join their runs", () => {
  const buf = xlsx(`<row r="1"><c r="A1" t="s"><v>0</v></c></row>`, {
    sharedStrings: `<si><r><t>Max </t></r><r><t>30</t></r></si>`,
  });
  assert.deepEqual(rows0(buf), [["Max 30"]]);
});

test("inline strings, numbers, booleans and formula cached values", () => {
  const buf = xlsx(
    `<row r="1"><c r="A1" t="inlineStr"><is><t>hi &amp; bye</t></is></c><c r="B1"><v>30</v></c><c r="C1" t="b"><v>1</v></c><c r="D1"><f>2+3</f><v>5</v></c></row>`,
  );
  assert.deepEqual(rows0(buf), [["hi & bye", "30", "TRUE", "5"]]);
});

test("skipped cells keep their column", () => {
  const buf = xlsx(
    `<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="C1" t="inlineStr"><is><t>c</t></is></c></row>`,
  );
  assert.deepEqual(rows0(buf), [["a", "", "c"]]);
});

test("absolute rels targets resolve", () => {
  const cell = `<row r="1"><c r="A1"><v>7</v></c></row>`;
  const a = rows0(xlsx(cell, { target: "/xl/worksheets/sheet1.xml" }));
  const b = rows0(xlsx(cell, { target: "worksheets/sheet1.xml" }));
  assert.deepEqual(a, b);
  assert.deepEqual(a, [["7"]]);
});

test("stored (uncompressed) entries are read", () => {
  const buf = xlsx(`<row r="1"><c r="A1"><v>9</v></c></row>`, { deflate: false });
  assert.deepEqual(rows0(buf), [["9"]]);
});

test("non-xlsx input fails with one line", () => {
  assert.throws(() => readXlsx(Buffer.from("a,b\n1,2")), /not an xlsx file/);
  const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]);
  assert.throws(() => readXlsx(ole), /old \.xls or password-protected/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xlsx-"));
  const f = path.join(tmp, "old.xls");
  fs.writeFileSync(f, ole);
  const r = spawnSync(process.execPath, [SCRIPT, f], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^xlsx-to-json: /);
  assert.equal(r.stderr.trim().split("\n").length, 1);
});

test("--sheet picks one sheet; an unknown one lists the names", () => {
  const ok = spawnSync(process.execPath, [SCRIPT, TEMPLATE, "--sheet", "Common spec"], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  const out = JSON.parse(ok.stdout);
  assert.deepEqual(out.sheets.map((s) => s.name), ["Common spec"]);
  const bad = spawnSync(process.execPath, [SCRIPT, TEMPLATE, "--sheet", "Nope"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Profile, Common spec/);
});

test("a self-closing row with attributes does not swallow the next row", () => {
  const buf = xlsx(
    `<row r="1"><c r="A1"><v>1</v></c></row><row r="2" ht="15" customHeight="1"/><row r="3"><c r="A3"><v>3</v></c></row><row r="4"><c r="A4"><v>4</v></c></row>`,
  );
  assert.deepEqual(rows0(buf), [["1"], [], ["3"], ["4"]]);
});

test("phonetic runs are not part of the text", () => {
  const buf = xlsx(
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><r><t>東京</t></r><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></is></c></row>`,
    { sharedStrings: `<si><r><t>日本</t></r><rPh sb="0" eb="2"><t>ニホン</t></rPh><phoneticPr fontId="1"/></si>` },
  );
  assert.deepEqual(rows0(buf), [["日本", "東京"]]);
});

test("tiny zip-like input and a bare --sheet give readable errors", () => {
  assert.throws(() => readXlsx(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2])), /not an xlsx file/);
  const r = spawnSync(process.execPath, [SCRIPT, TEMPLATE, "--sheet"], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^xlsx-to-json: --sheet needs/);
});

// Final review: a large workbook printed pretty overflowed the harness's Bash output, and the cut was
// silent. --list prints only names and row counts; the output is compact, one row per line.
test("--list prints each sheet's name and row count, no rows", () => {
  const r = spawnSync(process.execPath, [SCRIPT, TEMPLATE, "--list"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const { sheets } = readXlsx(fs.readFileSync(TEMPLATE));
  assert.deepEqual(out, { sheets: sheets.map((s) => ({ name: s.name, rowCount: s.rows.length })) });
  assert.doesNotMatch(r.stdout, /Display name/);
});

test("output is compact JSON with one row per line", () => {
  const r = spawnSync(process.execPath, [SCRIPT, TEMPLATE], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), readXlsx(fs.readFileSync(TEMPLATE)));
  const lines = r.stdout.trimEnd().split("\n");
  assert.ok(lines.includes('["P-01","Display name","Yes","30","Show the name"],'), r.stdout);
  assert.ok(!r.stdout.includes("\n  "), "no pretty-print indentation");
  const total = readXlsx(fs.readFileSync(TEMPLATE)).sheets.reduce((n, s) => n + s.rows.length, 0);
  assert.ok(lines.length <= total + 3 * 2 + 2, `${lines.length} lines for ${total} rows`);
});
