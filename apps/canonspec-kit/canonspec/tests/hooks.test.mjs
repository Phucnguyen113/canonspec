// Hooks A (session-start) and B (skill-reminder): bash run on env and stdin
// fixtures. No model call, no harness CLI. Each test copies the scripts into a
// temp plugin dir (path with a space and non-ASCII) next to its own
// addendum-<n>.md fixtures, so the source hooks/ dir stays untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { TARGET_SKILLS, loadAddendum, loadCoreRouting, renderAddendumParts, renderCoreParts } from '../lib/addendum.mjs';

const kitHooks = fileURLToPath(new URL('../../hooks/', import.meta.url));
const devHooks = fileURLToPath(new URL('../../plugins/canonspec-dev/hooks/', import.meta.url));
// The shared scripts live in hooks/, canonspec-dev's own in plugins/canonspec-dev/hooks/; the build puts both in the plugin's hooks/.
const hookSource = (name) => [kitHooks, devHooks].map((d) => join(d, name)).find((f) => existsSync(f));
const addendumDir = fileURLToPath(new URL('../../plugins/canonspec-dev/addendum/', import.meta.url));
const coreAddendumDir = fileURLToPath(new URL('../../plugins/canonspec/addendum/', import.meta.url));
const SCRIPTS = ['session-start', 'skill-reminder'];
const isWindows = process.platform === 'win32';

// On Windows prefer Git Bash over System32's WSL launcher.
const BASH =
  isWindows && existsSync('C:\\Program Files\\Git\\bin\\bash.exe')
    ? 'C:\\Program Files\\Git\\bin\\bash.exe'
    : 'bash';

const tmp = (label) => mkdtempSync(join(tmpdir(), `canonspec-kit-hooks-${label}-`));

function makePlugin(parts = {}) {
  const hooks = join(tmp('plugin'), 'plug in é', 'hooks');
  mkdirSync(hooks, { recursive: true });
  for (const name of SCRIPTS) {
    if (hookSource(name)) copyFileSync(hookSource(name), join(hooks, name));
  }
  for (const [n, text] of Object.entries(parts)) {
    writeFileSync(join(hooks, `addendum-${n}.md`), text);
  }
  return hooks;
}

/** Create files under a fresh temp dir. Keys ending in "/" are dirs. Returns the root. */
function makeTree(entries, label = 'repo') {
  const root = tmp(label);
  for (const [rel, content] of Object.entries(entries)) {
    const path = join(root, rel);
    if (rel.endsWith('/')) mkdirSync(path, { recursive: true });
    else {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, content);
    }
  }
  return root;
}

function baseEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE_|CURSOR_|COPILOT_|MUSE_|CODEX_)/.test(key)) delete env[key];
  }
  return env;
}

function run(hooks, name, args = [], { env = {}, stdin = '', bash = BASH, fullEnv } = {}) {
  const r = spawnSync(bash, [join(hooks, name), ...args], {
    input: stdin,
    encoding: 'utf8',
    env: fullEnv ?? { ...baseEnv(), ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error };
}

const sessionStartInput = (cwd) =>
  JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd });

const skillInput = (skill, cwd) =>
  JSON.stringify({
    session_id: 's1',
    hook_event_name: 'PostToolUse',
    tool_name: 'Skill',
    tool_input: { skill },
    tool_response: { success: true, commandName: skill },
    cwd,
  });

const PART = 'Part one body\nwith two lines';

function assertInjected(r, expected, label) {
  assert.equal(r.status, 0, `${label}: exit status (stderr: ${r.stderr})`);
  assert.deepEqual(
    JSON.parse(r.stdout),
    { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: expected } },
    label,
  );
}

function assertSilent(r, label) {
  assert.equal(r.status, 0, `${label}: exit status (stderr: ${r.stderr})`);
  assert.equal(r.stdout, '', `${label}: stdout`);
}

