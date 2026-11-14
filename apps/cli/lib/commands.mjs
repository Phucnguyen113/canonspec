// The screen-spec command line. Commands that only look at the server (status, stop, ui, mcp,
// version) load nothing of the database stack; launcher.mjs is imported by `__launcher` alone.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureServer, runBridge, sseMessages } from './bridge.mjs';
import { homePaths, screenSpecHome } from './paths.mjs';
import { serverStatus, stopServer } from './server-control.mjs';
import { packageVersion, readState } from './state.mjs';

const LOOPBACK = '127.0.0.1';
const LOG_LINES = 200;
const here = dirname(fileURLToPath(import.meta.url));

const USAGE = `Usage: screen-spec <command>

  init [--json]                       Start the local server and print its address
  mcp                                 Run the stdio MCP bridge (for an agent harness)
  start | stop                        Start or stop the local server
  status [--json]                     Show whether the server is running
  ui [--open]                         Print the link that opens the web UI signed in, optionally open it
  logs                                Show the end of the server and renderer logs
  project list [--json]               List projects
  project create <name> [--json]      Create a project
  upgrade                             Install the latest screen-spec
  version                             Print the version
`;

const urlOf = (port) => `http://${LOOPBACK}:${port}/`;

function printResult(flags, object, text) {
  console.log(flags.json ? JSON.stringify(object) : text);
}

// Calls one MCP tool on the local server (stateless: no session handshake is needed).
async function callTool({ port, key }, name, args = {}) {
  const res = await fetch(`http://${LOOPBACK}:${port}/api/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (!res.ok) throw new Error(`the server answered ${res.status}: ${(await res.text()).trim()}`);
  let reply;
  if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
    for await (const message of sseMessages(res.body)) if (message.id === 1) reply = message;
  } else {
    reply = await res.json();
  }
  if (!reply) throw new Error('the server ended the response without answering');
  if (reply.error) throw new Error(reply.error.message);
  const { result } = reply;
  if (result.isError) throw new Error(result.content?.map((c) => c.text).join(' ') || `${name} failed`);
  return result.structuredContent ?? JSON.parse(result.content[0].text);
}

function tail(file) {
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8').split('\n').slice(-LOG_LINES - 1).join('\n').trimEnd();
}

function openBrowser(url) {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(opener, [url], { detached: true, stdio: 'ignore' })
    .on('error', () => process.stderr.write(`screen-spec: could not open a browser; open ${url} yourself\n`))
    .unref();
}

// Whether this file sits inside the machine-wide install under paths.runtime.
function installedUnder(runtime) {
  try {
    const rel = relative(realpathSync(runtime), realpathSync(here));
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

const npmInstall = (args) => spawnSync('npm', args, { stdio: 'inherit' });

/** `screen-spec upgrade`: installs the latest version into paths.runtime when this copy is that
 * install, then stops the running server so the next start runs the new version. A bridge of the
 * old version still running in a harness session uses the newer server (see ensureServer). */
export async function runUpgrade({ paths, version, install = npmInstall, print = console.log }) {
  const args = ['install', '--prefix', paths.runtime, 'screen-spec@latest'];
  if (!installedUnder(paths.runtime)) {
    print(`This copy is not the one under ${paths.runtime}. To upgrade that install, run:\n  npm ${args.join(' ')}`);
    return;
  }
  const npm = install(args);
  if (npm.status !== 0) throw new Error(`npm install failed (${npm.status ?? npm.error?.message}); the server was left running`);
  await stopServer(paths);
  print(`Upgraded from ${version}. The next "screen-spec start" or MCP call runs the new version.`);
}

const commands = {
  async init({ paths, flags, version }) {
    const { port } = await ensureServer(paths, { version });
    printResult(flags, { url: urlOf(port), version }, `screen-spec ${version} is running at ${urlOf(port)}`);
  },

  async mcp({ paths, version }) {
    await runBridge({ paths, version });
  },

  async start({ paths, flags, version }) {
    const { port } = await ensureServer(paths, { version });
    printResult(flags, { url: urlOf(port), version }, `screen-spec ${version} is running at ${urlOf(port)}`);
  },

  async stop({ paths, flags }) {
    const stopped = await stopServer(paths);
    printResult(flags, { stopped }, stopped ? 'screen-spec stopped' : 'screen-spec was not running');
  },

  async status({ paths, flags }) {
    const status = await serverStatus(paths);
    if (!status.running) return printResult(flags, { running: false }, 'screen-spec is not running');
    const { port, version, renderer } = status;
    printResult(
      flags,
      { running: true, url: urlOf(port), port, version, renderer },
      `screen-spec ${version} is running at ${urlOf(port)}${renderer ? ` (renderer: ${renderer})` : ''}`,
    );
  },

  // The link carries the install's UI token (server.json, readable by this user only): the web
  // UI signs in no one who cannot read it.
  async ui({ paths, flags, version }) {
    const { port } = await ensureServer(paths, { version });
    const { uiToken } = readState(paths) ?? {};
    if (!uiToken) throw new Error('server.json has no UI token');
    const url = `http://${LOOPBACK}:${port}/api/local-session?token=${encodeURIComponent(uiToken)}`;
    console.log(url);
    if (flags.open) openBrowser(url);
  },

  async logs({ paths }) {
    for (const name of ['server.log', 'renderer.log']) {
      const text = tail(join(paths.logs, name));
      console.log(`==> ${name} <==`);
      console.log(text ?? '(no log yet)');
    }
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

  async upgrade({ paths, version }) {
    await runUpgrade({ paths, version });
  },

  async version() {
    console.log(packageVersion());
  },

  async __launcher({ paths, version }) {
    const { runLauncher } = await import('./launcher.mjs');
    // No process.exit: embedded-postgres's exit hook prints a termination notice, and the bridge
    // reads this process's exit code (0 when another launcher already held the lock).
    try {
      await runLauncher({ paths, distDir: join(here, '..', 'dist'), version });
    } catch (err) {
      process.stderr.write(`screen-spec: ${err?.message ?? err}\n`);
      process.exitCode = 1;
    }
  },
};

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = {};
  const args = [];
  for (const arg of argv) {
    if (arg.startsWith('--')) flags[arg.slice(2)] = true;
    else args.push(arg);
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
  const { flags, args } = parseArgs(rest);
  const paths = homePaths(screenSpecHome());
  try {
    await command({ paths, flags, args, version: packageVersion() });
  } catch (err) {
    if (err instanceof UsageError) process.stderr.write(USAGE);
    else process.stderr.write(`screen-spec: ${err?.message ?? err}\n`);
    process.exitCode = 1;
  }
}
