// The canonspec command line. Commands that only look at the server (status, stop, ui, mcp,
// version) load nothing of the database stack; launcher.mjs is imported by `__launcher`,
// `__serve`, `serve` (through serve-setup.mjs), `backup` and `restore` (through backup.mjs) alone.
//
// A home with team.json is a team server (`canonspec serve`), which systemd runs through the
// hidden `__serve`: the commands that start, stop or sign in to a local server refuse there.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBrief, runCall, runTools } from './agent.mjs';
import { runCheck } from './check.mjs';
import { runChecklist } from './checklist.mjs';
import { runImport } from './import/run.mjs';
import { runSkillsCommand } from './skills-install.mjs';
import { ensureServer, runBridge } from './bridge.mjs';
import { callMcpTool } from './mcp-http.mjs';
import { homePaths, canonspecHome } from './paths.mjs';
import { npmCommand } from './npm.mjs';
import { SyncError, runSync, teamConnection } from './sync.mjs';
import { parseKinds, parseLanguages, runExcel, runQaImport, runTestImport } from './excel.mjs';
import { selfInstallForInit } from './self-install.mjs';
import { serverStatus, stopServer } from './server-control.mjs';
import { linkCommands, linkMessages } from './shortcuts.mjs';
import { installedUnder, packageVersion, readState } from './state.mjs';
import { readTeamConfig } from './team-config.mjs';

const LOOPBACK = '127.0.0.1';
const LOG_LINES = 200;
const here = dirname(fileURLToPath(import.meta.url));

const USAGE = `Usage: canonspec <command>

  init [--json]                       Start the local server and print its address
  mcp                                 Run the stdio MCP bridge (for an agent harness)
  start | stop                        Start or stop the local server
  status [--json]                     Show whether the server is running
  ui [--open] [--to <url>]            Print the link that opens the web UI signed in, or open it
                                      (--to: on that page, e.g. a url an agent got from the server)
  logs                                Show the end of the server and renderer logs
  backup [--out <dir>]                Write a backup file of all data (default: this directory)
  restore <file> [--force]            Replace all data with a backup (stop the server first)
  project list [--json]               List projects
  project create <name> [--json]      Create a project
  tools [<name>] [--json]             List the server's operations, or one operation's description and input
  call <name> [<json> | @<file> | -]  Run an operation with JSON arguments (inline, from a file, or stdin);
      [--out <file>] [--json]           projectId is filled in when the repository links one project.
                                        Prints the text result (--json: the structured one; --out: writes it)
  brief [--json]                      The linked projects' state: open questions, NG and pending tests, …
  import <folder|file> [--ref <git-ref>] [--project <id>] [--dry-run] [--json] [--force] [--yes]
                                      Load a spec folder (ssot format) into a project (--ref: the folder as it
                                        is at that commit; --force: also write screens whose counts disagree)
  check [<screenId>] [--project <id>] [--json]
                                      Run the reading checks of a screen (no screen id: of the project parts):
                                        counts, then errors and warnings by check; exit 2 when there are errors
  checklist inspect <file>            Show a QA checklist's sheets, header rows, columns and result words
      [--profile <p>] [--sheet <regex>]   (--profile: what that profile reads from it)
  checklist import <file>             Record the acceptance criteria results of a filled checklist
      --profile <p> [--dry-run]           (--dry-run: only report what it would record)
  checklist export --profile <p>      Write a checklist from rows an agent wrote, or from the acceptance
      (--rows <rows.json> | --from-ac [--screens A,B]) --out <file.xlsx>
      [--template <xlsx>] [--template-sheet <name>] [--into]
                                        criteria, in the team's template if given (--into: keep its other sheets)
  checklist update <file>             Fill results into a checklist file (writes <file>.bak first)
      --profile <p> --results <updates.json>
                                      checklist: <p> is a profile file or a name in .canonspec/qa/<name>.profile.json;
                                        --project <id> when several projects are linked; --json for the structured result
  skills install|remove               Copy the Canonspec skills into an agent's skills folder, or remove
      --agent <opencode|agents>         them (opencode: .opencode/skills; agents: .agents/skills, for agents
      [--global] [--dir <path>]         that don't use the Canonspec plugin). Project level (--dir, default: the git
                                        root) or user level (--global). Folders it did not write are left alone
  sync [--check] [--json]             Write the spec to .canonspec/spec (--check: only compare; exit 1 if behind)
  excel [--kind spec|test|qa|all]     Write the Excel deliverables (screen spec book, test spec book,
      [--out <dir>] [--open-only]       Q&A sheet) of the linked projects (default: this directory;
      [--lang <ja,vi>]                  --open-only: Q&A sheet with only the questions still open;
                                        --lang: only these question columns in the Q&A sheet)
  qa-import <file> [--project <id>]   Record the answers in a Q&A sheet the client sent back
  test-import <file> [--project <id>] Record the results QA filled in the test specification
  upgrade                             Install the latest canonspec
  serve --domain <name>               Set up this Linux server as the team's Canonspec (HTTPS, systemd)
      [--behind-proxy | --caddy]        Keep your own nginx in front, or let Caddy do HTTPS (default)
      [--admin <login,...>] [--github-client-id <id>] [--github-client-secret-file <path>]
      [--database-url <url> | --database-url-file <path>] [--port <n>]
  version                             Print the version
`;