test('session-start: no .canonspec.json prints nothing', () => {
  const hooks = makePlugin({ 1: PART });
  const repo = makeTree({ '.git/': '', 'src/': '' });
  assertSilent(run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: repo } }), 'env');
  assertSilent(
    run(hooks, 'session-start', ['1'], { stdin: sessionStartInput(join(repo, 'src')) }),
    'stdin cwd',
  );
  // No repo root anywhere above: the walk ends at the filesystem root.
  const loose = makeTree({ 'a/b/': '' }, 'loose');
  assertSilent(
    run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: join(loose, 'a', 'b') } }),
    'no .git',
  );
  // Neither CLAUDE_PROJECT_DIR nor a cwd on stdin.
  assertSilent(run(hooks, 'session-start', ['1'], { stdin: '{}' }), 'no project dir');
});

test('session-start: finds .canonspec.json two levels up', () => {
  const hooks = makePlugin({ 1: PART });
  const repo = makeTree({ '.git/': '', '.canonspec.json': '{}', 'a/b/': '' });
  const deep = join(repo, 'a', 'b');
  assertInjected(
    run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: deep } }),
    PART,
    'env',
  );
  assertInjected(
    run(hooks, 'session-start', ['1'], { stdin: sessionStartInput(deep) }),
    PART,
    'stdin cwd',
  );
  // CLAUDE_PROJECT_DIR wins over stdin cwd.
  const other = makeTree({ '.git/': '' }, 'other');
  assertInjected(
    run(hooks, 'session-start', ['1'], {
      env: { CLAUDE_PROJECT_DIR: deep },
      stdin: sessionStartInput(other),
    }),
    PART,
    'env over stdin',
  );
  assertSilent(
    run(hooks, 'session-start', ['1'], {
      env: { CLAUDE_PROJECT_DIR: other },
      stdin: sessionStartInput(deep),
    }),
    'env over stdin (other way)',
  );
  // .canonspec.json in a directory between the start and the repo root also counts.
  const mid = makeTree({ '.git/': '', 'a/.canonspec.json': '{}', 'a/b/': '' }, 'mid');
  assertInjected(
    run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: join(mid, 'a', 'b') } }),
    PART,
    'between start and root',
  );
  // Trailing slash on the project dir.
  assertInjected(
    run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: `${deep}/` } }),
    PART,
    'trailing slash',
  );
});

test('session-start: stops at nearest .git', () => {
  const hooks = makePlugin({ 1: PART });
  // A worktree or submodule has a .git FILE; a plain nested repo has a .git dir.
  for (const [label, gitEntry, gitContent] of [
    ['.git file', 'outer/inner/.git', 'gitdir: /somewhere/else\n'],
    ['.git dir', 'outer/inner/.git/', ''],
  ]) {
    const root = makeTree({
      'outer/.git/': '',
      'outer/.canonspec.json': '{}',
      [gitEntry]: gitContent,
      'outer/inner/sub/': '',
    });
    const start = join(root, 'outer', 'inner', 'sub');
    assertSilent(
      run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: start } }),
      `${label} (env)`,
    );
    assertSilent(
      run(hooks, 'session-start', ['1'], { stdin: sessionStartInput(start) }),
      `${label} (stdin)`,
    );
  }
  // Control: without the inner .git the walk reaches outer and finds it.
  const root = makeTree({ 'outer/.git/': '', 'outer/.canonspec.json': '{}', 'outer/inner/sub/': '' });
  assertInjected(
    run(hooks, 'session-start', ['1'], {
      env: { CLAUDE_PROJECT_DIR: join(root, 'outer', 'inner', 'sub') },
    }),
    PART,
    'control',
  );
  // .canonspec.json at the repo root itself (where .git is) counts.
  const same = makeTree({ '.git': 'gitdir: /x\n', '.canonspec.json': '{}' }, 'same');
  assertInjected(
    run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: same } }),
    PART,
    'at the root',
  );
});

test('session-start: project dir with spaces and non-ASCII', () => {
  const hooks = makePlugin({ 1: PART });
  const base = makeTree({}, 'Nguyễn Văn A');
  const repo = join(base, 'Nguyễn Văn A', 'my proj ✓');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(repo, 'thư mục con'), { recursive: true });
  writeFileSync(join(repo, '.canonspec.json'), '{}');
  const start = join(repo, 'thư mục con');
  assertInjected(
    run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: start } }),
    PART,
    'env',
  );
  assertInjected(
    run(hooks, 'session-start', ['1'], { stdin: sessionStartInput(start) }),
    PART,
    'stdin cwd',
  );
  if (!isWindows) {
    // Quotes and backslashes are legal in POSIX names; stdin JSON escapes them.
    const odd = join(makeTree({}, 'odd'), 'we"ird \\ dir');
    mkdirSync(join(odd, '.git'), { recursive: true });
    writeFileSync(join(odd, '.canonspec.json'), '{}');
    assertInjected(
      run(hooks, 'session-start', ['1'], { stdin: sessionStartInput(odd) }),
      PART,
      'quote and backslash (stdin)',
    );
    assertInjected(
      run(hooks, 'session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: odd } }),
      PART,
      'quote and backslash (env)',
    );
  }
});

