#!/usr/bin/env node
// `npx canonspec-sync [--check] [--json]`: the team-mode half of `canonspec sync`, without the
// rest of the CLI. `npx canonspec-sync agents-md [--dir <path>] [--check] [--remove]` is
// `canonspec agents-md`. `tools`, `call`, `brief` and `checklist` are the same commands as in
// canonspec, against the team server. Checks the Node version before loading anything that might need a newer one.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  process.stderr.write(`canonspec-sync needs Node 22.12 or newer (this is ${process.versions.node}).\n`);
  process.exit(2);
}

const SYNC_USAGE = 'Usage: canonspec-sync [--check] [--json] | canonspec-sync agents-md [--dir <path>] [--check] [--remove]';
const EXCEL_USAGE = 'Usage: canonspec-sync excel [--kind spec|test|qa|all] [--out <dir>] [--open-only] [--lang <ja,vi>]';
const QA_USAGE = 'Usage: canonspec-sync qa-import|test-import <file> [--project <id>]';
const AGENTS_USAGE = 'Usage: canonspec-sync agents-md [--dir <path>] [--check] [--remove]';

// No process.exit() after output in either branch: on a pipe stdout is written asynchronously,
// and exiting at once can cut it off. process.exitCode lets Node exit once it is written.
if (process.argv[2] === 'agents-md') {
  await agentsMd(process.argv.slice(3));
} else if (process.argv[2] === 'excel') {
  await excel(process.argv.slice(3));
} else if (process.argv[2] === 'qa-import' || process.argv[2] === 'test-import') {
  await fileImport(process.argv[2], process.argv.slice(3));
} else if (['tools', 'call', 'brief', 'checklist'].includes(process.argv[2])) {
  await agentCommand(process.argv[2], process.argv.slice(3));
} else {
  await sync(process.argv.slice(2));
}