const urlOf = (port) => `http://${LOOPBACK}:${port}/`;
const distDir = join(here, '..', 'dist');

// Commands for the local server only, refused on a team server. `__launcher` too: it would serve
// the team's data in local mode, signed in without GitHub.
const LOCAL_ONLY = new Set(['init', 'start', 'stop', 'mcp', 'ui', 'project', '__launcher']);
const teamRefusal = (team) =>
  `This machine runs a Canonspec team server (https://${team.domain}). ` +
  'Manage it with: sudo systemctl status|restart|stop canonspec-team';

function printResult(flags, object, text) {
  console.log(flags.json ? JSON.stringify(object) : text);
}

// Calls one MCP tool on the local server (stateless: no session handshake is needed).
function callTool({ port, key }, name, args = {}) {
  return callMcpTool({ endpoint: `http://${LOOPBACK}:${port}/api/mcp`, key }, name, args);
}

function tail(file) {
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8').split('\n').slice(-LOG_LINES - 1).join('\n').trimEnd();
}

// Opens a file or URL in the default browser. Whatever is passed here sits in the opener's (and
// on Linux possibly the browser's) argv, which every user of the machine can read: never a URL
// with the UI token.
export function openBrowser(target, spawner = spawn, platform = process.platform) {
  const opener = platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  spawner(opener, [target], { detached: true, stdio: 'ignore', ...(platform === 'win32' && { windowsHide: true }) })
    .on('error', () => process.stderr.write(`canonspec: could not open a browser; open ${target} yourself\n`))
    .unref();
}

const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Writes <home>/open-ui.html, mode 0600, which sends the browser on to `url`. A fresh private
 * file renamed over the old one: an existing file is never rewritten in place, so one left
 * readable by others never holds the token. It stays (the next run replaces it): removing it
 * right after the opener starts would race the browser reading it. */
export function writeUiRedirect(paths, url) {
  const file = join(paths.home, 'open-ui.html');
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const attr = escapeHtml(url);
  const script = JSON.stringify(url).replace(/</g, '\\u003c');
  const html =
    '<!doctype html>\n<html><head><meta charset="utf-8">' +
    `<meta http-equiv="refresh" content="0;url=${attr}">` +
    '<title>Canonspec</title></head>\n' +
    `<body><script>location.replace(${script})</script>` +
    `<p>Opening Canonspec&hellip; <a href="${attr}">Open it</a> if nothing happens.</p></body></html>\n`;
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  writeFileSync(tmp, html, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return file;
}

/** `--to`: the page to land on after sign-in, as a path. A full URL (an agent passes the `url` a
 * design push returned) keeps only its path, query and hash, whatever its origin; the server's
 * /api/local-session validates the callback again. */
export function uiCallbackPath(to) {
  let path;
  try {
    const u = new URL(to, 'http://x.invalid');
    path = u.pathname + u.search + u.hash;
  } catch {
    throw new UsageError('--to needs a page path or an app URL');
  }
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) {
    throw new UsageError('--to needs a page path or an app URL');
  }
  return path;
}

