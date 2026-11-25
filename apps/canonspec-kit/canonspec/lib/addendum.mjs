// The Canonspec addendum: the fork's nine skill blocks, kept as files and injected at session
// start next to an untouched superpowers. The fork's routing block (using-superpowers) is split
// between the two plugins: plugins/canonspec/addendum/routing.md (core routing, injected by the
// canonspec plugin) and plugins/canonspec-dev/addendum/routing.md (dev routing, injected with the
// 8 skill blocks by canonspec-dev). The text must equal the fork blocks (commit 0914ea7) except for
// the edits below (DROPPED_LINES, PHRASES, ADDON_CHANGES), the routing as a multiset of lines over
// core and dev; canonspec/tests/addendum.test.mjs enforces it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_SKILLS, pluginOf } from './layout.mjs';

export const TARGET_SKILLS = [
  'brainstorming',
  'writing-plans',
  'executing-plans',
  'subagent-driven-development',
  'systematic-debugging',
  'requesting-code-review',
  'finishing-a-development-branch',
  'verification-before-completion',
];

export const HEADER =
  'This repository has .canonspec.json. The Canonspec plugins (canonspec, canonspec-dev), which the user installed, extend some superpowers skills here. When you use one of the skills named below, its section is part of that skill: follow it as if it were written inside it.';

// The canonspec plugin's part opens with this instead: it extends no superpowers skill.
export const CORE_HEADER =
  "This repository has .canonspec.json. The canonspec plugin, which the user installed, keeps this repository's screen specs in Canonspec.";

// The only edits allowed between a fork block and its addendum text.
// Lines dropped whole: HEADER (or the add-on itself) states them.
const DROPPED_LINES = {
  '*': ['In a repository with .canonspec.json:'],
  'using-superpowers': ['## Canonspec'],
};

// Positional phrases that no longer read right outside their skill file.
const PHRASES = {
  'using-superpowers': [
    // Its antecedent was the dropped "If the repository has no .canonspec.json" line.
    ['If it has one, specs live in Canonspec:', 'Specs live in Canonspec:'],
  ],
  'writing-plans': [['Self-review adds two checks', "writing-plans' self-review adds two checks"]],
  'executing-plans': [
    ['a stop besides the four above', 'a stop besides the four stops executing-plans lists'],
  ],
  'subagent-driven-development': [
    [
      'it is a stop besides the four above',
      'it is a stop besides the four stops subagent-driven-development lists',
    ],
  ],
};