test('session-start: output is valid JSON whose additionalContext equals the part file', () => {
  const tricky =
    'Quotes "x" and \'y\', backslash \\ and \\n literal, tab\there, percent %s %d %%, ' +
    'non-ASCII Nguyễn ✓ 漢字, <when-using skill="superpowers:x">\n\n## Heading\n- item\n';
  const second = '<canonspec-addendum part="2/2">\nsecond part\n</canonspec-addendum>';
  const hooks = makePlugin({ 1: `${tricky}\n\n`, 2: second });
  const repo = makeTree({ '.git/': '', '.canonspec.json': '{}' });
  const env = { CLAUDE_PROJECT_DIR: repo };

  // The hook drops trailing newlines, as upstream's reader does.
  assertInjected(run(hooks, 'session-start', ['1'], { env }), tricky.replace(/\n+$/, ''), 'part 1');
  assertInjected(run(hooks, 'session-start', ['2'], { env }), second, 'part 2');

  // A CRLF checkout of the part file injects the same text.
  writeFileSync(join(hooks, 'addendum-3.md'), second.replaceAll('\n', '\r\n') + '\r\n');
  assertInjected(run(hooks, 'session-start', ['3'], { env }), second, 'CRLF part');

  // Missing part, missing or non-numeric argument: nothing, exit 0.
  assertSilent(run(hooks, 'session-start', ['9'], { env }), 'missing part file');
  assertSilent(run(hooks, 'session-start', [], { env }), 'no argument');
  assertSilent(run(hooks, 'session-start', ['../x'], { env }), 'non-numeric argument');

  // The real rendered addendum, every part, round-trips exactly.
  const parts = renderAddendumParts(loadAddendum(addendumDir));
  const real = makePlugin(Object.fromEntries(parts.map((p, i) => [i + 1, `${p}\n`])));
  parts.forEach((p, i) => {
    const r = run(real, 'session-start', [String(i + 1)], { env });
    assertInjected(r, p, `real part ${i + 1}/${parts.length}`);
    assert.ok(JSON.parse(r.stdout).hookSpecificOutput.additionalContext.length <= 10000);
  });
  // Split small, the same addendum gives several parts; each one still round-trips.
  const small = renderAddendumParts(loadAddendum(addendumDir), { maxChars: 4000 });
  assert.ok(small.length > 1);
  const multi = makePlugin(Object.fromEntries(small.map((p, i) => [i + 1, `${p}\n`])));
  small.forEach((p, i) => {
    assertInjected(
      run(multi, 'session-start', [String(i + 1)], { env }),
      p,
      `small part ${i + 1}/${small.length}`,
    );
  });
});

// Each plugin's hooks dir as the build lays it out: run-hook.cmd and session-start next to that
// plugin's own addendum-<n>.md. Claude Code runs `run-hook.cmd session-start <n>` (under bash on
// Windows too), so these go through run-hook.cmd's shell half.
function makeHooksDir(label, parts) {
  const hooks = join(tmp(label), 'plug in é', 'hooks');
  mkdirSync(hooks, { recursive: true });
  for (const name of ['run-hook.cmd', 'session-start']) copyFileSync(join(kitHooks, name), join(hooks, name));
  parts.forEach((p, i) => writeFileSync(join(hooks, `addendum-${i + 1}.md`), `${p}\n`));
  return hooks;
}