/** `canonspec ui`: prints the link that signs a browser in (it carries the install's UI token,
 * from server.json, readable by this user only). With `open`, opens it through the private
 * redirect file instead and prints only the plain address: stdout often ends up in an agent's
 * transcript. */
export async function runUi({ paths, version, open, to, ensure = ensureServer, spawner = spawn, print = console.log }) {
  const callback = to === undefined ? '' : `&callbackUrl=${encodeURIComponent(uiCallbackPath(to))}`;
  const { port } = await ensure(paths, { version });
  const { uiToken } = readState(paths) ?? {};
  if (!uiToken) throw new Error('server.json has no UI token');
  const url = `http://${LOOPBACK}:${port}/api/local-session?token=${encodeURIComponent(uiToken)}${callback}`;
  if (!open) {
    print(url);
    return;
  }
  openBrowser(writeUiRedirect(paths, url), spawner);
  print(`Opened Canonspec (${urlOf(port)}) in your browser, signed in.`);
}

/** `canonspec init` and `start`: starts the local server, then links `canonspec` and `cspec`
 * into a directory on PATH (see shortcuts.mjs; only the machine-wide install does). Prints the
 * address, plus a line when a link was made; `init` also says which names it left alone, or the
 * command to run when no directory fits. `--json` adds the result as `commands`. Never `mcp`: its
 * stdout is the MCP stream. */
export async function runStart({ paths, flags, version, command = 'start', ensure = ensureServer, link = linkCommands, platform = process.platform, print = console.log }) {
  const { port } = await ensure(paths, { version });
  const commands = link({ paths });
  if (flags.json) {
    print(JSON.stringify({ url: urlOf(port), version, commands }));
    return;
  }
  print(`canonspec ${version} is running at ${urlOf(port)}`);
  for (const line of linkMessages(commands, { setup: command === 'init', platform })) print(line);
}

/** `canonspec excel`: same connection rule as sync (local server started if needed, or the team
 * server with the key from the environment). Returns the exit code. */
export async function runExcelCommand({ paths, flags, version, cwd = process.cwd(), env = process.env, ensure = ensureServer, call, print = console.log }) {
  const kinds = parseKinds(flags.kind);
  if (!kinds) throw new UsageError(`unknown --kind ${flags.kind} (spec, test, qa or all)`);
  return runExcel({
    cwd,
    kinds,
    out: flags.out,
    openOnly: Boolean(flags['open-only']),
    languages: parseLanguages(flags.lang),
    connect: async (config) => {
      if (config.mode !== 'local') return teamConnection(config, env);
      const { port, key } = await ensure(paths, { version });
      return { endpoint: `http://${LOOPBACK}:${port}/api/mcp`, key };
    },
    ...(call && { call }),
    print,
    printError: (line) => console.error(line),
  });
}

/** `canonspec qa-import <file>` and `test-import <file>`: same connection rule as sync. Returns the exit code. */
export async function runQaImportCommand({ paths, flags, file, version, cwd = process.cwd(), env = process.env, ensure = ensureServer, call, print = console.log, run = runQaImport }) {
  return run({
    cwd,
    file,
    project: flags.project,
    connect: async (config) => {
      if (config.mode !== 'local') return teamConnection(config, env);
      const { port, key } = await ensure(paths, { version });
      return { endpoint: `http://${LOOPBACK}:${port}/api/mcp`, key };
    },
    ...(call && { call }),
    print,
    printError: (line) => console.error(line),
  });
}

