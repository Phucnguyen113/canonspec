#!/usr/bin/env node
// Writes .canonspec.json, and per-harness MCP config only when asked (--mcp): agents reach
// Canonspec through the canonspec CLI; MCP is for a harness that cannot run it.
// Zero dependencies. Never writes an API key value, only the env var name.
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CONFIG_FILE = ".canonspec.json";
const SERVER_NAME = "spec-tool";
const DEFAULT_KEY_ENV = "SPEC_TOOL_KEY";
const KEY_ENV_RE = /^[A-Z_][A-Z0-9_]*$/;
const HARNESSES = ["claude", "codex", "opencode"];

function normalizeServer(server) {
  if (typeof server !== "string" || !/^https?:\/\//.test(server)) {
    throw new Error("server must be an http(s):// URL");
  }
  let u;
  try {
    u = new URL(server);
  } catch {
    throw new Error("server must be a valid http(s):// URL");
  }
  if (u.username || u.password || server.includes("?") || server.includes("#")) {
    throw new Error("server must be a plain http(s):// URL without credentials, query or fragment");
  }
  return server.replace(/\/+$/, "");
}

function checkKeyEnv(keyEnv) {
  if (typeof keyEnv !== "string" || !KEY_ENV_RE.test(keyEnv)) {
    throw new Error(`keyEnv must match ${KEY_ENV_RE} (an environment variable name, not the key itself)`);
  }
  return keyEnv;
}

// Optional folders (designDir for the screens' HTML designs, qaDir for QA files), relative to the
// repository root and inside it.
function relDirProblem(field, value) {
  if (typeof value !== "string" || !value.trim()) return `${field} must be a non-empty relative path`;
  if (/^([\\/]|[A-Za-z]:)/.test(value)) return `${field} must be relative to the repository, not absolute`;
  if (value.split(/[\\/]/).includes("..")) return `${field} must stay inside the repository (no .. segment)`;
  return null;
}

