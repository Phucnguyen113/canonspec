// Dev-time only: regenerates shop-spec.xlsx with SheetJS. Tests and evals never run this.
// Run: node canonspec/evals/repos/adopt/make-shop-spec.mjs
// The file differs from the sample app's code on purpose (scenario 24): Profile says display name
// max 50 (code: 30) and lists an "Avatar" the code lacks; Returns is a screen with no code; the
// Common spec has the cart quantity range the Cart stepper already uses.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const XLSX = require(path.resolve(here, "../../../../../web/node_modules/xlsx"));

const sheets = [
  ["Screen_List", [
    ["No", "Screen", "Description"],
    [1, "Cart", "Lines, quantity, coupon, checkout button"],
    [2, "Order history", "Past orders, newest first"],
    [3, "Profile", "Display name and avatar"],
    [4, "Checkout", "Address and payment, place order"],
    [5, "Returns", "Customer requests a return for a delivered order"],
  ]],
  ["Profile", [
    ["Item", "Type", "Required", "Max", "Logic"],
    ["Display name", "Textbox", "Yes", 50, "Shown in the header and on reviews"],
    ["Avatar", "Image", "No", "", "Square image, shown next to the name"],
    ["Save", "Button", "", "", "Saves the profile"],
  ]],
  ["Returns", [
    ["Item", "Type", "Required", "Logic"],
    ["Order", "Dropdown", "Yes", "Only delivered orders"],
    ["Reason", "Textbox", "Yes", "Why the customer returns it"],
    ["Request return", "Button", "", "Sends the request to staff"],
  ]],
  ["Common spec", [
    ["Rule", "Description"],
    ["C-01", "Quantity is between 1 and 99"],
  ]],
];

const wb = XLSX.utils.book_new();
for (const [name, rows] of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
XLSX.writeFile(wb, path.join(here, "shop-spec.xlsx"));
