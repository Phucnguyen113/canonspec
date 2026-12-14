// Dev-time only: regenerates template.xlsx with SheetJS. Tests never run this.
// Run: node canonspec/tests/fixtures/xlsx/make-fixtures.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const XLSX = require(path.resolve(here, "../../../../../web/node_modules/xlsx"));

const profile = {
  rows: [
    ["ID", "Name", "Validation", "", "Logic"],
    ["", "", "Required", "Max", ""],
    ["P-01", "Display name", "Yes", 30, "Show the name"],
    ["P-02", "Email", "Yes", 120, "Show the email"],
  ],
  merges: ["A1:A2", "B1:B2", "C1:D1", "E1:E2"],
};
const common = {
  rows: [
    ["Rule", "Description"],
    ["C-01", "Dates use ISO format"],
  ],
  merges: [],
};

const wb = XLSX.utils.book_new();
for (const [name, s] of [["Profile", profile], ["Common spec", common]]) {
  const ws = XLSX.utils.aoa_to_sheet(s.rows);
  if (s.merges.length) ws["!merges"] = s.merges.map((m) => XLSX.utils.decode_range(m));
  XLSX.utils.book_append_sheet(wb, ws, name);
}
XLSX.writeFile(wb, path.join(here, "template.xlsx"));