/** The connection the repository's commands use: a team repository goes to its team server with
 * the key from the environment, a local one (or, for `tools` and `call`, a folder with no
 * .canonspec.json) to this machine's server, started if needed. With `start: false`
 * a server that is not running is not started: that throws instead. */
export function repoConnect({ paths, version, env = process.env, ensure = ensureServer, status = serverStatus }) {
  return async (config, { start = true } = {}) => {
    if (config && config.mode !== 'local') return teamConnection(config, env);
    if (!config && readTeamConfig(paths)) {
      throw new SyncError('no .canonspec.json here or above; on the team server machine run this inside a linked repository');
    }
    if (!start) {
      const running = await status(paths);
      const { key } = readState(paths) ?? {};
      if (!running.running || !key) throw new SyncError('the local server is not running');
      return { endpoint: `http://${LOOPBACK}:${running.port}/api/mcp`, key };
    }
    const { port, key } = await ensure(paths, { version });
    return { endpoint: `http://${LOOPBACK}:${port}/api/mcp`, key };
  };
}

/** `canonspec sync`: a local-mode repository goes to this machine's server (started if needed), a
 * team one to its team server with the key from the environment. Returns the exit code. */
export async function runSyncCommand({ paths, flags, version, cwd = process.cwd(), env = process.env, ensure = ensureServer, call, print = console.log }) {
  return runSync({
    cwd,
    env,
    check: Boolean(flags.check),
    json: Boolean(flags.json),
    connect: async (config) => {
      if (config.mode !== 'local') return teamConnection(config, env);
      const { port, key } = await ensure(paths, { version });
      return { endpoint: `http://${LOOPBACK}:${port}/api/mcp`, key };
    },
    ...(call && { call }),
    print,
  });
}

const npmInstall = (args) => {
  const { command, args: prefix } = npmCommand();
  return spawnSync(command, [...prefix, ...args], { stdio: 'inherit', windowsHide: true });
};

/** `canonspec upgrade`: installs the latest version into paths.runtime when this copy is that
 * install. Locally it then stops the running server so the next start runs the new version (a
 * bridge of the old version still running in a harness session uses the newer server, see
 * ensureServer). On a team server (team.json) it restarts the systemd service and waits for the new
 * version to answer; with Caddy, the new version first downloads the Caddy it pins, so the restart
 * never waits on GitHub. Returns the exit code. `run` is spawnSync's shape (stdio inherited so sudo
 * can prompt); `waitHealthy({ team, oldVersion })` resolves to the version reported, or null. */
export async function runUpgrade({
  paths,
  version,
  install = npmInstall,
  platform = process.platform,
  stop = stopServer,
  run = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', ...opts }),
  waitHealthy,
  print = console.log,
}) {
  const args = ['install', '--prefix', paths.runtime, 'canonspec@latest'];
  if (!installedUnder(paths.runtime)) {
    print(`This copy is not the one under ${paths.runtime}. To upgrade that install, run:\n  npm ${args.join(' ')}`);
    return 0;
  }
  const team = readTeamConfig(paths);
  // Windows cannot replace files a running server holds open: stop it before npm writes.
  const stopFirst = platform === 'win32' && !team;
  if (stopFirst) await stop(paths);
  const npm = install(args);
  if (npm.status !== 0) {
    const left = stopFirst
      ? 'the server was stopped and the next MCP call starts the installed version again'
      : 'the server was left running';
    throw new Error(`npm install failed (${npm.status ?? npm.error?.message}); ${left}`);
  }
  if (!team) {
    if (!stopFirst) await stop(paths);
    print(`Upgraded from ${version}. The next "canonspec start" or MCP call runs the new version.`);
    return 0;
  }
  if (team.proxy === 'caddy') {
    // The installed copy's own pinned Caddy version, which may be newer than this copy's.
    const installed = join(paths.runtime, 'node_modules', '.bin', 'canonspec');
    const caddy = run(installed, ['__ensure-caddy'], { env: { ...process.env, CANONSPEC_HOME: paths.home } });
    if (caddy.error || caddy.status !== 0) {
      throw new Error(`Getting Caddy for the new version failed (${caddy.status ?? caddy.error?.message}); the server was left running, not restarted: run upgrade again once github.com is reachable`);
    }
  }
  const restart = run('sudo', ['systemctl', 'restart', 'canonspec-team']);
  if (restart.error || restart.status !== 0) {
    throw new Error(`sudo systemctl restart canonspec-team failed (${restart.status ?? restart.error?.message})`);
  }
  const wait = waitHealthy ?? (await import('./serve-setup.mjs')).waitForAnyVersion;
  const now = await wait({ team, oldVersion: version });
  if (!now) {
    print('The server did not answer within 3 minutes. See: journalctl -u canonspec-team -n 50');
    return 1;
  }
  print(
    now === version
      ? `Already on ${version}; the server restarted.`
      : `Upgraded from ${version} to ${now}; the server restarted and migrated its database.`,
  );
  return 0;
}