const QA_ENV_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// QA settings: test environments (name -> URL) and accounts (persona -> login, and optionally the
// NAME of the environment variable holding the password, never the password).
// strict: unknown keys are refused (set-qa-*); reading passes strict: false, so a key a newer kit
// added does not break this one (.canonspec.json is committed on team servers). A password is
// refused either way.
export function qaProblem(qa, { strict = true } = {}) {
  if (!isPlainObject(qa)) return "qa must be an object";
  for (const key of Object.keys(qa)) {
    if (strict && key !== "environments" && key !== "accounts") return `qa has an unknown key: ${key}`;
  }
  if (qa.environments !== undefined) {
    if (!isPlainObject(qa.environments)) return "qa.environments must be an object";
    for (const [name, url] of Object.entries(qa.environments)) {
      if (!QA_ENV_NAME_RE.test(name)) return `qa.environments name "${name}" must match ${QA_ENV_NAME_RE}`;
      if (typeof url !== "string" || !/^https?:\/\//.test(url)) return `qa.environments.${name} must be an http(s):// URL`;
    }
  }
  if (qa.accounts !== undefined) {
    if (!isPlainObject(qa.accounts)) return "qa.accounts must be an object";
    for (const [persona, acc] of Object.entries(qa.accounts)) {
      if (!persona.trim()) return "qa.accounts persona must be a non-empty string";
      if (!isPlainObject(acc)) return `qa.accounts.${persona} must be an object`;
      if (Object.hasOwn(acc, "password")) return "never store a password in .canonspec.json; use passwordEnv (the name of an environment variable)";
      for (const key of Object.keys(acc)) {
        if (strict && key !== "user" && key !== "passwordEnv") return `qa.accounts.${persona} has an unknown key: ${key}`;
      }
      if (typeof acc.user !== "string" || !acc.user.trim()) return `qa.accounts.${persona}.user must be a non-empty string`;
      if (acc.passwordEnv !== undefined && (typeof acc.passwordEnv !== "string" || !KEY_ENV_RE.test(acc.passwordEnv))) {
        return `qa.accounts.${persona}.passwordEnv must match ${KEY_ENV_RE} (an environment variable name)`;
      }
    }
  }
  return null;
}

// Optional: whether the agent runs `canonspec sync` by itself. Missing means false.
function syncProblem(sync) {
  return typeof sync === "boolean" ? null : "sync must be true or false";
}

export function readRepoConfig(repoDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(repoDir, CONFIG_FILE), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const cfg = JSON.parse(text);
  if (!cfg || cfg.version !== 1) throw new Error("unsupported .canonspec.json version");
  if (cfg.mode !== undefined && cfg.mode !== "local") throw new Error('invalid .canonspec.json: mode must be "local" when present');
  if (cfg.mode !== "local") {
    if (typeof cfg.keyEnv !== "string" || !KEY_ENV_RE.test(cfg.keyEnv)) {
      throw new Error(`invalid .canonspec.json: keyEnv must match ${KEY_ENV_RE}`);
    }
    try {
      normalizeServer(cfg.server);
    } catch {
      throw new Error("invalid .canonspec.json: server must be an http(s):// URL");
    }
  }
  if (!Array.isArray(cfg.projects) || cfg.projects.length === 0 || cfg.projects.some((p) => typeof p !== "string" || !p.trim())) {
    throw new Error("invalid .canonspec.json: projects must be a non-empty list of project ids");
  }
  if (cfg.designDir !== undefined) {
    const problem = relDirProblem("designDir", cfg.designDir);
    if (problem) throw new Error(`invalid .canonspec.json: ${problem}`);
  }
  if (cfg.qaDir !== undefined) {
    const problem = relDirProblem("qaDir", cfg.qaDir);
    if (problem) throw new Error(`invalid .canonspec.json: ${problem}`);
  }
  if (cfg.qa !== undefined) {
    const problem = qaProblem(cfg.qa, { strict: false });
    if (problem) throw new Error(`invalid .canonspec.json: ${problem}`);
  }
  if (cfg.sync !== undefined) {
    const problem = syncProblem(cfg.sync);
    if (problem) throw new Error(`invalid .canonspec.json: ${problem}`);
  }
  if (cfg.specUpdateCheck !== undefined && typeof cfg.specUpdateCheck !== "boolean") {
    throw new Error(`invalid .canonspec.json: ${SPEC_UPDATE_CHECK_PROBLEM}`);
  }
  return cfg;
}

const SPEC_UPDATE_CHECK_PROBLEM = "specUpdateCheck must be true or false";

// The designDir, qaDir, qa and specUpdateCheck (the Stop hook's off switch) of the file being
// rewritten, if it has them. An invalid one stops the rewrite: they are the developer's settings,
// so they are neither dropped nor carried over unchecked.
function existingExtras(repoDir) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(repoDir, CONFIG_FILE), "utf8"));
  } catch {
    return {};
  }
  if (!cfg || typeof cfg !== "object") return {};
  const out = {};
  for (const field of ["designDir", "qaDir"]) {
    if (cfg[field] === undefined) continue;
    const problem = relDirProblem(field, cfg[field]);
    if (problem) throw new Error(`the existing ${CONFIG_FILE} has an invalid ${field} (${problem}); fix or remove it, then run this again`);
    out[field] = cfg[field];
  }
  if (cfg.qa !== undefined) {
    const problem = qaProblem(cfg.qa, { strict: false });
    if (problem) throw new Error(`the existing ${CONFIG_FILE} has an invalid qa (${problem}); fix or remove it, then run this again`);
    out.qa = cfg.qa;
  }
  if (cfg.specUpdateCheck !== undefined) {
    if (typeof cfg.specUpdateCheck !== "boolean") {
      throw new Error(`the existing ${CONFIG_FILE} has an invalid specUpdateCheck (${SPEC_UPDATE_CHECK_PROBLEM}); fix or remove it, then run this again`);
    }
    out.specUpdateCheck = cfg.specUpdateCheck;
  }
  return out;
}

// The sync setting of the file being rewritten, if it has one; an invalid one stops the rewrite, as for designDir.
function existingSync(repoDir) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(repoDir, CONFIG_FILE), "utf8"));
  } catch {
    return undefined;
  }
  if (!cfg || typeof cfg !== "object" || cfg.sync === undefined) return undefined;
  const problem = syncProblem(cfg.sync);
  if (problem) throw new Error(`the existing ${CONFIG_FILE} has an invalid sync (${problem}); fix or remove it, then run this again`);
  return cfg.sync;
}

// The sync value to write: the one given, else the existing file's.
function syncToWrite(repoDir, sync) {
  if (sync !== undefined) {
    const problem = syncProblem(sync);
    if (problem) throw new Error(problem);
  }
  return sync !== undefined ? sync : existingSync(repoDir);
}

