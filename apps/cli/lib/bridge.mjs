// The stdio MCP bridge: a harness talks JSON-RPC over stdin/stdout, one message per line, and the
// bridge relays each message in order to the local server's /api/mcp, starting the server when it
// is not running. stdout carries JSON-RPC only; everything meant for a person goes to stderr.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { serverStatus, stopServer } from './server-control.mjs';
import { compareVersions, liveLockHolder, readState } from './state.mjs';

const LOOPBACK = '127.0.0.1';
const START_TIMEOUT_MS = 60_000;
const POLL_MS = 250;
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'screen-spec.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts `screen-spec __launcher` detached from this process, its output appended to
 * logs/server.log. A launcher that finds the lock taken exits at once. */
export function spawnLauncherProcess(paths) {
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const log = openSync(join(paths.logs, 'server.log'), 'a');
  try {
    const child = spawn(process.execPath, [BIN, '__launcher'], {
      detached: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, SCREEN_SPEC_HOME: paths.home },
    });
    child.unref();
    return child;
  } finally {
    closeSync(log);
  }
}

// Resolves with a reason when a launcher this bridge spawned exits with an error. Exiting 0 is
// how a launcher that found another one running steps aside, so that is not a failure.
function watchExit(launcher) {
  if (typeof launcher?.once !== 'function') return { failure: null };
  const watch = { failure: null };
  launcher.once('error', (err) => (watch.failure = `the server process did not start (${err.message})`));
  launcher.once('exit', (code, signal) => {
    if (code !== 0) watch.failure = signal ? `the server was stopped by ${signal}` : `the server exited with code ${code}`;
  });
  return watch;
}

const noteOnStderr = (message) => process.stderr.write(`screen-spec: ${message}\n`);

/**
 * Returns the port and bridge key of a local server running `version` or a newer one (and its
 * launcher's pid), starting one if needed.
 *
 * An older server is stopped and replaced. A newer one is used as it is, with a note through
 * `notice`: after `screen-spec upgrade` the launcher this process spawns runs the new code, while
 * a harness session keeps the bridge it started with; stopping the newer server would stop it for
 * every other session too, and the next start would bring the same version back. Throws an Error
 * whose message says why, in words for a person.
 */
export async function ensureServer(
  paths,
  { version, spawnLauncher = spawnLauncherProcess, timeoutMs = START_TIMEOUT_MS, intervalMs = POLL_MS, notice = noteOnStderr } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let replaced = false;
  let spawned = false;
  let watch = { failure: null };
  for (;;) {
    const status = await serverStatus(paths);
    const order = status.running ? compareVersions(status.version, version) : null;
    if (status.running && (status.version === version || order === 1)) {
      const { key, pid } = readState(paths) ?? {};
      if (!key) throw new Error('server.json has no bridge key');
      if (status.version !== version) {
        notice(`the running server (${status.version}) is newer than this bridge (${version}); using it. Restart the agent session to run the new bridge too.`);
      }
      return { port: status.port, key, pid };
    }
    if (status.running) {
      if (replaced) throw new Error(`screen-spec ${status.version} started in place of ${version}`);
      await stopServer(paths);
      replaced = true;
      spawned = false;
      continue;
    }
    if (watch.failure) throw new Error(watch.failure);
    // A live lock holder is a launcher still starting: wait for it rather than spawn another.
    if (!spawned && !liveLockHolder(paths)) {
      watch = watchExit(spawnLauncher(paths));
      spawned = true;
    }
    if (Date.now() >= deadline) throw new Error(`the server did not answer within ${Math.round(timeoutMs / 1000)} s`);
    await sleep(intervalMs);
  }
}

// Yields each JSON-RPC message in an SSE body: the data: lines of an event, joined, re-serialized
// so it fits on one line.
export async function* sseMessages(body) {
  let buffer = '';
  let data = [];
  const decoder = new TextDecoder();
  const dispatch = function* () {
    if (data.length) yield JSON.parse(data.join('\n'));
    data = [];
  };
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.search(/\r?\n/)) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + (buffer[newline] === '\r' ? 2 : 1));
      if (line === '') yield* dispatch();
      else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
  yield* dispatch();
}

// The server failed a request: no answer, or a non-2xx one. `delivered` is false only when the
// connection was refused, so the request cannot have run.
class ServerFailure extends Error {
  constructor(message, { reason, delivered }) {
    super(message);
    this.reason = reason;
    this.delivered = delivered;
  }
}