const commands = {
  async init({ paths, flags, argv, version }) {
    // `npx canonspec init`: install the machine-wide copy, then let it do the rest.
    const code = selfInstallForInit({ paths, version, argv, json: Boolean(flags.json) });
    if (code !== null) {
      if (code) process.exitCode = code;
      return;
    }
    await runStart({ paths, flags, version, command: 'init' });
  },

  async mcp({ paths, version }) {
    await runBridge({ paths, version });
  },

  async start({ paths, flags, version }) {
    await runStart({ paths, flags, version });
  },

  async stop({ paths, flags }) {
    const stopped = await stopServer(paths);
    printResult(flags, { stopped }, stopped ? 'canonspec stopped' : 'canonspec was not running');
  },

  async status({ paths, flags }) {
    const team = readTeamConfig(paths);
    const status = await serverStatus(paths);
    if (team) {
      const url = `https://${team.domain}/`;
      if (!status.running) {
        return printResult(
          flags,
          { running: false, mode: 'team', url },
          'The team server is not running. Start it: sudo systemctl start canonspec-team',
        );
      }
      const { version, renderer } = status;
      return printResult(
        flags,
        { running: true, mode: 'team', url, version, renderer },
        `canonspec ${version} serves https://${team.domain}${renderer ? ` (renderer: ${renderer})` : ''}`,
      );
    }
    if (!status.running) return printResult(flags, { running: false }, 'canonspec is not running');
    const { port, version, renderer } = status;
    printResult(
      flags,
      { running: true, mode: 'local', url: urlOf(port), port, version, renderer },
      `canonspec ${version} is running at ${urlOf(port)}${renderer ? ` (renderer: ${renderer})` : ''}`,
    );
  },

  async ui({ paths, flags, version }) {
    await runUi({ paths, version, open: Boolean(flags.open), to: flags.to });
  },

  async logs({ paths }) {
    for (const name of ['server.log', 'renderer.log']) {
      const text = tail(join(paths.logs, name));
      console.log(`==> ${name} <==`);
      console.log(text ?? '(no log yet)');
    }
    if (readTeamConfig(paths)) console.log('Service log: journalctl -u canonspec-team');
  },

  async project({ paths, args, flags, version }) {
    const [sub, ...rest] = args;
    if (sub === 'list') {
      const server = await ensureServer(paths, { version });
      const { projects } = await callTool(server, 'list_projects');
      return printResult(
        flags,
        { projects },
        projects.length ? projects.map((p) => `${p.id}  ${p.name}  (${p.screenCount} screens)`).join('\n') : 'No projects yet',
      );
    }
    if (sub === 'create' && rest[0]) {
      const name = rest.join(' ');
      const server = await ensureServer(paths, { version });
      const { projectId } = await callTool(server, 'create_project', { name });
      return printResult(flags, { id: projectId, name }, `Created project "${name}" (${projectId})`);
    }
    throw new UsageError();
  },

  async backup({ paths, flags, args, version }) {
    if (args.length) throw new UsageError();
    const { runBackup } = await import('./backup.mjs');
    await runBackup({ paths, outDir: flags.out ?? process.cwd(), team: readTeamConfig(paths), version });
  },

  async restore({ paths, flags, args }) {
    if (args.length !== 1) throw new UsageError();
    const { runRestore } = await import('./backup.mjs');
    await runRestore({ paths, archive: args[0], force: Boolean(flags.force), distDir, team: readTeamConfig(paths) });
  },

  // Sets up (or reconfigures) the team server; never refused on one, it is how one is changed.
  async serve({ paths, flags, args, argv, version }) {
    const { checkServeFlags, runServeSetup } = await import('./serve-setup.mjs');
    checkServeFlags(flags, args);
    const { createPrompt } = await import('./prompt.mjs');
    const code = await runServeSetup({ paths, flags, version, argv, prompt: createPrompt() });
    if (code) process.exitCode = code;
  },

  async sync({ paths, flags, args, version }) {
    if (args.length) throw new UsageError();
    process.exitCode = await runSyncCommand({ paths, flags, version });
  },

  async tools({ paths, flags, args, version }) {
    process.exitCode = await runTools({ cwd: process.cwd(), args, flags, connect: repoConnect({ paths, version }), print: console.log, printError: console.error });
  },

  async call({ paths, flags, args, version }) {
    process.exitCode = await runCall({ cwd: process.cwd(), args, flags, connect: repoConnect({ paths, version }), print: console.log, printError: console.error });
  },

  async brief({ paths, flags, args, version }) {
    process.exitCode = await runBrief({ cwd: process.cwd(), args, flags, connect: repoConnect({ paths, version }), print: console.log, printError: console.error });
  },

  async check({ paths, flags, args, version }) {
    process.exitCode = await runCheck({
      cwd: process.cwd(), args, flags, connect: repoConnect({ paths, version }), print: console.log, printError: console.error,
      color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
    });
  },

  async checklist({ paths, flags, args, version }) {
    const [sub, ...rest] = args;
    process.exitCode = await runChecklist({
      cwd: process.cwd(), sub, args: rest, flags, connect: repoConnect({ paths, version }), print: console.log, printError: console.error,
    });
  },

  async import({ paths, flags, args, version }) {
    const { createPrompt } = await import('./prompt.mjs');
    const prompt = createPrompt();
    // Not a terminal: nobody can answer, so asking counts as "no" (the message says to pass --yes).
    const confirm = async (text) => prompt.isTTY && /^y(es)?$/i.test(await prompt.ask(`${text} (y/N)`));
    process.exitCode = await runImport({
      cwd: process.cwd(), args, flags, connect: repoConnect({ paths, version }), confirm, print: console.log, printError: console.error,
      color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
    });
  },

  async skills({ flags, args, version }) {
    process.exitCode = runSkillsCommand({ args, flags, cwd: process.cwd(), home: homedir(), env: process.env, version, print: console.log });
  },

  async excel({ paths, flags, args, version }) {
    if (args.length) throw new UsageError();
    const unknown = Object.keys(flags).find((name) => !['kind', 'out', 'open-only', 'lang'].includes(name));
    if (unknown !== undefined) throw new UsageError(`unknown option --${unknown} for excel`);
    process.exitCode = await runExcelCommand({ paths, flags, version });
  },

  async 'qa-import'({ paths, flags, args, version }) {
    if (args.length !== 1) throw new UsageError('qa-import needs the Excel file the client sent back');
    const unknown = Object.keys(flags).find((name) => name !== 'project');
    if (unknown !== undefined) throw new UsageError(`unknown option --${unknown} for qa-import`);
    process.exitCode = await runQaImportCommand({ paths, flags, file: args[0], version });
  },

  async 'test-import'({ paths, flags, args, version }) {
    if (args.length !== 1) throw new UsageError('test-import needs the test specification QA filled in');
    const unknown = Object.keys(flags).find((name) => name !== 'project');
    if (unknown !== undefined) throw new UsageError(`unknown option --${unknown} for test-import`);
    process.exitCode = await runQaImportCommand({ paths, flags, file: args[0], version, run: runTestImport });
  },

  async upgrade({ paths, version }) {
    const code = await runUpgrade({ paths, version });
    if (code) process.exitCode = code;
  },

  async version() {
    console.log(packageVersion());
  },

  async __launcher({ paths, version }) {
    const { runLauncher } = await import('./launcher.mjs');
    // No process.exit: embedded-postgres's exit hook prints a termination notice, and the bridge
    // reads this process's exit code (0 when another launcher already held the lock).
    try {
      await runLauncher({ paths, distDir, version });
    } catch (err) {
      process.stderr.write(`canonspec: ${err?.message ?? err}\n`);
      process.exitCode = 1;
    }
  },

  // Downloads the Caddy this version pins (if missing); `upgrade` runs it from the newly installed
  // copy before restarting the service.
  async ['__ensure-caddy']({ paths }) {
    const { ensureCaddy } = await import('./caddy.mjs');
    await ensureCaddy(paths);
  },

  // The team server, as the systemd unit runs it (canonspec serve writes the unit).
  async __serve({ paths, version }) {
    const team = readTeamConfig(paths);
    if (!team) throw new Error(`No team.json in ${paths.home}: run "canonspec serve --domain <name>" first.`);
    const { runLauncher } = await import('./launcher.mjs');
    // No process.exit, as for __launcher. A failure exits 1, so systemd (Restart=on-failure)
    // starts the server again.
    try {
      await runLauncher({ paths, distDir, version, team });
    } catch (err) {
      process.stderr.write(`canonspec: ${err?.message ?? err}\n`);
      process.exitCode = 1;
    }
  },
};

