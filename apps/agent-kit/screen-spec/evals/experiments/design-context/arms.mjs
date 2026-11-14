// The two candidate changes, applied as text patches to a built dist (prefix already renamed).
// Arms: base (neither), context, rule, both.
export const CONTEXT = `
**Working context.** On the design path (the UI decision chose design), this team works the way product teams with a customer usually do: the spec and the design come first and the customer approves them; developers build to them and QA tests against them. The design is part of the contract. Something users will see (a field, column, section, state, dialog or label) is not done until the design shows it too, and UI that differs from the design comes back from QA as a bug. This is about what users see only: backend logic, data, performance and refactors do not involve the design. A repository that chose code-first has no design contract; do not push designs there.
`;

export const RULE_GROUNDING = `
A screen that already has a design, on the design path, where the change adds or changes something users see that its designs do not show (a field, column, section, state or dialog) → draw that part with **screen-spec-agent:spec-design** (a new design for it) and get it approved before its UI is coded. A change to something the approved design already shows differently is a drift: **screen-spec-agent:spec-drift-guard**.
`;

export const RULE_BRAINSTORMING = `- On the design path, a change that adds something visible to a screen whose designs do not show it → screen-spec-agent:spec-design for that part before its UI is coded (spec-grounding step 7).
`;

function patch(text, anchor, insert, where = 'after') {
  if (!text.includes(anchor)) throw new Error(`anchor not found: ${anchor.slice(0, 60)}`);
  return where === 'after' ? text.replace(anchor, anchor + insert) : text.replace(anchor, insert + anchor);
}

export function applyArm(arm, files) {
  // files: { relPath: text } for the three skills; returns the patched copies.
  const out = { ...files };
  if (arm === 'context' || arm === 'both') {
    const k = 'skills/using-superpowers/SKILL.md';
    out[k] = patch(out[k], 'If it has one, specs live in Screen-spec:\n', CONTEXT.trimStart() + '\n', 'before');
  }
  if (arm === 'rule' || arm === 'both') {
    const g = 'skills/spec-grounding/SKILL.md';
    out[g] = patch(out[g], '## Red flags', RULE_GROUNDING.trimStart() + '\n', 'before');
    const b = 'skills/brainstorming/SKILL.md';
    out[b] = patch(out[b], '- **UI decision.**', RULE_BRAINSTORMING, 'before');
  }
  return out;
}