test('core session-start injects core routing (run-hook.cmd); dev parts still inject', () => {
  const coreParts = renderCoreParts(loadCoreRouting(coreAddendumDir));
  const devParts = renderAddendumParts(loadAddendum(addendumDir));
  const core = makeHooksDir('core', coreParts);
  const dev = makeHooksDir('dev', devParts);
  const repo = makeTree({ '.git/': '', '.canonspec.json': '{}', 'src/': '' });
  const plain = makeTree({ '.git/': '', 'src/': '' });

  assert.equal(coreParts.length, 1);
  assert.ok(coreParts[0].startsWith('<canonspec-addendum plugin="canonspec" part="1/1">'));
  assertInjected(run(core, 'run-hook.cmd', ['session-start', '1'], { env: { CLAUDE_PROJECT_DIR: repo } }), coreParts[0], 'core env');
  assertInjected(run(core, 'run-hook.cmd', ['session-start', '1'], { stdin: sessionStartInput(join(repo, 'src')) }), coreParts[0], 'core stdin');
  assertSilent(run(core, 'run-hook.cmd', ['session-start', '2'], { env: { CLAUDE_PROJECT_DIR: repo } }), 'core has one part');
  assertSilent(run(core, 'run-hook.cmd', ['session-start', '1'], { env: { CLAUDE_PROJECT_DIR: plain } }), 'core without .canonspec.json');
  assertSilent(run(core, 'run-hook.cmd', ['session-start', '1'], { stdin: sessionStartInput(join(plain, 'src')) }), 'core without .canonspec.json (stdin)');

  devParts.forEach((p, i) => {
    assert.ok(p.startsWith(`<canonspec-addendum plugin="canonspec-dev" part="${i + 1}/${devParts.length}">`));
    assertInjected(run(dev, 'run-hook.cmd', ['session-start', String(i + 1)], { env: { CLAUDE_PROJECT_DIR: repo } }), p, `dev part ${i + 1}`);
  });
  assertSilent(run(dev, 'run-hook.cmd', ['session-start', '1'], { env: { CLAUDE_PROJECT_DIR: plain } }), 'dev without .canonspec.json');
});

const reminder = (name) =>
  `Canonspec: apply the section for superpowers:${name} in the canonspec-addendum from the start of this session as part of this skill.`;

function assertReminder(r, name, label) {
  assert.equal(r.status, 0, `${label}: exit status (stderr: ${r.stderr})`);
  assert.deepEqual(
    JSON.parse(r.stdout),
    { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reminder(name) } },
    label,
  );
}

test('skill-reminder: fires for superpowers:writing-plans only in a canonspec repo', () => {
  const hooks = makePlugin();
  const repo = makeTree({ '.git/': '', '.canonspec.json': '{}', 'src/': '' });
  const plain = makeTree({ '.git/': '', 'src/': '' }, 'plain');
  const inRepo = join(repo, 'src');

  assertReminder(
    run(hooks, 'skill-reminder', [], { stdin: skillInput('superpowers:writing-plans', inRepo) }),
    'writing-plans',
    'stdin cwd',
  );
  assertReminder(
    run(hooks, 'skill-reminder', [], {
      env: { CLAUDE_PROJECT_DIR: repo },
      stdin: skillInput('superpowers:writing-plans', plain),
    }),
    'writing-plans',
    'env over stdin cwd',
  );
  assertSilent(
    run(hooks, 'skill-reminder', [], { stdin: skillInput('superpowers:writing-plans', plain) }),
    'plain repo',
  );
  assertSilent(
    run(hooks, 'skill-reminder', [], {
      env: { CLAUDE_PROJECT_DIR: plain },
      stdin: skillInput('superpowers:writing-plans', inRepo),
    }),
    'plain repo via env',
  );
  // Compact JSON and spaced JSON both match.
  assertReminder(
    run(hooks, 'skill-reminder', [], {
      stdin: `{"tool_name": "Skill", "tool_input": {"skill" : "superpowers:writing-plans"}, "cwd": ${JSON.stringify(inRepo)}}`,
    }),
    'writing-plans',
    'spaced JSON',
  );
  // The script's skill list is exactly TARGET_SKILLS, and each fires with its own name.
  const source = readFileSync(hookSource('skill-reminder'), 'utf8');
  const alternation = source.match(/"superpowers:\(([^)]*)\)"/);
  assert.ok(alternation, 'skill-reminder: skill regex not found');
  assert.deepEqual(alternation[1].split('|'), TARGET_SKILLS);
  for (const name of TARGET_SKILLS) {
    assertReminder(
      run(hooks, 'skill-reminder', [], { stdin: skillInput(`superpowers:${name}`, inRepo) }),
      name,
      name,
    );
  }
});