/** A command line this program does not take; main prints its message (if any) and the usage. */
export class UsageError extends Error {}

// Flags that take a value, as `--name value` or `--name=value`. Every other flag is a boolean.
const VALUE_FLAGS = [
  'out', 'kind', 'project', 'ref', 'lang', 'profile', 'sheet', 'rows', 'screens', 'template', 'template-sheet', 'results', 'domain', 'admin', 'github-client-id', 'github-client-secret-file', 'database-url', 'database-url-file', 'port', 'to', 'dir', 'agent',
];

export function parseArgs(argv) {
  const flags = {};
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      args.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!VALUE_FLAGS.includes(name)) {
      flags[arg.slice(2)] = true;
      continue;
    }
    const value = eq === -1 ? argv[i + 1] : arg.slice(eq + 1);
    if (value === undefined || value === '' || (eq === -1 && value.startsWith('--'))) {
      throw new UsageError(`--${name} needs a value`);
    }
    flags[name] = value;
    if (eq === -1) i++;
  }
  return { flags, args };
}

export async function main(argv) {
  const [name, ...rest] = argv;
  const command = Object.hasOwn(commands, name ?? '') ? commands[name] : null;
  if (!command) {
    process.stderr.write(USAGE);
    process.exitCode = 1;
    return;
  }
  const paths = homePaths(canonspecHome());
  try {
    const { flags, args } = parseArgs(rest);
    if (LOCAL_ONLY.has(name)) {
      const team = readTeamConfig(paths);
      if (team) throw new Error(teamRefusal(team));
    }
    await command({ paths, flags, args, argv, version: packageVersion() });
  } catch (err) {
    if (err instanceof UsageError) process.stderr.write(`${err.message ? `canonspec: ${err.message}\n` : ''}${USAGE}`);
    else process.stderr.write(`canonspec: ${err?.message ?? err}\n`);
    process.exitCode = Number.isInteger(err?.exitCode) && err.exitCode > 0 ? err.exitCode : 1;
  }
}