export function writeRepoConfig(repoDir, { server, keyEnv = DEFAULT_KEY_ENV, projects, sync }) {
  const url = normalizeServer(server);
  checkKeyEnv(keyEnv);
  checkProjects(projects);
  const syncValue = syncToWrite(repoDir, sync);
  const cfg = { version: 1, server: url, keyEnv, projects, ...existingExtras(repoDir), ...(syncValue !== undefined ? { sync: syncValue } : {}) };
  fs.writeFileSync(path.join(repoDir, CONFIG_FILE), JSON.stringify(cfg, null, 2) + "\n");
  return cfg;
}

// Merge into qa of the existing, valid .canonspec.json; every other key and the key order stay.
function updateQa(repoDir, change) {
  const cfg = readRepoConfig(repoDir);
  if (!cfg) throw new Error("no .canonspec.json here; connect the repository first (the setup skill)");
  const qa = change(structuredClone(cfg.qa ?? {}));
  const problem = qaProblem(qa);
  if (problem) throw new Error(problem);
  cfg.qa = qa;
  fs.writeFileSync(path.join(repoDir, CONFIG_FILE), JSON.stringify(cfg, null, 2) + "\n");
  return cfg;
}

export function setQaEnvironment(repoDir, name, url) {
  return updateQa(repoDir, (qa) => ({ ...qa, environments: { ...qa.environments, [name]: url } }));
}

// passwordEnv is optional: without it only the login is saved, and the person types the password.
export function setQaAccount(repoDir, persona, { user, passwordEnv }) {
  const account = passwordEnv === undefined ? { user } : { user, passwordEnv };
  return updateQa(repoDir, (qa) => ({ ...qa, accounts: { ...qa.accounts, [persona]: account } }));
}

function checkProjects(projects) {
  if (!Array.isArray(projects) || projects.length === 0 || projects.some((p) => typeof p !== "string" || !p.trim())) {
    throw new Error("projects must be a non-empty list of project ids");
  }
}

function checkHarnesses(harnesses) {
  if (!Array.isArray(harnesses) || harnesses.some((h) => !HARNESSES.includes(h))) {
    throw new Error(`harnesses must be a list of: ${HARNESSES.join(", ")}`);
  }
}

function gitOut(repoDir, args) {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
}