test('skill-reminder: silent for other skills and for canonspec:* and canonspec-dev:* skills', () => {
  const hooks = makePlugin();
  const repo = makeTree({ '.git/': '', '.canonspec.json': '{}' });
  for (const skill of [
    'superpowers:test-driven-development',
    'superpowers:using-superpowers',
    'superpowers:writing-skills',
    'superpowers:writing-plans-extra',
    'superpowers:brainstorm',
    'canonspec:writing-plans',
    'canonspec-dev:spec-grounding',
    'canonspec:canonspec-setup',
    'writing-plans',
    'other:writing-plans',
  ]) {
    assertSilent(run(hooks, 'skill-reminder', [], { stdin: skillInput(skill, repo) }), skill);
  }
  assertSilent(run(hooks, 'skill-reminder', [], { stdin: '' }), 'empty stdin');
  assertSilent(
    run(hooks, 'skill-reminder', [], { stdin: '{"tool_input":{"skill":"superpowers:writing-plans"}}' }),
    'no project dir',
  );
});

test('hooks contain no $( , backticks or pipes', () => {
  for (const name of SCRIPTS) {
    const code = readFileSync(hookSource(name), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line)) // comments may name what the code avoids
      .join('\n');
    assert.ok(!code.includes('$('), `${name}: command substitution $(`);
    assert.ok(!code.includes('`'), `${name}: backtick`);
    // || is "or", and single-quoted text (the skill regex) is data, not a pipeline.
    const bare = code.replaceAll('||', '').replace(/'[^'\n]*'/g, "''");
    assert.ok(!bare.includes('|'), `${name}: pipe`);
  }
});

test('hooks run with an empty PATH (no external commands)', { skip: isWindows }, () => {
  const bash = spawnSync('bash', ['-c', 'printf %s "$BASH"'], { encoding: 'utf8' }).stdout;
  const fullEnv = (extra) => ({ PATH: '/nonexistent', ...extra });
  const hooks = makePlugin({ 1: PART });
  const repo = makeTree({ '.git/': '', '.canonspec.json': '{}' });
  assertInjected(
    run(hooks, 'session-start', ['1'], { bash, fullEnv: fullEnv({ CLAUDE_PROJECT_DIR: repo }) }),
    PART,
    'session-start',
  );
  assertInjected(
    run(hooks, 'session-start', ['1'], { bash, fullEnv: fullEnv(), stdin: sessionStartInput(repo) }),
    PART,
    'session-start (stdin)',
  );
  assertReminder(
    run(hooks, 'skill-reminder', [], {
      bash,
      fullEnv: fullEnv(),
      stdin: skillInput('superpowers:brainstorming', repo),
    }),
    'brainstorming',
    'skill-reminder',
  );
});

// run-hook.cmd falls back to zsh when bash is missing ($BASH unset), so both
// scripts must give the same result under zsh as under bash.
const hasZsh = !isWindows && spawnSync('zsh', ['-c', 'true']).status === 0;

