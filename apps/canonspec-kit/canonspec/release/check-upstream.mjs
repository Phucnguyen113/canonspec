#!/usr/bin/env node
// Checks a superpowers checkout against what the Canonspec addendum relies on: every
// skill the addendum extends still exists, and every upstream phrase an addendum line
// points at (ANCHORS) is still there. Run weekly against the latest superpowers release
// by .github/workflows/canonspec-kit-upstream.yml.
//
//   node canonspec/release/check-upstream.mjs <superpowers-checkout>
//
// Exit 0 and "ok" when nothing moved; exit 1 with the problems listed otherwise.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGET_SKILLS, loadAddendum } from '../lib/addendum.mjs';

/**
 * Upstream phrases the addendum depends on. `upstream` must appear in
 * skills/<skill>/SKILL.md of superpowers; `addendum` is the text in that skill's
 * addendum section that relies on it. Both match with whitespace collapsed.
 */
export const ANCHORS = [
  {
    skill: 'brainstorming',
    upstream: 'Write the design doc',
    addendum: 'Record the answer in the design doc',
  },
  {
    skill: 'writing-plans',
    upstream: '## Self-Review',
    addendum: "writing-plans' self-review adds two checks",
  },
  {
    skill: 'executing-plans',
    upstream: 'Four things stop you, and only these',
    addendum: 'a stop besides the four stops executing-plans lists',
  },
  {
    skill: 'executing-plans',
    upstream: 'Record every decision in the ledger',
    addendum: 'ledger their answer, not a Ruling',
  },
  {
    skill: 'subagent-driven-development',
    upstream: 'Four things stop you, and only these',
    addendum: 'a stop besides the four stops subagent-driven-development lists',
  },
  {
    skill: 'subagent-driven-development',
    upstream: 'NEEDS_CONTEXT',
    addendum: 'with status NEEDS_CONTEXT',
  },
  {
    skill: 'systematic-debugging',
    upstream: 'Create Failing Test Case',
    addendum: 'before you write the failing test',
  },
  {
    skill: 'requesting-code-review',
    upstream: '`{PLAN_OR_REQUIREMENTS}`',
    addendum: 'into `{PLAN_OR_REQUIREMENTS}`',
  },
  {
    skill: 'finishing-a-development-branch',
    upstream: '## Step 4: Present Options',
    addendum: 'before presenting the options',
  },
  {
    skill: 'finishing-a-development-branch',
    upstream: 'Present the menu',
    addendum: 'It never blocks the menu',
  },
];

const flat = (text) => text.replace(/\s+/g, ' ');
const skillFile = (skill) => join('skills', skill, 'SKILL.md');

/**
 * @param {string} superpowersDir a superpowers checkout (has skills/)
 * @param {{ sections: { skill: string, text: string }[] }} addendum from loadAddendum
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkUpstream(superpowersDir, addendum) {
  const problems = [];
  const present = new Set();
  for (const skill of TARGET_SKILLS) {
    if (existsSync(join(superpowersDir, skillFile(skill)))) present.add(skill);
    else problems.push(`superpowers:${skill} is missing (no ${skillFile(skill)})`);
  }

  for (const anchor of ANCHORS) {
    const section = addendum.sections.find((s) => s.skill === anchor.skill);
    if (!section || !flat(section.text).includes(flat(anchor.addendum))) {
      problems.push(
        `ANCHORS is out of date: the addendum section for ${anchor.skill} no longer says "${anchor.addendum}"; update ANCHORS in canonspec/release/check-upstream.mjs`,
      );
      continue;
    }
    if (!present.has(anchor.skill)) continue;
    const text = readFileSync(join(superpowersDir, skillFile(anchor.skill)), 'utf8');
    if (!flat(text).includes(flat(anchor.upstream))) {
      problems.push(
        `superpowers:${anchor.skill} no longer says "${anchor.upstream}" (${skillFile(anchor.skill)}); the addendum relies on it in "${anchor.addendum}"`,
      );
    }
  }
  return { ok: problems.length === 0, problems };
}

function main(argv) {
  const [dir] = argv;
  if (!dir) {
    process.stderr.write('usage: node canonspec/release/check-upstream.mjs <superpowers-checkout>\n');
    return 2;
  }
  const addendumDir = fileURLToPath(new URL('../../plugins/canonspec-dev/addendum/', import.meta.url));
  const { ok, problems } = checkUpstream(resolve(dir), loadAddendum(addendumDir));
  if (ok) {
    process.stdout.write(
      `ok: ${TARGET_SKILLS.length} target skills and ${ANCHORS.length} anchors found in ${dir}\n`,
    );
    return 0;
  }
  const prefix = process.env.GITHUB_ACTIONS === 'true' ? '::error::' : '- ';
  process.stderr.write(
    `The Canonspec addendum no longer fits superpowers at ${dir}:\n${problems.map((p) => prefix + p).join('\n')}\n`,
  );
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
