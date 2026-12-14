// Fixes for bugs found in the 2026-11-14 kit trials, as patches on a built dist. Arms: base, fix.
import { skillFile } from '../../../lib/layout.mjs';

export const FIXES = [
  { // Bug 1: "ok, but X" treated as a plain yes (booking T5)
    file: skillFile('spec-authoring'),
    anchor: 'Write nothing to Canonspec before their yes.\n',
    insert: `
A yes with changes ("ok, but add X") is not yet a yes to write. Work the change into the scope and read back what changed: screens, flows or actors added or removed, and anything you had to decide to make the change. Write after their yes to that. Only a pure wording change or rename is applied without another read-back.
`,
  },
  { // Bug 2: server unreachable at session start while confirmed content is waiting (notes T7-8)
    file: skillFile('spec-driver'),
    anchor: 'Never block work on the spec server. Never write a key value into any file.\n',
    insert: `
Exception: content the developer already confirmed is waiting to be written (they approved a read-back, in this session or an earlier one) → do not just skip it. Say the server is not reachable and what is waiting, then follow "Failures mid-session" steps 3 and 4.
`,
  },
  { // Bug 2b: label the three choices so "b" is unambiguous later
    file: skillFile('spec-driver'),
    anchor: '3. Offer three choices and wait:',
    replace: '3. Offer three choices, labelled (a), (b), (c) exactly as here, and wait:',
  },
  { // Bug 5: accepted drift leaves the item's AC and design stale (inventory T18, T20)
    file: skillFile('spec-drift-guard'),
    anchor: 'Then make the code change. Afterwards, tell the developer what you wrote to Canonspec and where.\n',
    insert: `
The change can make other parts of the screen's spec stale: acceptance criteria that test the old value or behavior, and designs that show it. Read them (\`readScreenSpec\` gives both) and, on a \`draft\` screen, update the criteria with \`writeAC\`; on a locked screen, or for a design, put them in the \`noteDrift\` comment. Then list them for the developer: which AC and designs were updated, and which still show the old behavior.
`,
  },
];

export function applyArm(arm, files) {
  const out = { ...files };
  if (arm !== 'fix') return out;
  for (const f of FIXES) {
    const text = out[f.file];
    if (!text.includes(f.anchor)) throw new Error(`anchor not found in ${f.file}: ${f.anchor.slice(0, 60)}`);
    out[f.file] = f.replace ? text.replace(f.anchor, f.replace) : text.replace(f.anchor, f.anchor + f.insert);
  }
  return out;
}
export const FILES = [...new Set(FIXES.map((f) => f.file))];