async function agentsMd(rest) {
  const opts = { check: false, remove: false, dir: undefined };
  let bad = null;
  for (let i = 0; i < rest.length && !bad; i++) {
    const a = rest[i];
    if (a === '--check') opts.check = true;
    else if (a === '--remove') opts.remove = true;
    else if (a === '--dir' || a.startsWith('--dir=')) {
      const value = a === '--dir' ? rest[++i] : a.slice(6);
      if (!value || value.startsWith('--')) bad = '--dir needs a value';
      else opts.dir = value;
    } else bad = `unknown argument ${a}`;
  }
  if (bad) {
    process.stderr.write(`canonspec-sync: ${bad}\n${AGENTS_USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const { AgentsMdError, runAgentsMd } = await import('../lib/agents-md.mjs');
  try {
    process.exitCode = runAgentsMd({ cwd: process.cwd(), ...opts, print: (line) => console.log(line) });
  } catch (err) {
    if (!(err instanceof AgentsMdError)) throw err;
    process.stderr.write(`canonspec-sync: ${err.message}\n`);
    process.exitCode = err.exitCode;
  }
}

async function sync(args) {
  const { SyncError, runSync, teamConnection } = await import('../lib/sync.mjs');
  const known = new Set(['--check', '--json']);
  const unknown = args.find((a) => !known.has(a));
  if (unknown) {
    process.stderr.write(`canonspec-sync: unknown argument ${unknown}\n${SYNC_USAGE}\n`);
    process.exitCode = 2;
    return;
  }

  process.exitCode = await runSync({
    cwd: process.cwd(),
    env: process.env,
    check: args.includes('--check'),
    json: args.includes('--json'),
    connect: async (config) => {
      if (config.mode === 'local') {
        throw new SyncError('this repository uses Canonspec in local mode; run canonspec sync instead');
      }
      return teamConnection(config, process.env);
    },
    print: (line) => console.log(line),
  });
}

async function excel(rest) {
  const opts = { kind: undefined, out: undefined, lang: undefined };
  let openOnly = false;
  let bad = null;
  for (let i = 0; i < rest.length && !bad; i++) {
    const a = rest[i];
    if (a === '--open-only') {
      openOnly = true;
      continue;
    }
    const m = /^--(kind|out|lang)(?:=(.*))?$/.exec(a);
    if (!m) {
      bad = `unknown argument ${a}`;
      break;
    }
    const value = m[2] ?? rest[++i];
    if (!value || value.startsWith('--')) bad = `--${m[1]} needs a value`;
    else opts[m[1]] = value;
  }
  const { parseKinds, parseLanguages, runExcel } = await import('../lib/excel.mjs');
  const kinds = bad ? null : parseKinds(opts.kind);
  if (!kinds) {
    process.stderr.write(`canonspec-sync: ${bad ?? `unknown --kind ${opts.kind}`}\n${EXCEL_USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const { SyncError, teamConnection } = await import('../lib/sync.mjs');
  process.exitCode = await runExcel({
    cwd: process.cwd(),
    kinds,
    out: opts.out,
    openOnly,
    languages: parseLanguages(opts.lang),
    connect: async (config) => {
      if (config.mode === 'local') {
        throw new SyncError('this repository uses Canonspec in local mode; run canonspec excel instead');
      }
      return teamConnection(config, process.env);
    },
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
  });
}

async function fileImport(command, rest) {
  let file;
  let project;
  let bad = null;
  for (let i = 0; i < rest.length && !bad; i++) {
    const a = rest[i];
    if (a === '--project' || a.startsWith('--project=')) {
      const value = a === '--project' ? rest[++i] : a.slice(10);
      if (!value || value.startsWith('--')) bad = '--project needs a value';
      else project = value;
    } else if (a.startsWith('--')) bad = `unknown argument ${a}`;
    else if (file) bad = `unexpected argument ${a}`;
    else file = a;
  }
  if (!bad && !file) bad = command === 'qa-import' ? 'name the Excel file the client sent back' : 'name the test specification QA filled in';
  if (bad) {
    process.stderr.write(`canonspec-sync: ${bad}\n${QA_USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const { runQaImport, runTestImport } = await import('../lib/excel.mjs');
  const run = command === 'qa-import' ? runQaImport : runTestImport;
  const { SyncError, teamConnection } = await import('../lib/sync.mjs');
  process.exitCode = await run({
    cwd: process.cwd(),
    file,
    project,
    connect: async (config) => {
      if (config.mode === 'local') {
        throw new SyncError(`this repository uses Canonspec in local mode; run canonspec ${command} instead`);
      }
      return teamConnection(config, process.env);
    },
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
  });
}

// `tools`, `call`, `brief`, `checklist`: the run functions check their own options and print
// their own usage line; this only parses the command line and connects to the team server.
async function agentCommand(command, rest) {
  const { CommandError, parseCommandLine, runBrief, runCall, runTools } = await import('../lib/agent.mjs');
  const { SyncError, teamConnection } = await import('../lib/sync.mjs');
  let parsed;
  try {
    parsed = parseCommandLine(rest, ['out', 'project', 'profile', 'sheet', 'rows', 'screens', 'template', 'template-sheet', 'results']);
  } catch (err) {
    if (!(err instanceof CommandError)) throw err;
    // A hook runs brief --quiet: it never fails.
    if (command === 'brief' && rest.includes('--quiet')) return;
    process.stderr.write(`canonspec-sync: ${err.message}\n`);
    process.exitCode = 1;
    return;
  }
  const options = {
    cwd: process.cwd(),
    args: parsed.args,
    flags: parsed.flags,
    connect: async (config) => {
      if (!config) throw new SyncError('no .canonspec.json here or in any folder above it; canonspec-sync works with a team server named there');
      if (config.mode === 'local') throw new SyncError(`this repository uses Canonspec in local mode; run canonspec ${command} instead`);
      return teamConnection(config, process.env);
    },
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
  };
  if (command === 'tools') process.exitCode = await runTools(options);
  else if (command === 'call') process.exitCode = await runCall(options);
  else if (command === 'brief') process.exitCode = await runBrief(options);
  else {
    const { runChecklist } = await import('../lib/checklist.mjs');
    const [sub, ...args] = parsed.args;
    process.exitCode = await runChecklist({ ...options, sub, args });
  }
}