test('hooks run under zsh with the same output as bash', { skip: !hasZsh && 'zsh not installed' }, () => {
  const tricky = 'Quotes "x", backslash \\ and \\n, tab\there, %s %%, Nguyễn ✓\n\n## H\n';
  const hooks = makePlugin({ 1: `${tricky}\n`, 2: 'second part' });
  const repo = makeTree({ '.git/': '', '.canonspec.json': '{}', 'a b/ư/': '' }, 'zsh repo');
  const plain = makeTree({ '.git/': '', 'src/': '' }, 'zsh plain');
  const deep = join(repo, 'a b', 'ư');
  writeFileSync(join(hooks, 'addendum-3.md'), 'crlf\r\npart\r\n');
  const odd = join(makeTree({}, 'zsh odd'), 'we"ird \\ dir');
  mkdirSync(join(odd, '.git'), { recursive: true });
  writeFileSync(join(odd, '.canonspec.json'), '{}');
  const slashEscaped = sessionStartInput(deep).replaceAll('/', '\\/');
  const cases = [
    ['session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: deep } }, 'session-start 1 env'],
    ['session-start', ['1'], { stdin: sessionStartInput(deep) }, 'session-start 1 stdin'],
    ['session-start', ['2'], { stdin: sessionStartInput(`${repo}/`) }, 'session-start 2 stdin'],
    ['session-start', ['1'], { env: { CLAUDE_PROJECT_DIR: plain } }, 'plain env'],
    ['session-start', ['1'], { stdin: sessionStartInput(join(plain, 'src')) }, 'plain stdin'],
    ['session-start', ['x'], { stdin: sessionStartInput(deep) }, 'bad part number'],
    ['skill-reminder', [], { stdin: skillInput('superpowers:writing-plans', deep) }, 'reminder'],
    ['skill-reminder', [], { stdin: skillInput('superpowers:writing-plans', plain) }, 'reminder plain'],
    ['skill-reminder', [], { stdin: skillInput('canonspec:writing-plans', deep) }, 'other skill'],
    ['session-start', ['3'], { env: { CLAUDE_PROJECT_DIR: deep } }, 'CRLF part'],
    // JSON escapes in stdin cwd: \" and \\ from a POSIX name, and an escaped \/.
    ['session-start', ['2'], { stdin: sessionStartInput(odd) }, 'quote and backslash in cwd'],
    ['session-start', ['2'], { stdin: slashEscaped }, 'escaped slash in cwd'],
    ['skill-reminder', [], { stdin: skillInput('superpowers:brainstorming', odd) }, 'reminder odd cwd'],
  ];
  for (const [name, args, opts, label] of cases) {
    const viaBash = run(hooks, name, args, opts);
    const viaZsh = run(hooks, name, args, { ...opts, bash: 'zsh' });
    assert.equal(viaZsh.status, 0, `${label}: zsh exit status (stderr: ${viaZsh.stderr})`);
    assert.equal(viaZsh.stderr, '', `${label}: zsh stderr`);
    assert.equal(viaZsh.stdout, viaBash.stdout, `${label}: zsh output equals bash output`);
  }
  // The comparison above is only meaningful if bash gave the expected answers.
  assertInjected(run(hooks, 'session-start', ['1'], cases[1][2]), tricky.replace(/\n+$/, ''), 'bash part 1');
  assertSilent(run(hooks, 'session-start', ['1'], cases[4][2]), 'bash plain');
  assertReminder(run(hooks, 'skill-reminder', [], cases[6][2]), 'writing-plans', 'bash reminder');
  assertSilent(run(hooks, 'skill-reminder', [], cases[7][2]), 'bash reminder plain');
  assertInjected(run(hooks, 'session-start', ['3'], cases[9][2]), 'crlf\npart', 'bash CRLF');
  assertInjected(run(hooks, 'session-start', ['2'], cases[10][2]), 'second part', 'bash odd cwd');
  assertInjected(run(hooks, 'session-start', ['2'], cases[11][2]), 'second part', 'bash escaped slash');
  assertReminder(run(hooks, 'skill-reminder', [], cases[12][2]), 'brainstorming', 'bash reminder odd');
});

// The project-dir lookup and the walk to .canonspec.json are written out in both bash hooks (they
// run with a broken PATH and may not source a sibling file safely under run-hook.cmd). They must not
// drift apart.
test('session-start and skill-reminder share the same project-dir lookup and walk', () => {
  const read = (f) => readFileSync(hookSource(f), 'utf8');
  const fn = (src, name) => {
    const m = src.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'm'));
    assert.ok(m, `${name} not found`);
    return m[0];
  };
  const line = (src, re) => {
    const m = src.match(re);
    assert.ok(m, String(re));
    return m[0];
  };
  const a = read('session-start');
  const b = read('skill-reminder');
  for (const name of ['json_unescape', 'find_canonspec']) assert.equal(fn(b, name), fn(a, name), name);
  for (const re of [/^ *cwd_re=.*$/m, /^project_dir="\$\{CLAUDE_PROJECT_DIR:-\}"$/m, /^ *if \[\[ \$input =~ \$cwd_re \]\]; then\n.*\n.*\n *fi$/m, /^find_canonspec "\$project_dir"\nif \[ "\$has_canonspec" != 1 \]; then\n  exit 0\nfi$/m]) {
    assert.equal(line(b, re), line(a, re), String(re));
  }
});