// Where the add-on means to differ from the fork, each change named and explained. dropLines go
// whole; edits replace text (after the plugin-prefix rename) that must appear exactly once in the
// fork block, so normalizeForkBlock throws when the fork text an edit was written against is gone.
export const ADDON_CHANGES = [
  {
    name: 'no-canonspec-guard',
    skill: 'using-superpowers',
    reason:
      'CP2 finding, 2026-11-16: C1 (no .canonspec.json) needs Canonspec unmentioned, but the add-on injects nothing in such a repository, so this guard cannot live in the addendum. The skill descriptions carry it instead: each Canonspec workflow skill is gated on .canonspec.json.',
    dropLines: ['If the repository has no .canonspec.json, ignore this block entirely and do not mention Canonspec.'],
  },
  {
    name: 'ui-decision-timing',
    skill: 'brainstorming',
    reason:
      'CP2 finding, 2026-11-16: L1, the addendum is in context from session start (the fork loads it with brainstorming only), so the UI decision fired at the plan turn instead of the plan being written, although Cart has a design. Ask it in brainstorming, never as a gate on the plan (spec-grounding step 7 asks an open one before that screen\'s first UI code); a screen that has a design is on the design path, so its design gaps take the spec-grounding step 7 path.',
    edits: [
      [
        'Ask it as soon as the screen list is settled.',
        'Ask it during brainstorming, as soon as the screen list is settled; never as a gate on writing the plan (if the plan is requested first, write it and record the UI decision there as open: spec-grounding step 7 asks it before the first UI code for that screen).',
      ],
      [
        'Skip the question when every screen in scope already has a design, or',
        'Skip the question when every screen in scope already has a design (a screen that already has a design is on the design path; a part its design does not show is a design gap for spec-grounding step 7, not this question), or',
      ],
    ],
  },
  {
    name: 'ui-decision-open-in-plan',
    skill: 'writing-plans',
    reason:
      'CP2 finding, 2026-11-16: with ui-decision-timing a plan can be written while the UI decision is open; this gives the open decision an owner, so a screen without a design is never coded without asking (spec-design: the UI decision is theirs, ask it).',
    edits: [
      [
        'so a subagent cannot run them.',
        'so a subagent cannot run them. UI decision still open: the plan says so, and before the first task that codes the UI of a screen without a design puts a "main session" step that asks it (canonspec-dev:spec-grounding step 7), then a design task to run if they choose design.',
      ],
    ],
  },
  {
    name: 'qa-routing',
    skill: 'using-superpowers',
    reason:
      'QA skills, 2026-11-18: qa-checklist and qa-run were added after the fork, so the routing block gains their two bullets (design 2026-11-18-qa-checklist-and-run).',
    edits: [
      [
        '- Before declaring work done → canonspec-dev:spec-audit.',
        '- Before declaring work done → canonspec-dev:spec-audit.\n- A test checklist or test cases for screens → canonspec:qa-checklist.\n- Testing screens in the browser, or recording test results → canonspec:qa-run.',
      ],
    ],
  },
  {
    name: 'route-existing-to-spec-adopt',
    skill: 'using-superpowers',
    reason:
      'Existing-project adoption, 2026-11-18: spec-adopt is new in the add-on, so the routing block points an app or spec document that already exists at it, while spec-authoring stays the route for a feature that is not built yet.',
    edits: [
      [
        '- Before changing how a screen behaves',
        '- Rebuilding the spec of an app or spec document that already exists (not a feature that is not built yet) → canonspec:spec-adopt.\n- Before changing how a screen behaves',
      ],
    ],
  },
  {
    name: 'brainstorming-existing-to-spec-adopt',
    skill: 'brainstorming',
    reason:
      'Existing-project adoption, 2026-11-18: bringing what is already built (or an existing spec document) into Canonspec goes to spec-adopt; a new feature in an existing app still goes to spec-authoring.',
    edits: [
      [
        'hand off to canonspec:spec-authoring before writing anything to Canonspec.',
        'hand off to canonspec:spec-authoring before writing anything to Canonspec; to bring what is already built or an existing spec document into Canonspec, hand off to canonspec:spec-adopt instead.',
      ],
    ],
  },
  {
    name: 'sync-at-branch-finish',
    skill: 'finishing-a-development-branch',
    reason: "canonspec sync, 2026-11-18: the PR carries the spec as of the branch's end",
    edits: [
      [
        'reuse that result.',
        'reuse that result. With "sync": true in .canonspec.json, then run canonspec sync (canonspec:spec-driver, Repository copy) and commit the changed files under .canonspec/spec/ with the branch.',
      ],
    ],
  },
  {
    name: 'images-in-subagent',
    skill: 'using-superpowers',
    reason:
      'Kit step B, 2026-11-19: images read in the main conversation cost the most tokens, so the routing block sends every image look to a fresh subagent that reports in words (design 2026-11-19-kit-delegate-design).',
    edits: [
      [
        '- Screen decisions go to Canonspec, not to design docs.',
        '- Looking at an image (a design preview with images, a design image, a screenshot of the running app or of any page): dispatch a fresh subagent that looks and reports in words what it saw against what you asked it to check. Do not read images in the main conversation. No subagent available → look yourself, once, at the smallest set you need.\n- Screen decisions go to Canonspec, not to design docs.',
      ],
    ],
  },
  {
    name: 'design-drafting-delegated',
    skill: 'subagent-driven-development',
    reason:
      'Kit step B, 2026-11-19: spec-design may hand drafting and pushing a screen to subagents, so design tasks no longer read as never in a subagent; approval and the anchor review stay in the main session; UI is built from the approved HTML file, or the markup `readDesignHtml` gives when that file is not in the repository (design 2026-11-19-kit-delegate-design).',
    edits: [
      [
        "- Design tasks run in the main session with canonspec:spec-design, never in a subagent: they need your human partner's approval.",
        "- Design tasks run in the main session with canonspec:spec-design: they need your human partner's approval. canonspec:spec-design may hand drafting and pushing a screen to subagents of its own; the approval and the anchor review stay in the main session.",
      ],
      [
        '"read the design with `readScreenSpec` before writing UI; match layout, fields, labels, order and states; a difference you cannot avoid is a drift"',
        '"build from the approved HTML file (`design/screens/<screen code>.html` or `designDir`); an HTML design whose file is not in this repository → `readDesignHtml` gives the markup; read the design image (`get_design_image`, its design id from `readScreenSpec`) only when the design has no HTML; match layout, fields, labels, order and states; a difference you cannot avoid is a drift"',
      ],
    ],
  },
  {
    name: 'ui-from-approved-html',
    skill: 'executing-plans',
    reason:
      'Kit step B, 2026-11-19: UI is built from the approved HTML file in the repository (or the markup `readDesignHtml` gives when that file is not there), and a design without HTML is described by a subagent that looks at the image, so the main session reads it only when there is no subagent (design 2026-11-19-kit-delegate-design).',
    edits: [
      [
        "Before coding a screen's UI, read its design (`readScreenSpec` gives the design image; use the approved HTML too if you have it) and build to it:",
        "Before coding a screen's UI, read its design. Build from the approved HTML file in the repository (`design/screens/<screen code>.html` or `designDir`). An HTML design whose file is not in this repository → `readDesignHtml` gives the markup. A screen whose design has no HTML (Figma or an uploaded image) → a subagent looks at the design image (`get_design_image`, its design id from `readScreenSpec`) and describes layout, fields, labels, order and states, and you build from that. No subagent → look at the image yourself, once. Match",
      ],
    ],
  },
  {
    name: 'core-routing-ui-decision',
    skill: 'using-superpowers',
    reason:
      'Plugin split, 2026-11-20: the routing block is split, and the canonspec plugin runs without superpowers, so its routing cannot send the UI decision to brainstorming. The dev line stays as it was in canonspec-dev and owns the UI decision whenever canonspec-dev is loaded; the core routing gains this line, which has the agent ask the UI decision itself when canonspec-dev is not installed (superpowers alone included), so the decision always has an owner (design 2026-11-20-plugin-split §5.5; controller ruling R9).',
    edits: [
      [
        '- New or changed screens with no design → ask the UI decision (brainstorming), then canonspec:spec-design before UI code.',
        '- New or changed screens with no design → ask the UI decision (brainstorming), then canonspec:spec-design before UI code.\n- New or changed screens with no design, when canonspec-dev is not installed → ask the UI decision yourself (a design on Canonspec, or code-first; recommend the design path), then canonspec:spec-design before UI code if they choose design.',
      ],
    ],
  },
];