function isTracked(repoDir) {
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", CONFIG_FILE], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

// Local mode: the file stays on this machine, listed in the repository's info/exclude (never .gitignore).
export function writeLocalRepoConfig(repoDir, { projects, sync }) {
  checkProjects(projects);
  if (isTracked(repoDir)) {
    throw new Error(`this repository already commits ${CONFIG_FILE} (team setup); local mode is not available here`);
  }
  const extras = existingExtras(repoDir);
  const syncValue = syncToWrite(repoDir, sync);
  let exclude;
  try {
    exclude = path.resolve(repoDir, gitOut(repoDir, ["rev-parse", "--git-path", "info/exclude"]));
  } catch {
    throw new Error("local mode needs a git repository; run this inside one");
  }
  const cfg = { version: 1, mode: "local", projects, ...extras, ...(syncValue !== undefined ? { sync: syncValue } : {}) };
  fs.writeFileSync(path.join(repoDir, CONFIG_FILE), JSON.stringify(cfg, null, 2) + "\n");
  let text = "";
  try {
    text = fs.readFileSync(exclude, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (!text.split(/\r?\n/).includes(CONFIG_FILE)) {
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.writeFileSync(exclude, (text === "" || text.endsWith("\n") ? text : text + "\n") + CONFIG_FILE + "\n");
  }
  return cfg;
}

// The command an MCP client runs for the canonspec CLI. A .mjs script (Windows) runs under node from
// PATH with forward slashes (valid for Node on Windows, and safe in TOML, JSON and every shell);
// anything else is a command to run as it is.
export function mcpCommand(cliPath) {
  if (/\.mjs$/i.test(cliPath)) return { command: "node", args: [cliPath.replaceAll("\\", "/"), "mcp"] };
  return { command: cliPath, args: ["mcp"] };
}

// How to start the claude CLI. On Windows an npm install is a .cmd shim that execFile cannot start
// without a shell, so run its cli.js under the current node; a native claude.exe runs as it is.
export function claudeCommand({ platform = process.platform, env = process.env, exists = fs.existsSync, execPath = process.execPath } = {}) {
  const fallback = { command: "claude", args: [] };
  if (platform !== "win32") return fallback;
  const dirs = String(env.PATH ?? env.Path ?? "").split(";").filter(Boolean);
  for (const dir of dirs) {
    const exe = path.win32.join(dir, "claude.exe");
    if (exists(exe)) return { command: exe, args: [] };
  }
  for (const dir of dirs) {
    if (!exists(path.win32.join(dir, "claude.cmd"))) continue;
    const cli = path.win32.join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    if (exists(cli)) return { command: execPath, args: [cli] };
  }
  return fallback;
}

export function keyEnvLine(keyEnv, platform = process.platform) {
  const paste = "<paste key from Settings → API Keys>";
  // Read-Host prompts for the key, so it is typed there and never lands in PowerShell's history.
  if (platform === "win32") return `In PowerShell: [Environment]::SetEnvironmentVariable('${keyEnv}', (Read-Host '${keyEnv}'), 'User')`;
  return `export ${keyEnv}=${paste}`;
}

// Where Codex keeps its user config: $CODEX_HOME when set (Codex itself reads config.toml there),
// else ~/.codex.
export function codexConfigFile({ home = os.homedir(), env = process.env } = {}) {
  return env.CODEX_HOME ? path.join(env.CODEX_HOME, "config.toml") : path.join(home, ".codex", "config.toml");
}

// Local mode MCP: every harness runs the CLI over stdio. Claude's entry is local-scope (per repo, in
// ~/.claude.json) through the claude CLI; codex and opencode have only user-scope files.
export function writeLocalMcpConfigs({
  cliPath, harnesses, repoDir, home = os.homedir(), run = execFileSync,
  platform = process.platform, env = process.env, exists = fs.existsSync,
}) {
  if (typeof cliPath !== "string" || !cliPath.trim()) throw new Error("cliPath must be the path of the canonspec command");
  checkHarnesses(harnesses);
  const written = [];
  const skipped = [];
  const ran = [];
  const mcp = mcpCommand(cliPath);
  for (const h of harnesses) {
    if (h === "claude") {
      const json = JSON.stringify({ type: "stdio", command: mcp.command, args: mcp.args });
      const claude = claudeCommand({ platform, env, exists });
      const add = [...claude.args, "mcp", "add-json", SERVER_NAME, json, "--scope", "local"];
      const opts = { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...(platform === "win32" ? { windowsHide: true } : {}) };
      // add-json fails when the entry exists, so replace it. remove fails when there is none: fine.
      try {
        run(claude.command, [...claude.args, "mcp", "remove", SERVER_NAME, "--scope", "local"], opts);
      } catch {}
      try {
        run(claude.command, add, opts);
        ran.push(`claude mcp add-json ${SERVER_NAME} ... --scope local`);
      } catch (e) {
        const why = e.code === "ENOENT" ? "the claude command was not found" : String(e.stderr || e.message).trim();
        // A script path (Windows) gets `claude mcp add`: no JSON quoting, so it pastes into PowerShell, cmd and Git Bash.
        const addLine = /\.mjs$/i.test(cliPath)
          ? `claude mcp add --scope local ${SERVER_NAME} -- node "${mcp.args[0]}" mcp`
          : `claude mcp add-json ${SERVER_NAME} '${json}' --scope local`;
        skipped.push({
          file: "claude local-scope MCP entry",
          reason: why,
          snippet: `claude mcp remove ${SERVER_NAME} --scope local\n${addLine}`,
        });
      }
    } else if (h === "codex") {
      const file = codexConfigFile({ home, env });
      // A cold start initialises Postgres and runs migrations: more than Codex's 10 s default.
      const block = `[mcp_servers.${SERVER_NAME}]\ncommand = ${JSON.stringify(mcp.command)}\nargs = [${mcp.args.map((x) => JSON.stringify(x)).join(", ")}]\nstartup_timeout_sec = 60\n`;
      const r = mergeToml(file, block);
      if (r.skip) skipped.push({ file, reason: r.skip, snippet: block });
      else if (r.changed) written.push(file);
    } else {
      const file = path.join(home, ".config", "opencode", "opencode.json");
      const entry = { type: "local", command: [mcp.command, ...mcp.args], enabled: true };
      const r = mergeJson(file, "mcp", entry);
      if (r.skip) skipped.push({ file, reason: r.skip, snippet: JSON.stringify({ mcp: { [SERVER_NAME]: entry } }, null, 2) });
      else written.push(file);
    }
  }
  return { written, skipped, ran };
}

function entries(mcpUrl, keyEnv) {
  return {
    claude: { type: "http", url: mcpUrl, headers: { Authorization: `Bearer \${${keyEnv}:-}` } },
    opencode: { type: "remote", url: mcpUrl, enabled: true, headers: { Authorization: `Bearer {env:${keyEnv}}` } },
  };
}

function tomlBlock(mcpUrl, keyEnv) {
  return `[mcp_servers.${SERVER_NAME}]\nurl = ${JSON.stringify(mcpUrl)}\nbearer_token_env_var = ${JSON.stringify(keyEnv)}\n`;
}

// Merge our entry into a JSON file under `key`. Returns "written" | "unchanged" | skipped info.
function mergeJson(file, key, entry) {
  let doc = {};
  let existed = true;
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    existed = false;
  }
  if (existed && raw.trim() !== "") {
    try {
      doc = JSON.parse(raw);
    } catch {
      return { skip: "not plain JSON (comments or syntax error); left untouched" };
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      return { skip: "top level is not a JSON object; left untouched" };
    }
  }
  if (doc[key] !== undefined && (doc[key] === null || typeof doc[key] !== "object" || Array.isArray(doc[key]))) {
    return { skip: `"${key}" is not an object; left untouched` };
  }
  doc[key] = { ...(doc[key] ?? {}), [SERVER_NAME]: entry };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
  return {};
}

const PLAIN_HEADER = new RegExp(`^\\[mcp_servers\\.${SERVER_NAME}\\][ \\t]*(#.*)?\\r?$`, "m");

// Structural guard: rewrite only when the file defines spec-tool solely through the plain
// header. A root-level `mcp_servers = ...` key, or the whole-key token spec-tool on any other
// line (quoted header, subtable, inline/dotted key), makes the file ours-to-leave-alone.
const SPEC_TOOL_TOKEN = new RegExp(`(^|[."'\\s\\[{])${SERVER_NAME}($|[."'\\s\\]=])`);
function hasUnsupportedToml(text) {
  const lines = text.split("\n");
  if (lines.filter((l) => PLAIN_HEADER.test(l)).length > 1) return true;
  return lines.some((line) => {
    if (/^\s*#/.test(line) || PLAIN_HEADER.test(line)) return false;
    return /^\s*["']?mcp_servers["']?\s*(=|\.)/.test(line) || SPEC_TOOL_TOKEN.test(line);
  });
}

// Returns { skip } if the file must be left alone, else { changed }.
function mergeToml(file, block) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (hasUnsupportedToml(text)) {
    return { skip: "spec-tool is already defined in a form this script does not rewrite; left untouched" };
  }
  const m = PLAIN_HEADER.exec(text);
  let next;
  if (m) {
    const bodyStart = m.index + m[0].length;
    const nh = /\n\[/.exec(text.slice(bodyStart));
    const end = nh ? bodyStart + nh.index + 1 : text.length;
    // The section ends after its last key line; blank lines and comments that precede the
    // next header belong to what follows and are kept.
    let cut = bodyStart;
    for (const line of text.slice(bodyStart, end).matchAll(/\n([^\n]*)/g)) {
      if (line[1].trim() !== "" && !/^\s*#/.test(line[1])) cut = bodyStart + line.index + line[0].length;
    }
    next = text.slice(0, m.index) + block + text.slice(cut + 1);
  } else if (text.trim() === "") {
    next = block;
  } else {
    next = text.replace(/\s*$/, "\n\n") + block;
  }
  if (next === text) return { changed: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return { changed: true };
}

export function writeMcpConfigs(repoDir, { server, keyEnv = DEFAULT_KEY_ENV, harnesses }) {
  const mcpUrl = normalizeServer(server) + "/api/mcp";
  checkKeyEnv(keyEnv);
  checkHarnesses(harnesses);
  const e = entries(mcpUrl, keyEnv);
  const written = [];
  const skipped = [];
  for (const h of harnesses) {
    if (h === "codex") {
      const block = tomlBlock(mcpUrl, keyEnv);
      const r = mergeToml(path.join(repoDir, ".codex", "config.toml"), block);
      if (r.skip) skipped.push({ file: ".codex/config.toml", reason: r.skip, snippet: block });
      else if (r.changed) written.push(".codex/config.toml");
      continue;
    }
    const [file, key] = h === "claude" ? [".mcp.json", "mcpServers"] : ["opencode.json", "mcp"];
    const r = mergeJson(path.join(repoDir, file), key, e[h]);
    if (r.skip) {
      skipped.push({
        file,
        reason: r.skip,
        snippet: JSON.stringify({ [key]: { [SERVER_NAME]: e[h] } }, null, 2),
      });
    } else {
      written.push(file);
    }
  }
  return { written, skipped };
}

// ---- list-projects: read the projects a team server's key can see ---------------------------
// The key is read from the environment by this process and only ever sent to the server: it is
// never printed, and any server text echoed back has it replaced by ***.

const REPLY_TIMEOUT_MS = 30_000;
const ECHO_LIMIT = 200;

function redact(text, key) {
  return String(text).replaceAll(key, "***");
}

// The JSON-RPC messages of a text/event-stream body: each event's data lines joined.
function sseMessages(text) {
  const out = [];
  let data = [];
  for (const line of text.split(/\r?\n/)) {
    if (line === "") {
      if (data.length) out.push(JSON.parse(data.join("\n")));
      data = [];
    } else if (line.startsWith("data:")) {
      data.push(line.slice(line[5] === " " ? 6 : 5));
    }
  }
  if (data.length) out.push(JSON.parse(data.join("\n")));
  return out;
}

// One stateless tools/call (no initialize handshake). Returns [{ id, name }].
export async function listProjects({ server, keyEnv = DEFAULT_KEY_ENV, env = process.env, fetchImpl = globalThis.fetch }) {
  const base = normalizeServer(server);
  checkKeyEnv(keyEnv);
  const key = env[keyEnv];
  if (!key) throw new Error(`Environment variable ${keyEnv} is not set in this shell. Set it, restart the agent, and try again.`);
  const fail = (text) => new Error(redact(text, key));
  let res;
  let body;
  try {
    res = await fetchImpl(`${base}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_projects", arguments: {} } }),
      signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
    });
    body = await res.text();
  } catch (e) {
    const why = e.name === "TimeoutError" ? `no answer within ${REPLY_TIMEOUT_MS / 1000} seconds` : e.cause?.code ?? e.message;
    throw fail(`Could not reach ${base}: ${why}`);
  }
  if (res.status === 401) throw new Error(`The server refused the key in ${keyEnv}.`);
  if (!res.ok) throw fail(`The server answered ${res.status}: ${redact(body.trim(), key).slice(0, ECHO_LIMIT)}`);
  let reply;
  try {
    const sse = (res.headers.get("content-type") ?? "").startsWith("text/event-stream");
    reply = sse ? sseMessages(body).find((m) => m && m.id === 1) : JSON.parse(body);
  } catch {
    throw fail(`The server's answer was not JSON: ${redact(body.trim(), key).slice(0, ECHO_LIMIT)}`);
  }
  if (!reply) throw new Error("The server ended the response without answering.");
  if (reply.error) throw fail(`The server answered an error: ${redact(reply.error.message ?? JSON.stringify(reply.error), key).slice(0, ECHO_LIMIT)}`);
  const result = reply.result ?? {};
  if (result.isError) {
    const text = (result.content ?? []).map((c) => c.text).join(" ") || "list_projects failed";
    throw fail(`list_projects failed: ${redact(text, key).slice(0, ECHO_LIMIT)}`);
  }
  let projects;
  try {
    projects = (result.structuredContent ?? JSON.parse(result.content[0].text)).projects;
  } catch {}
  if (!Array.isArray(projects)) throw new Error("The server's answer has no project list.");
  return projects.map((p) => ({ id: String(p.id), name: String(p.name) }));
}

async function mainListProjects(a) {
  const projects = await listProjects({ server: a.server, keyEnv: a.keyEnv ?? DEFAULT_KEY_ENV });
  if (a.json) console.log(JSON.stringify({ projects }));
  else console.log(projects.length ? projects.map((p) => `${p.id}  ${p.name}`).join("\n") : "No projects yet");
}

function isMain() {
  try {
    return fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const out = { projects: [], harness: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--server") out.server = val();
    else if (a === "--project") out.projects.push(val());
    else if (a === "--key-env") out.keyEnv = val();
    else if (a === "--mcp" || a === "--harness") out.harness = val(); // --harness: the old name
    else if (a === "--cli") out.cli = val();
    else if (a === "--name") out.name = val();
    else if (a === "--url") out.url = val();
    else if (a === "--persona") out.persona = val();
    else if (a === "--user") out.user = val();
    else if (a === "--password-env") out.passwordEnv = val();
    else if (a === "--sync") {
      const v = val();
      if (v !== "yes" && v !== "no") throw new Error("--sync must be yes or no");
      out.sync = v === "yes";
    } else if (a === "--json") out.json = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function mainLocal(a) {
  const harnesses = a.harness.split(",").map((s) => s.trim()).filter(Boolean);
  // Validate everything before writing anything.
  if (!a.cli) throw new Error("--cli <path of the canonspec command> is required");
  checkProjects(a.projects);
  checkHarnesses(harnesses);
  const repoDir = process.cwd();
  writeLocalRepoConfig(repoDir, { projects: a.projects, sync: a.sync });
  console.log(`written: ${CONFIG_FILE} (local, listed in .git/info/exclude)`);
  const r = writeLocalMcpConfigs({ cliPath: a.cli, harnesses, repoDir });
  for (const f of r.written) console.log(`written: ${f}`);
  for (const c of r.ran) console.log(`ran: ${c}`);
  for (const s of r.skipped) {
    console.log(`skipped: ${s.file} (${s.reason}). Add this yourself:\n${s.snippet}`);
  }
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!["init", "init-local", "list-projects", "set-qa-env", "set-qa-account"].includes(cmd)) {
    throw new Error(
      "usage: config.mjs init --server <url> --project <id> [--project <id>...] [--key-env NAME] [--mcp claude,codex,opencode] [--sync yes|no]\n" +
        "       config.mjs init-local --cli <path> --project <id> [--project <id>...] [--mcp claude,codex,opencode] [--sync yes|no]\n" +
        "       config.mjs list-projects --server <url> [--key-env NAME] [--json]\n" +
        "       config.mjs set-qa-env --name <name> --url <url>\n" +
        "       config.mjs set-qa-account --persona <name> --user <login> [--password-env <NAME>]",
    );
  }
  const a = parseArgs(rest);
  if (cmd === "list-projects") return mainListProjects(a);
  if (cmd === "set-qa-env") {
    if (!a.name || !a.url) throw new Error("set-qa-env needs --name and --url");
    setQaEnvironment(process.cwd(), a.name, a.url);
    return console.log(`written: ${CONFIG_FILE}`);
  }
  if (cmd === "set-qa-account") {
    if (!a.persona || !a.user) throw new Error("set-qa-account needs --persona and --user (--password-env is optional)");
    setQaAccount(process.cwd(), a.persona, { user: a.user, passwordEnv: a.passwordEnv });
    return console.log(`written: ${CONFIG_FILE}`);
  }
  if (a.json) throw new Error("unknown argument: --json");
  if (cmd === "init-local") return mainLocal(a);
  const keyEnv = a.keyEnv ?? DEFAULT_KEY_ENV;
  const harnesses = a.harness.split(",").map((s) => s.trim()).filter(Boolean);
  // Validate everything before writing anything.
  normalizeServer(a.server);
  checkKeyEnv(keyEnv);
  if (a.projects.length === 0) throw new Error("projects must be a non-empty list of project ids");
  if (harnesses.some((h) => !HARNESSES.includes(h))) {
    throw new Error(`harnesses must be a list of: ${HARNESSES.join(", ")}`);
  }
  const repoDir = process.cwd();
  writeRepoConfig(repoDir, { server: a.server, keyEnv, projects: a.projects, sync: a.sync });
  const r = writeMcpConfigs(repoDir, { server: a.server, keyEnv, harnesses });
  console.log(`written: ${CONFIG_FILE}`);
  for (const f of r.written) console.log(`written: ${f}`);
  for (const s of r.skipped) {
    console.log(`skipped: ${s.file} (${s.reason}). Add this yourself:\n${s.snippet}`);
  }
  console.log(keyEnvLine(keyEnv));
}

if (isMain()) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