/**
 * Relays JSON-RPC between `input`/`output` (one message per line) and the local server, starting
 * it on demand. Resolves once `input` ends and every message read has been answered.
 */
export async function runBridge({
  paths,
  version,
  input = process.stdin,
  output = process.stdout,
  stderr = process.stderr,
  spawnLauncher,
  timeoutMs,
}) {
  const log = (message) => stderr.write(`screen-spec: ${message}\n`);
  const send = (message) => output.write(`${JSON.stringify(message)}\n`);

  let server = null; // { port, key, pid } of the server in use
  let sessionId = null;
  let lastFailure = null; // { at, error }: answers every message that was waiting when it happened

  // Whether server.json still names the server in use, its launcher alive and holding the lock.
  // Read from files only: the key is sent nowhere until this holds, so it never reaches whatever
  // bound the port after the server stopped.
  const stillServing = () => {
    const state = readState(paths);
    return state?.port === server.port && state.pid === server.pid && liveLockHolder(paths) === server.pid;
  };

  async function connect(arrivedAt) {
    if (server && !stillServing()) {
      // The idle shutdown, a crash or `screen-spec stop`. A new server knows nothing of the old session.
      log('the server stopped; starting it again');
      server = null;
      sessionId = null;
    }
    if (server) return server;
    if (lastFailure && arrivedAt <= lastFailure.at) throw lastFailure.error;
    try {
      server = await ensureServer(paths, { version, spawnLauncher, timeoutMs, notice: log });
      return server;
    } catch (err) {
      const error = new Error(`Screen-spec could not start: ${err.message}. Run "screen-spec logs".`);
      lastFailure = { at: Date.now(), error };
      throw error;
    }
  }

  async function post(message) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${server.key}`,
    };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    try {
      return await fetch(`http://${LOOPBACK}:${server.port}/api/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify(message),
      });
    } catch (err) {
      const reason = err.cause?.message ?? err.message;
      throw new ServerFailure(`Screen-spec is not answering: ${reason}. Run "screen-spec logs".`, {
        reason,
        delivered: err.cause?.code !== 'ECONNREFUSED',
      });
    }
  }

  // Writes the server's answer to `message`; returns whether the answer carried its id.
  async function relay(message) {
    const res = await post(message);
    const session = res.headers.get('mcp-session-id');
    if (session) sessionId = session;
    if (!res.ok) {
      const text = await res.text();
      let reason = text.trim() || res.statusText;
      try {
        reason = JSON.parse(text).error?.message ?? reason;
      } catch {}
      throw new ServerFailure(`Screen-spec answered ${res.status}: ${reason}`, {
        reason: `${res.status} ${reason}`,
        delivered: true,
      });
    }
    let answered = false;
    const write = (reply) => {
      if (reply?.id !== undefined && reply.id === message.id) answered = true;
      send(reply);
    };
    if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      for await (const reply of sseMessages(res.body)) write(reply);
    } else {
      const text = await res.text();
      if (text.trim()) write(JSON.parse(text));
    }
    return answered;
  }

  async function handle(line, arrivedAt) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: a line on stdin was not JSON' } });
      return;
    }
    const isRequest = typeof message?.method === 'string' && message.id !== undefined && message.id !== null;
    try {
      await connect(arrivedAt);
      let answered;
      try {
        answered = await relay(message);
      } catch (err) {
        if (!(err instanceof ServerFailure)) throw err;
        const status = await serverStatus(paths);
        if (status.running && status.port === server.port) throw err;
        // It stopped after the check in connect(). Send again only what cannot have run there.
        server = null;
        sessionId = null;
        if (err.delivered) throw new Error(`Screen-spec stopped while answering (${err.reason}). Run "screen-spec logs".`);
        log(`the server went away (${err.reason}); starting it again`);
        await connect(Date.now());
        answered = await relay(message);
      }
      if (isRequest && !answered) throw new Error('Screen-spec ended the response without answering');
    } catch (err) {
      log(err.message);
      if (isRequest) send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: err.message } });
    }
  }

  // Strictly in order: each message is answered before the next one is sent.
  let queue = Promise.resolve();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', (line) => {
    const arrivedAt = Date.now();
    queue = queue.then(() => handle(line, arrivedAt));
  });
  await new Promise((resolve) => lines.once('close', resolve));
  await queue;
}