const SKILL_REF = /superpowers:(spec-[a-z-]+|canonspec-[a-z-]+)/g;
// A fork-era name of a canonspec skill keeps its old name here (ADDON_CHANGES edits are written
// against it); LEGACY_RENAMES maps it to the skill that took over afterwards.
const pluginOfForkSkill = (skill) => (Object.hasOwn(LEGACY_SKILLS, skill) ? 'canonspec' : pluginOf(skill));

// Agent-first rework, 2026-11-25: the canonspec plugin's skills were regrouped by the person's job
// (spec, client-qa, test-cases, test-run, test-results, change-request, setup), and canonspec-dev is
// frozen. Its texts name the old skills; these replacements, applied in order after every other
// edit, point them at the new homes: spec-driver's operations and rules → the spec skill's
// operations.md and reference.md; spec-authoring, spec-adopt and spec-design → the spec skill
// (design.md for designs). Applied to the dev addendum (normalizeForkBlock) and to the dev skills.
export const LEGACY_RENAMES = [
  [/canonspec:spec-driver's `readScreenSpec`/g, "`readScreenSpec` (canonspec:spec's `operations.md`)"],
  [/\(canonspec:spec-driver, Repository copy\)/g, "(canonspec:spec's `reference.md`, \"Repository copy\")"],
  [/(?:canonspec:)?spec-driver's ("[^"]+")/g, "$1 in canonspec:spec's `reference.md`"],
  [/spec-driver's feature detection found `createDesign`/g, '`canonspec tools` lists `create_design_from_html`'],
  [/spec-driver found no `createDesign`/g, '`canonspec tools` lists no `create_design_from_html`'],
  [/hand off to canonspec:spec-adopt instead/g, "hand off to canonspec:spec (its `adopt.md`) instead"],
  [/canonspec:spec-design\b/g, 'canonspec:spec (`design.md`)'],
  [/canonspec:spec-(?:authoring|adopt)\b/g, 'canonspec:spec'],
  [/(?<![\w:-])spec-design\b/g, 'the design steps of canonspec:spec'],
];

/** Point a canonspec-dev text at the skills that replaced the old canonspec ones (LEGACY_RENAMES). */
export function renameLegacy(text) {
  let out = text;
  for (const [from, to] of LEGACY_RENAMES) out = out.replace(from, to);
  return out;
}

/** Apply the allowed edits to a raw fork block (text between the canonspec markers). */
export function normalizeForkBlock(text, skill) {
  const changes = ADDON_CHANGES.filter((c) => c.skill === skill);
  const dropped = new Set([...DROPPED_LINES['*'], ...(DROPPED_LINES[skill] ?? []), ...changes.flatMap((c) => c.dropLines ?? [])]);
  let out = text
    .split('\n')
    .filter((line) => !dropped.has(line))
    .join('\n')
    .replace(SKILL_REF, (_, skill) => `${pluginOfForkSkill(skill)}:${skill}`);
  for (const [from, to] of PHRASES[skill] ?? []) out = out.replaceAll(from, to);
  for (const c of changes) {
    for (const [from, to] of c.edits ?? []) {
      const n = out.split(from).length - 1;
      if (n !== 1) throw new Error(`canonspec addendum: ADDON_CHANGES ${c.name} expects ${JSON.stringify(from)} once in the ${skill} fork block, found ${n}`);
      out = out.replace(from, () => to);
    }
  }
  return renameLegacy(out).trim();
}

// A CRLF checkout reads as LF: the parts must hold no carriage return (see assertPrintable).
const readPart = (dir, name) => readFileSync(join(dir, `${name}.md`), 'utf8').replace(/\r\n/g, '\n').trimEnd();

// hooks/session-start's escape_for_json escapes \ " \n \r \t only, so any other C0 control
// character (and a stray \r, which the hook drops) would make its JSON invalid or change the text.
// The build refuses them.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f]/;
function assertPrintable(text, where) {
  const m = String(text).match(CONTROL);
  if (m) throw new Error(`canonspec addendum: control character U+${m[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')} in ${where}; only \\n and \\t may appear`);
}

/** The core routing block (plugins/canonspec/addendum/routing.md). */
export function loadCoreRouting(dir) {
  return readPart(dir, 'routing');
}

/** canonspec-dev's addendum: its routing block and the 8 skill sections. */
export function loadAddendum(dir) {
  return {
    routing: readPart(dir, 'routing'),
    sections: TARGET_SKILLS.map((skill) => ({ skill, text: readPart(dir, skill) })),
  };
}

const wrapSection = ({ skill, text }) =>
  `<when-using skill="superpowers:${skill}">\n${text}\n</when-using>`;

// The plugin attribute keeps the two plugins' parts apart, so a guard looking for one plugin's
// part does not take the other's for it.
const wrapPluginPart = (plugin, body, i, n) =>
  `<canonspec-addendum plugin="${plugin}" part="${i}/${n}">\n${body}\n</canonspec-addendum>`;
const wrapPart = (body, i, n) => wrapPluginPart('canonspec-dev', body, i, n);

const SEP = '\n\n';

function pack(addendum, maxChars, digits) {
  const label = '9'.repeat(digits);
  const overhead = wrapPart('', label, label).length;
  const fits = (pieces) => pieces.join(SEP).length + overhead <= maxChars;

  const first = [HEADER, addendum.routing];
  if (!fits(first)) {
    throw new Error(
      `canonspec addendum: the header and routing block are over the ${maxChars}-char part budget`,
    );
  }
  const parts = [first];
  for (const section of addendum.sections) {
    const wrapped = wrapSection(section);
    if (!fits([wrapped])) {
      throw new Error(
        `canonspec addendum: the section for ${section.skill} is ${wrapped.length} chars, over the ${maxChars}-char part budget`,
      );
    }
    const current = parts[parts.length - 1];
    if (fits([...current, wrapped])) current.push(wrapped);
    else parts.push([wrapped]);
  }
  return parts;
}

/**
 * Render the addendum as additionalContext strings, each at most maxChars.
 * Part 1 opens with HEADER and the routing block; sections follow in
 * TARGET_SKILLS order and are never split across parts.
 */
export function renderAddendumParts(addendum, { maxChars = 9500 } = {}) {
  assertPrintable(addendum.routing, 'the routing block');
  for (const s of addendum.sections) assertPrintable(s.text, `the section for ${s.skill}`);
  let digits = 1;
  let parts = pack(addendum, maxChars, digits);
  while (String(parts.length).length > digits) {
    digits = String(parts.length).length;
    parts = pack(addendum, maxChars, digits);
  }
  const n = parts.length;
  return parts.map((pieces, i) => wrapPart(pieces.join(SEP), i + 1, n));
}

/**
 * Render the canonspec plugin's core routing as additionalContext strings: one part,
 * CORE_HEADER then the routing, at most maxChars.
 */
export function renderCoreParts(routing, { maxChars = 9500 } = {}) {
  assertPrintable(routing, 'the core routing block');
  const part = wrapPluginPart('canonspec', [CORE_HEADER, routing].join(SEP), 1, 1);
  if (part.length > maxChars) {
    throw new Error(`canonspec addendum: the core header and routing block are ${part.length} chars, over the ${maxChars}-char part budget`);
  }
  return [part];
}
