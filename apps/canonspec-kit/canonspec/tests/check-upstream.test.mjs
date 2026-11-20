// The weekly upstream check: the addendum leans on the superpowers skills it extends
// (their dirs, and phrases such as executing-plans' four stops). The fixture under
// fixtures/superpowers-v7.0.2 holds trimmed copies of those upstream SKILL.md files
// (superpowers v7.0.2, MIT, see LICENSE.superpowers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ANCHORS, checkUpstream } from '../release/check-upstream.mjs';
import { TARGET_SKILLS, loadAddendum } from '../lib/addendum.mjs';

const fixture = fileURLToPath(new URL('fixtures/superpowers-v7.0.2/', import.meta.url));
const addendum = loadAddendum(fileURLToPath(new URL('../../plugins/canonspec-dev/addendum/', import.meta.url)));
const script = fileURLToPath(new URL('../release/check-upstream.mjs', import.meta.url));

function copyFixture() {
  const dir = join(mkdtempSync(join(tmpdir(), 'canonspec-kit-upstream-')), 'superpowers');
  cpSync(fixture, dir, { recursive: true });
  return dir;
}

test('ANCHORS cover the four phrases the brief names', () => {
  const has = (skill, re) => ANCHORS.some((a) => a.skill === skill && re.test(a.upstream));
  assert.ok(has('executing-plans', /Four things stop you/));
  assert.ok(has('subagent-driven-development', /Four things stop you/));
  assert.ok(has('writing-plans', /Self-Review/));
  assert.ok(has('finishing-a-development-branch', /Present Options/));
  for (const a of ANCHORS) assert.ok(TARGET_SKILLS.includes(a.skill), `${a.skill} is a target skill`);
});

test('checkUpstream ok on a v7.0.2 fixture', () => {
  assert.deepEqual(checkUpstream(fixture, addendum), { ok: true, problems: [] });
});

test('checkUpstream reports a missing skill and a missing anchor', () => {
  const dir = copyFixture();
  rmSync(join(dir, 'skills', 'systematic-debugging'), { recursive: true });
  const plans = join(dir, 'skills', 'executing-plans', 'SKILL.md');
  writeFileSync(plans, readFileSync(plans, 'utf8').replace('Four things stop you', 'Five things stop you'));

  const { ok, problems } = checkUpstream(dir, addendum);
  assert.equal(ok, false);
  assert.equal(problems.length, 2, problems.join('\n'));
  assert.match(problems[0], /systematic-debugging.*missing/);
  assert.match(problems[1], /executing-plans/);
  assert.match(problems[1], /Four things stop you/);
  assert.match(problems[1], /four stops executing-plans lists/, 'names the addendum text that relies on it');
});

test('an anchor matches across line wraps and indentation changes', () => {
  const dir = copyFixture();
  const plans = join(dir, 'skills', 'executing-plans', 'SKILL.md');
  writeFileSync(plans, readFileSync(plans, 'utf8').replace('Four things stop you,', 'Four things\n  stop you,'));
  assert.equal(checkUpstream(dir, addendum).ok, true);
});

test('checkUpstream reports an anchor whose addendum text is gone', () => {
  const edited = {
    ...addendum,
    sections: addendum.sections.map((s) =>
      s.skill === 'writing-plans' ? { ...s, text: s.text.replace("writing-plans' self-review", 'Planning') } : s,
    ),
  };
  const { ok, problems } = checkUpstream(fixture, edited);
  assert.equal(ok, false);
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /ANCHORS/);
  assert.match(problems[0], /writing-plans/);
});

test('the CLI prints ok for the fixture, and the problems with exit 1 otherwise', () => {
  const good = spawnSync(process.execPath, [script, fixture], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /^ok\b/);

  const dir = copyFixture();
  rmSync(join(dir, 'skills', 'brainstorming'), { recursive: true });
  const bad = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /brainstorming.*missing/);

  const none = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /usage/i);
});
