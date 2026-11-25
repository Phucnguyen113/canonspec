import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  readRepoConfig,
  writeRepoConfig,
  writeMcpConfigs,
  writeLocalRepoConfig,
  writeLocalMcpConfigs,
  codexConfigFile,
  mcpCommand,
  claudeCommand,
  keyEnvLine,
  qaProblem,
  setQaEnvironment,
  setQaAccount,
} from "../../plugins/canonspec/skills/setup/scripts/config.mjs";

const SERVER = "https://spec.example.com";

async function tmp() {
  return fs.mkdtemp(path.join(os.tmpdir(), "ss-config-"));
}
const read = (dir, f) => fs.readFile(path.join(dir, f), "utf8");
const exists = (dir, f) => fs.access(path.join(dir, f)).then(() => true, () => false);

test("readRepoConfig returns null on an empty dir", async () => {
  assert.equal(readRepoConfig(await tmp()), null);
});

test("readRepoConfig throws on unsupported version", async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify({ version: 2 }));
  assert.throws(() => readRepoConfig(dir), /unsupported \.canonspec\.json version/);
});

test("writeRepoConfig writes the documented shape and round-trips", async () => {
  const dir = await tmp();
  const cfg = writeRepoConfig(dir, { server: `${SERVER}/`, projects: ["p1", "p2"] });
  assert.deepEqual(cfg, { version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["p1", "p2"] });
  assert.deepEqual(JSON.parse(await read(dir, ".canonspec.json")), cfg);
  assert.deepEqual(readRepoConfig(dir), cfg);
});

test("writeRepoConfig validates before writing", async () => {
  const dir = await tmp();
  assert.throws(() => writeRepoConfig(dir, { server: "ftp://x", projects: ["a"] }), /server/);
  assert.throws(() => writeRepoConfig(dir, { server: SERVER, projects: [] }), /projects/);
  assert.throws(() => writeRepoConfig(dir, { server: SERVER, keyEnv: "xfs_C7Fc", projects: ["a"] }), /keyEnv/);
  assert.equal(await exists(dir, ".canonspec.json"), false);
});

test(".mcp.json gets spec-tool and keeps other servers", async () => {
  const dir = await tmp();
  await fs.writeFile(
    path.join(dir, ".mcp.json"),
    JSON.stringify({ mcpServers: { other: { command: "x" } }, extra: 1 }),
  );
  const r = writeMcpConfigs(dir, { server: `${SERVER}/`, keyEnv: "SPEC_TOOL_KEY", harnesses: ["claude"] });
  assert.deepEqual(r.written, [".mcp.json"]);
  const j = JSON.parse(await read(dir, ".mcp.json"));
  assert.deepEqual(j.mcpServers.other, { command: "x" });
  assert.equal(j.extra, 1);
  assert.deepEqual(j.mcpServers["spec-tool"], {
    type: "http",
    url: `${SERVER}/api/mcp`,
    headers: { Authorization: "Bearer ${SPEC_TOOL_KEY:-}" },
  });
});

test(".mcp.json uses the custom keyEnv with an empty default", async () => {
  const dir = await tmp();
  writeMcpConfigs(dir, { server: SERVER, keyEnv: "MY_KEY", harnesses: ["claude"] });
  const j = JSON.parse(await read(dir, ".mcp.json"));
  assert.equal(j.mcpServers["spec-tool"].headers.Authorization, "Bearer ${MY_KEY:-}");
});

test("invalid .mcp.json is skipped, not overwritten", async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, ".mcp.json"), "{ nope");
  const r = writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["claude"] });
  assert.equal(r.skipped.length, 1);
  assert.equal(await read(dir, ".mcp.json"), "{ nope");
});

test("codex config: creates, replaces own block only, idempotent", async () => {
  const dir = await tmp();
  await fs.mkdir(path.join(dir, ".codex"));
  const before =
    '[model]\nname = "x"\n\n[mcp_servers.spec-tool]\nurl = "http://old/api/mcp"\n\n[mcp_servers.other]\nurl = "http://o"\n';
  await fs.writeFile(path.join(dir, ".codex/config.toml"), before);
  const opts = { server: SERVER, keyEnv: "MY_KEY", harnesses: ["codex"] };
  const r = writeMcpConfigs(dir, opts);
  assert.deepEqual(r.written, [".codex/config.toml"]);
  const after = await read(dir, ".codex/config.toml");
  assert.match(after, /\[mcp_servers\.spec-tool\]\nurl = "https:\/\/spec\.example\.com\/api\/mcp"\nbearer_token_env_var = "MY_KEY"\n/);
  assert.ok(!after.includes("http://old"));
  assert.ok(after.startsWith('[model]\nname = "x"\n\n'));
  assert.ok(after.endsWith('[mcp_servers.other]\nurl = "http://o"\n'));
  assert.deepEqual(writeMcpConfigs(dir, opts).written, []);
  assert.equal(await read(dir, ".codex/config.toml"), after);
});

test("codex config is created when missing and appended when block absent", async () => {
  const dir = await tmp();
  writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["codex"] });
  assert.match(await read(dir, ".codex/config.toml"), /^\[mcp_servers\.spec-tool\]\nurl = /);
  const dir2 = await tmp();
  await fs.mkdir(path.join(dir2, ".codex"));
  await fs.writeFile(path.join(dir2, ".codex/config.toml"), "a = 1");
  writeMcpConfigs(dir2, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["codex"] });
  const t = await read(dir2, ".codex/config.toml");
  assert.ok(t.startsWith("a = 1\n\n[mcp_servers.spec-tool]\n"));
});

test("opencode.json gets spec-tool and keeps existing entries", async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, "opencode.json"), JSON.stringify({ mcp: { keep: { type: "local" } } }));
  const r = writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["opencode"] });
  assert.deepEqual(r.written, ["opencode.json"]);
  const j = JSON.parse(await read(dir, "opencode.json"));
  assert.deepEqual(j.mcp.keep, { type: "local" });
  assert.deepEqual(j.mcp["spec-tool"], {
    type: "remote",
    url: `${SERVER}/api/mcp`,
    enabled: true,
    headers: { Authorization: "Bearer {env:SPEC_TOOL_KEY}" },
  });
});

test("opencode.json with comments is untouched and reported as skipped", async () => {
  const dir = await tmp();
  const original = '{\n  // my comment\n  "mcp": {}\n}\n';
  await fs.writeFile(path.join(dir, "opencode.json"), original);
  const r = writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["opencode"] });
  assert.deepEqual(r.written, []);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].file, "opencode.json");
  assert.ok(r.skipped[0].reason.length > 0);
  assert.ok(r.skipped[0].snippet.includes("spec-tool"));
  assert.ok(r.skipped[0].snippet.includes("{env:SPEC_TOOL_KEY}"));
  assert.equal(await read(dir, "opencode.json"), original);
});

test("bad keyEnv or server throws before any file is written", async () => {
  const dir = await tmp();
  const all = ["claude", "codex", "opencode"];
  assert.throws(() => writeMcpConfigs(dir, { server: SERVER, keyEnv: "xfs_C7Fc", harnesses: all }), /keyEnv/);
  assert.throws(() => writeMcpConfigs(dir, { server: "spec.example.com", keyEnv: "SPEC_TOOL_KEY", harnesses: all }), /server/);
  assert.throws(() => writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["vim"] }), /harness/);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("codex: header with trailing comment is replaced", async () => {
  const dir = await tmp();
  await fs.mkdir(path.join(dir, ".codex"));
  await fs.writeFile(path.join(dir, ".codex/config.toml"), '[mcp_servers.spec-tool] # mine\nurl = "http://old"\n');
  const r = writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["codex"] });
  assert.deepEqual(r.written, [".codex/config.toml"]);
  const t = await read(dir, ".codex/config.toml");
  assert.ok(!t.includes("http://old") && !t.includes("# mine"));
});

for (const [name, body] of [
  ["quoted header", '[mcp_servers."spec-tool"]\nurl = "http://old"\n'],
  ["inline table", '[mcp_servers]\nspec-tool = { url = "http://old" }\n'],
  ["dotted key", 'mcp_servers.spec-tool.url = "http://old"\n'],
  ["root inline quoted", 'mcp_servers = { "spec-tool" = { url = "http://old" } }\n'],
  ["root inline bare", 'mcp_servers = { spec-tool = { url = "http://old" } }\n'],
  ["single-quoted header", "[mcp_servers.'spec-tool']\nurl = \"http://old\"\n"],
  ["double-quoted root key", '"mcp_servers" = { other = { url = "http://o" } }\n'],
  ["single-quoted root key", "'mcp_servers' = { other = { url = \"http://o\" } }\n"],
  ["quoted dotted root key", '"mcp_servers".x = 1\n'],
  ["duplicate plain headers", '[mcp_servers.spec-tool]\nurl = "a"\n\n[mcp_servers.spec-tool]\nurl = "b"\n'],
  ["subtable", '[mcp_servers.spec-tool]\nurl = "http://old"\n\n[mcp_servers.spec-tool.env]\nA = "b"\n'],
]) {
  test(`codex: ${name} is left untouched and reported as skipped`, async () => {
    const dir = await tmp();
    await fs.mkdir(path.join(dir, ".codex"));
    await fs.writeFile(path.join(dir, ".codex/config.toml"), body);
    const r = writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["codex"] });
    assert.deepEqual(r.written, []);
    assert.equal(r.skipped.length, 1);
    assert.equal(r.skipped[0].file, ".codex/config.toml");
    assert.ok(r.skipped[0].snippet.includes("[mcp_servers.spec-tool]"));
    assert.equal(await read(dir, ".codex/config.toml"), body);
  });
}

test("readRepoConfig validates keyEnv, server and projects without echoing keyEnv", async () => {
  const good = { version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"] };
  const cases = [
    [{ ...good, keyEnv: "xfs_C7Fc" }, /keyEnv/],
    [{ ...good, keyEnv: undefined }, /keyEnv/],
    [{ ...good, server: "nope" }, /server/],
    [{ ...good, projects: [] }, /projects/],
  ];
  for (const [cfg, re] of cases) {
    const dir = await tmp();
    await fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify(cfg));
    assert.throws(() => readRepoConfig(dir), (e) => re.test(e.message) && !e.message.includes("xfs_"));
  }
});

test("CLI works when invoked through a symlink", async () => {
  const dir = await tmp();
  const script = fileURLToPath(new URL("../../plugins/canonspec/skills/setup/scripts/config.mjs", import.meta.url));
  const link = path.join(dir, "link.mjs");
  await fs.symlink(script, link);
  const repo = path.join(dir, "repo");
  await fs.mkdir(repo);
  const out = execFileSync(process.execPath, [link, "init", "--server", SERVER, "--project", "p1"], { cwd: repo, encoding: "utf8" });
  assert.match(out, /export SPEC_TOOL_KEY=/);
  assert.equal(readRepoConfig(repo).projects[0], "p1");
  // No MCP entry by default: agents reach Canonspec through the CLI.
  assert.equal(await exists(repo, ".mcp.json"), false);
  execFileSync(process.execPath, [link, "init", "--server", SERVER, "--project", "p1", "--mcp", "claude"], { cwd: repo, encoding: "utf8" });
  assert.equal(await exists(repo, ".mcp.json"), true);
});

test("codex: other-spec-tool is a different key and does not block", async () => {
  const dir = await tmp();
  await fs.mkdir(path.join(dir, ".codex"));
  await fs.writeFile(path.join(dir, ".codex/config.toml"), '[mcp_servers.other-spec-tool]\nurl = "http://o"\n');
  const r = writeMcpConfigs(dir, { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["codex"] });
  assert.deepEqual(r.written, [".codex/config.toml"]);
  const t = await read(dir, ".codex/config.toml");
  assert.ok(t.includes("[mcp_servers.other-spec-tool]") && t.includes("[mcp_servers.spec-tool]\n"));
});

test("importing the module with a nonexistent argv[1] does not throw", () => {
  const script = fileURLToPath(new URL("../../plugins/canonspec/skills/setup/scripts/config.mjs", import.meta.url));
  execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(script)})`, "/nonexistent/x"]);
});

test("codex: comments and blank lines before the next header survive a reconfigure", async () => {
  const dir = await tmp();
  await fs.mkdir(path.join(dir, ".codex"));
  const before =
    '[mcp_servers.spec-tool]\nurl = "http://old"\n\n# note about other\n[mcp_servers.other]\nurl = "http://o"\n';
  await fs.writeFile(path.join(dir, ".codex/config.toml"), before);
  const opts = { server: SERVER, keyEnv: "SPEC_TOOL_KEY", harnesses: ["codex"] };
  writeMcpConfigs(dir, opts);
  const after = await read(dir, ".codex/config.toml");
  assert.ok(!after.includes("http://old"));
  assert.ok(after.endsWith('bearer_token_env_var = "SPEC_TOOL_KEY"\n\n# note about other\n[mcp_servers.other]\nurl = "http://o"\n'), after);
  assert.deepEqual(writeMcpConfigs(dir, opts).written, []);
  assert.equal(await read(dir, ".codex/config.toml"), after);
});

test("server URL with userinfo, query or hash is rejected", async () => {
  const dir = await tmp();
  for (const server of [
    "https://user:pass@spec.example.com",
    "https://user@spec.example.com",
    "https://spec.example.com/?token=x",
    "https://spec.example.com/#frag",
    "https://spec.example.com/?",
  ]) {
    assert.throws(() => writeRepoConfig(dir, { server, projects: ["a"] }), /server/, server);
    assert.throws(() => writeMcpConfigs(dir, { server, harnesses: ["claude"] }), /server/, server);
  }
  assert.deepEqual(await fs.readdir(dir), []);
});

test("designDir: a relative path is kept and read back", async () => {
  const dir = await tmp();
  const cfg = { version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"], designDir: "docs/design" };
  await fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify(cfg));
  assert.equal(readRepoConfig(dir).designDir, "docs/design");
});

test("designDir: a '..' segment, an absolute path or an empty value is refused", async () => {
  const good = { version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"] };
  for (const designDir of ["../design", "design/../../x", "a\\..\\b", "..", "/abs/design", "C:\\design", "\\\\host\\share", "", "  ", 3]) {
    const dir = await tmp();
    await fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify({ ...good, designDir }));
    assert.throws(() => readRepoConfig(dir), /designDir/, JSON.stringify(designDir));
  }
  const dir = await tmp();
  await fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify({ ...good, designDir: "design..v2/screens" }));
  assert.equal(readRepoConfig(dir).designDir, "design..v2/screens");
});

test("writeRepoConfig keeps an existing designDir when it rewrites the file", async () => {
  const dir = await tmp();
  await fs.writeFile(
    path.join(dir, ".canonspec.json"),
    JSON.stringify({ version: 1, server: "https://old.example.com", keyEnv: "OLD_KEY", projects: ["old"], designDir: "ui/designs" }),
  );
  const cfg = writeRepoConfig(dir, { server: SERVER, projects: ["p1"] });
  assert.deepEqual(cfg, { version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["p1"], designDir: "ui/designs" });
  assert.deepEqual(readRepoConfig(dir), cfg);
});

test("writeRepoConfig refuses to rewrite over an invalid designDir instead of dropping it", async () => {
  const dir = await tmp();
  const before = JSON.stringify({ version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"], designDir: "../outside" });
  await fs.writeFile(path.join(dir, ".canonspec.json"), before);
  assert.throws(() => writeRepoConfig(dir, { server: SERVER, projects: ["p1"] }), /designDir/);
  assert.equal(await read(dir, ".canonspec.json"), before);
});

const CONFIG_SCRIPT = fileURLToPath(new URL("../../plugins/canonspec/skills/setup/scripts/config.mjs", import.meta.url));
const runConfig = (cwd, args) => execFileSync(process.execPath, [CONFIG_SCRIPT, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("sync: init --sync yes writes true, a rerun without --sync keeps it, --sync no flips it", async () => {
  const dir = await tmp();
  const init = (...extra) => runConfig(dir, ["init", "--server", SERVER, "--project", "p1", "--harness", "claude", ...extra]);
  init("--sync", "yes");
  assert.equal(JSON.parse(await read(dir, ".canonspec.json")).sync, true);
  init();
  assert.equal(readRepoConfig(dir).sync, true);
  init("--sync", "no");
  assert.equal(readRepoConfig(dir).sync, false);
});

test("sync: not written unless asked for", async () => {
  const dir = await tmp();
  assert.equal("sync" in writeRepoConfig(dir, { server: SERVER, projects: ["p1"] }), false);
});

test("sync: field order is designDir then sync", async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify({ version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"], designDir: "d" }));
  writeRepoConfig(dir, { server: SERVER, projects: ["a"], sync: true });
  assert.deepEqual(Object.keys(JSON.parse(await read(dir, ".canonspec.json"))), ["version", "server", "keyEnv", "projects", "designDir", "sync"]);
});

test("sync: --sync maybe is an error and nothing is written", async () => {
  const dir = await tmp();
  assert.throws(() => runConfig(dir, ["init", "--server", SERVER, "--project", "p1", "--sync", "maybe"]), /--sync must be yes or no/);
  assert.equal(await exists(dir, ".canonspec.json"), false);
  assert.throws(() => runConfig(dir, ["init-local", "--cli", CLI, "--project", "p1", "--sync", "true"]), /--sync must be yes or no/);
  assert.equal(await exists(dir, ".canonspec.json"), false);
});

test("sync: a non-boolean value in the file is refused on read, and stops a rewrite", async () => {
  const dir = await tmp();
  const before = JSON.stringify({ version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"], sync: "yes" });
  await fs.writeFile(path.join(dir, ".canonspec.json"), before);
  assert.throws(() => readRepoConfig(dir), /invalid \.canonspec\.json: sync must be true or false/);
  assert.throws(() => writeRepoConfig(dir, { server: SERVER, projects: ["p1"] }), /invalid sync/);
  assert.equal(await read(dir, ".canonspec.json"), before);
  // An explicit value repairs the file instead of being blocked by the bad one.
  assert.equal(writeRepoConfig(dir, { server: SERVER, projects: ["p1"], sync: true }).sync, true);
  assert.equal(readRepoConfig(dir).sync, true);
  assert.throws(() => writeRepoConfig(dir, { server: SERVER, projects: ["p1"], sync: "yes" }), /sync must be true or false/);
});

// ---- local mode ----
const CLI = "/home/u/.canonspec/runtime/node_modules/.bin/canonspec";
const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
test("specUpdateCheck: a reconfigure keeps it (team and local)", async () => {
  const dir = await tmp();
  await fs.writeFile(
    path.join(dir, ".canonspec.json"),
    JSON.stringify({ version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"], specUpdateCheck: false }),
  );
  const cfg = writeRepoConfig(dir, { server: SERVER, projects: ["p1"] });
  assert.equal(cfg.specUpdateCheck, false);
  assert.equal(JSON.parse(await read(dir, ".canonspec.json")).specUpdateCheck, false);
  assert.equal(readRepoConfig(dir).specUpdateCheck, false);

  const local = await gitRepo();
  await fs.writeFile(path.join(local, ".canonspec.json"), JSON.stringify({ version: 1, mode: "local", projects: ["a"], specUpdateCheck: false }));
  assert.equal(writeLocalRepoConfig(local, { projects: ["p1"] }).specUpdateCheck, false);
  assert.equal(JSON.parse(await read(local, ".canonspec.json")).specUpdateCheck, false);
});

test("specUpdateCheck: a non-boolean value is refused on read, and stops a rewrite", async () => {
  const dir = await tmp();
  const before = JSON.stringify({ version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"], specUpdateCheck: "no" });
  await fs.writeFile(path.join(dir, ".canonspec.json"), before);
  assert.throws(() => readRepoConfig(dir), /specUpdateCheck/);
  assert.throws(() => writeRepoConfig(dir, { server: SERVER, projects: ["p1"] }), /specUpdateCheck/);
  assert.equal(await read(dir, ".canonspec.json"), before);
});

async function gitRepo() {
  const dir = await tmp();
  git(dir, "init", "-q");
  return dir;
}
const excludeFile = (dir) => path.resolve(dir, git(dir, "rev-parse", "--git-path", "info/exclude").trim());

test("local config is written and excluded from git, not .gitignore", async () => {
  const dir = await gitRepo();
  const cfg = writeLocalRepoConfig(dir, { projects: ["p1"] });
  assert.deepEqual(cfg, { version: 1, mode: "local", projects: ["p1"] });
  assert.deepEqual(JSON.parse(await read(dir, ".canonspec.json")), cfg);
  writeLocalRepoConfig(dir, { projects: ["p1"] });
  const lines = (await fs.readFile(excludeFile(dir), "utf8")).split("\n").filter((l) => l === ".canonspec.json");
  assert.equal(lines.length, 1);
  assert.equal(await exists(dir, ".gitignore"), false);
  assert.equal(git(dir, "status", "--porcelain"), "");
});

test("local config carries over a valid designDir and works in a worktree", async () => {
  const dir = await gitRepo();
  git(dir, "-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i");
  const wt = path.join(await tmp(), "wt");
  git(dir, "worktree", "add", "-q", wt);
  await fs.writeFile(path.join(wt, ".canonspec.json"), JSON.stringify({ version: 1, mode: "local", projects: ["a"], designDir: "design" }));
  const cfg = writeLocalRepoConfig(wt, { projects: ["p1"] });
  assert.equal(cfg.designDir, "design");
  assert.match(await fs.readFile(excludeFile(wt), "utf8"), /^\.canonspec\.json$/m);
});

test("local config refuses when .canonspec.json is committed", async () => {
  const dir = await gitRepo();
  await fs.writeFile(path.join(dir, ".canonspec.json"), "{}");
  git(dir, "add", ".canonspec.json");
  git(dir, "-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-q", "-m", "x");
  assert.throws(
    () => writeLocalRepoConfig(dir, { projects: ["p1"] }),
    /this repository already commits \.canonspec\.json \(team setup\); local mode is not available here/,
  );
  assert.equal(await read(dir, ".canonspec.json"), "{}");
});

test("local config validates projects before writing", async () => {
  const dir = await gitRepo();
  assert.throws(() => writeLocalRepoConfig(dir, { projects: [] }), /projects/);
  assert.equal(await exists(dir, ".canonspec.json"), false);
});

test("claude gets a local-scope stdio entry via claude mcp add-json", async () => {
  const dir = await tmp();
  const home = await tmp();
  const calls = [];
  const run = (cmd, args, opts) => calls.push({ cmd, args, cwd: opts?.cwd });
  const r = writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["claude"], repoDir: dir, home, run });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ["mcp", "remove", "spec-tool", "--scope", "local"]);
  assert.equal(calls[0].cmd, "claude");
  assert.deepEqual(calls[1].args, [
    "mcp", "add-json", "spec-tool",
    JSON.stringify({ type: "stdio", command: CLI, args: ["mcp"] }),
    "--scope", "local",
  ]);
  assert.equal(calls[0].cwd, dir);
  assert.equal(calls[1].cwd, dir);
  assert.equal(r.ran.length, 1);
  assert.deepEqual(r.written, []);
});

test("codex and opencode get user-scope stdio entries", async () => {
  const dir = await tmp();
  const home = await tmp();
  const calls = [];
  const r = writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["codex", "opencode"], repoDir: dir, home, env: {}, run: (...a) => calls.push(a) });
  assert.equal(calls.length, 0);
  assert.equal(
    await read(home, ".codex/config.toml"),
    // The first start can initialise Postgres and run migrations; Codex's default is 10 s.
    `[mcp_servers.spec-tool]\ncommand = ${JSON.stringify(CLI)}\nargs = ["mcp"]\nstartup_timeout_sec = 60\n`,
  );
  assert.deepEqual(JSON.parse(await read(home, ".config/opencode/opencode.json")), {
    mcp: { "spec-tool": { type: "local", command: [CLI, "mcp"], enabled: true } },
  });
  assert.equal(r.written.length, 2);
  assert.deepEqual(r.skipped, []);
});

test("codex's user-scope entry goes to $CODEX_HOME/config.toml when CODEX_HOME is set, as Codex reads it", async () => {
  const dir = await tmp();
  const home = await tmp();
  const codexHome = await tmp();
  const r = writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["codex"], repoDir: dir, home, env: { CODEX_HOME: codexHome }, run: () => assert.fail("ran") });
  assert.deepEqual(r.written, [path.join(codexHome, "config.toml")]);
  assert.match(await read(codexHome, "config.toml"), /^\[mcp_servers\.spec-tool\]\ncommand = /);
  await assert.rejects(fs.access(path.join(home, ".codex", "config.toml")), "~/.codex untouched");
  assert.equal(codexConfigFile({ home, env: {} }), path.join(home, ".codex", "config.toml"));
  assert.equal(codexConfigFile({ home, env: { CODEX_HOME: "" } }), path.join(home, ".codex", "config.toml"));
});

test("local MCP config reports a skipped file and validates harnesses first", async () => {
  const dir = await tmp();
  const home = await tmp();
  await fs.mkdir(path.join(home, ".config/opencode"), { recursive: true });
  await fs.writeFile(path.join(home, ".config/opencode/opencode.json"), "{ // c\n}");
  const r = writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["opencode"], repoDir: dir, home, run: () => {} });
  assert.equal(r.skipped.length, 1);
  assert.equal(await read(home, ".config/opencode/opencode.json"), "{ // c\n}");
  assert.throws(() => writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["claude", "bogus"], repoDir: dir, home, run: () => assert.fail("ran") }), /harnesses/);
  assert.throws(() => writeLocalMcpConfigs({ cliPath: "", harnesses: ["claude"], repoDir: dir, home, run: () => {} }), /cliPath/);
});

test("readRepoConfig accepts the local shape and rejects mode local with no projects", async () => {
  const dir = await tmp();
  const file = path.join(dir, ".canonspec.json");
  const local = { version: 1, mode: "local", projects: ["p1"], designDir: "design" };
  await fs.writeFile(file, JSON.stringify(local));
  assert.deepEqual(readRepoConfig(dir), local);
  await fs.writeFile(file, JSON.stringify({ version: 1, mode: "local", projects: [] }));
  assert.throws(() => readRepoConfig(dir), /projects/);
  await fs.writeFile(file, JSON.stringify({ ...local, designDir: "/abs" }));
  assert.throws(() => readRepoConfig(dir), /designDir/);
});

test("init-local writes config and MCP entries from the command line", async () => {
  const dir = await gitRepo();
  const home = await tmp();
  const script = fileURLToPath(new URL("../../plugins/canonspec/skills/setup/scripts/config.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [script, "init-local", "--cli", CLI, "--project", "p1", "--project", "p2", "--harness", "codex"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, HOME: home },
  });
  assert.match(out, /written: \.canonspec\.json/);
  assert.deepEqual(readRepoConfig(dir).projects, ["p1", "p2"]);
  assert.match(await read(home, ".codex/config.toml"), /command = /);
});

test("claude entry is replaced on a re-run: remove failing (none yet) is ignored", async () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args[1]);
    if (args[1] === "remove") throw Object.assign(new Error("x"), { stderr: "No MCP server named" });
  };
  const r = writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["claude"], repoDir: await tmp(), home: await tmp(), run });
  assert.deepEqual(calls, ["remove", "add-json"]);
  assert.equal(r.ran.length, 1);
  assert.deepEqual(r.skipped, []);
});

test("a failing claude add surfaces stderr and the manual command in skipped", async () => {
  const run = (cmd, args) => {
    if (args[1] === "add-json") throw Object.assign(new Error("Command failed"), { stderr: "boom from claude\n" });
  };
  const r = writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["claude"], repoDir: await tmp(), home: await tmp(), run });
  assert.equal(r.ran.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].reason, "boom from claude");
  assert.match(r.skipped[0].snippet, /claude mcp add-json spec-tool '\{"type":"stdio".*\}' --scope local/);
});

test("a missing claude binary is skipped with the manual command", async () => {
  const run = () => { throw Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }); };
  const r = writeLocalMcpConfigs({ cliPath: CLI, harnesses: ["claude", "codex"], repoDir: await tmp(), home: await tmp(), run });
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /not found/);
  assert.match(r.skipped[0].snippet, /--scope local/);
  assert.equal(r.written.length, 1);
});

// ---- Windows ----
const WIN_CLI = "C:\\Users\\u\\.canonspec\\runtime\\node_modules\\canonspec\\bin\\canonspec.mjs";
const WIN_CLI_FWD = "C:/Users/u/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs";

test("a Windows script path runs under node with forward slashes", async () => {
  assert.deepEqual(mcpCommand(WIN_CLI), { command: "node", args: [WIN_CLI_FWD, "mcp"] });
  assert.deepEqual(mcpCommand(CLI), { command: CLI, args: ["mcp"] });
  const dir = await tmp();
  const home = await tmp();
  const calls = [];
  const run = (cmd, args, opts) => calls.push({ cmd, args, opts });
  writeLocalMcpConfigs({ cliPath: WIN_CLI, harnesses: ["claude", "codex", "opencode"], repoDir: dir, home, run, platform: "darwin" });
  assert.deepEqual(calls[1].args, [
    "mcp", "add-json", "spec-tool",
    JSON.stringify({ type: "stdio", command: "node", args: [WIN_CLI_FWD, "mcp"] }),
    "--scope", "local",
  ]);
  assert.equal(
    await read(home, ".codex/config.toml"),
    `[mcp_servers.spec-tool]\ncommand = "node"\nargs = [${JSON.stringify(WIN_CLI_FWD)}, "mcp"]\nstartup_timeout_sec = 60\n`,
  );
  assert.deepEqual(JSON.parse(await read(home, ".config/opencode/opencode.json")), {
    mcp: { "spec-tool": { type: "local", command: ["node", WIN_CLI_FWD, "mcp"], enabled: true } },
  });
});

test("claudeCommand finds claude.exe, then an npm claude.cmd", () => {
  const env = { PATH: "C:\\a;C:\\npm;C:\\b" };
  const has = (...files) => (f) => files.includes(f);
  assert.deepEqual(claudeCommand({ platform: "darwin", env }), { command: "claude", args: [] });
  assert.deepEqual(claudeCommand({ platform: "win32", env, exists: has("C:\\b\\claude.exe", "C:\\npm\\claude.cmd") }), {
    command: "C:\\b\\claude.exe", args: [],
  });
  const cli = "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js";
  assert.deepEqual(
    claudeCommand({ platform: "win32", env, execPath: "C:\\n\\node.exe", exists: has("C:\\npm\\claude.cmd", cli) }),
    { command: "C:\\n\\node.exe", args: [cli] },
  );
  assert.deepEqual(claudeCommand({ platform: "win32", env, exists: has("C:\\npm\\claude.cmd") }), { command: "claude", args: [] });
  assert.deepEqual(claudeCommand({ platform: "win32", env: {}, exists: () => true }), { command: "claude", args: [] });
});

test("the Windows snippet uses claude mcp add, not add-json", async () => {
  const run = () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); };
  const r = writeLocalMcpConfigs({ cliPath: WIN_CLI, harnesses: ["claude"], repoDir: await tmp(), home: await tmp(), run, platform: "win32", env: {} });
  assert.equal(
    r.skipped[0].snippet,
    `claude mcp remove spec-tool --scope local\nclaude mcp add --scope local spec-tool -- node "${WIN_CLI_FWD}" mcp`,
  );
});

test("Windows claude runs are hidden and use the resolved command", async () => {
  const calls = [];
  const run = (cmd, args, opts) => calls.push({ cmd, args, opts });
  writeLocalMcpConfigs({
    cliPath: WIN_CLI, harnesses: ["claude"], repoDir: await tmp(), home: await tmp(), run,
    platform: "win32", env: { PATH: "C:\\b" }, exists: (f) => f === "C:\\b\\claude.exe",
  });
  assert.equal(calls[0].cmd, "C:\\b\\claude.exe");
  assert.ok(calls.every((c) => c.opts.windowsHide === true));
  assert.deepEqual(calls[0].args, ["mcp", "remove", "spec-tool", "--scope", "local"]);
});

test("keyEnvLine on Windows is a user-level PowerShell line that prompts for the key", () => {
  assert.equal(keyEnvLine("MY_KEY", "darwin"), "export MY_KEY=<paste key from Settings → API Keys>");
  // The key is typed at Read-Host's prompt, so it never lands in PowerShell's history.
  assert.equal(
    keyEnvLine("MY_KEY", "win32"),
    "In PowerShell: [Environment]::SetEnvironmentVariable('MY_KEY', (Read-Host 'MY_KEY'), 'User')",
  );
});

// ---- list-projects: the key stays in the environment, never in the agent's output ----

const SCRIPT = fileURLToPath(new URL("../../plugins/canonspec/skills/setup/scripts/config.mjs", import.meta.url));
const KEY = "ssk_live_SECRET_test_key_value_9f3a";
const KEY_ENV = "SS_LIST_TEST_KEY";

// A fake team server. `answer(req, body)` returns { status, type, body }.
async function fakeServer(answer) {
  const http = await import("node:http");
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      const a = answer(req, body);
      res.writeHead(a.status ?? 200, { "content-type": a.type ?? "application/json" });
      res.end(a.body);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, requests, close: () => new Promise((r) => server.close(r)) };
}

// Runs the script asynchronously (the fake server lives in this process). Never throws.
// `{ key: undefined }` leaves the variable unset.
async function runList(args, opts = {}) {
  const { execFile } = await import("node:child_process");
  const key = "key" in opts ? opts.key : KEY;
  const env = { ...process.env };
  delete env[KEY_ENV];
  if (key !== undefined) env[KEY_ENV] = key;
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, "list-projects", ...args], { env, encoding: "utf8" }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

const toolResult = (projects) => ({
  jsonrpc: "2.0",
  id: 1,
  result: {
    content: [{ type: "text", text: JSON.stringify({ projects }) }],
    structuredContent: { projects },
  },
});
const PROJECTS = [
  { id: "p_admin", name: "Admin app", screenCount: 3, languages: ["en"], primaryLanguage: "en" },
  { id: "p_user", name: "User app", screenCount: 0, languages: ["en"], primaryLanguage: "en" },
];

function assertNoKey(r) {
  assert.ok(!r.stdout.includes(KEY), "stdout must not contain the key");
  assert.ok(!r.stderr.includes(KEY), "stderr must not contain the key");
}

test("list-projects posts one stateless tools/call with the key from the env var and prints id  name", async () => {
  const srv = await fakeServer(() => ({ body: JSON.stringify(toolResult(PROJECTS)) }));
  try {
    const r = await runList(["--server", `${srv.url}/`, "--key-env", KEY_ENV]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "p_admin  Admin app\np_user  User app\n");
    assertNoKey(r);
    assert.equal(srv.requests.length, 1, "no initialize handshake: one request only");
    const [req] = srv.requests;
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/mcp");
    assert.equal(req.headers.authorization, `Bearer ${KEY}`);
    assert.equal(req.headers.accept, "application/json, text/event-stream");
    assert.match(req.headers["content-type"], /^application\/json/);
    assert.equal(req.body.method, "tools/call");
    assert.equal(req.body.params.name, "list_projects");
  } finally {
    await srv.close();
  }
});

test("list-projects parses an SSE reply and prints JSON with --json", async () => {
  const sse =
    `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message","params":{}}\n\n` +
    `event: message\ndata: ${JSON.stringify(toolResult(PROJECTS))}\n\n`;
  const srv = await fakeServer(() => ({ type: "text/event-stream", body: sse }));
  try {
    const r = await runList(["--server", srv.url, "--key-env", KEY_ENV, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), {
      projects: [
        { id: "p_admin", name: "Admin app" },
        { id: "p_user", name: "User app" },
      ],
    });
    assertNoKey(r);
  } finally {
    await srv.close();
  }
});

test("list-projects prints No projects yet for an empty list (SSE, CRLF)", async () => {
  const sse = `event: message\r\ndata: ${JSON.stringify(toolResult([]))}\r\n\r\n`;
  const srv = await fakeServer(() => ({ type: "text/event-stream; charset=utf-8", body: sse }));
  try {
    const r = await runList(["--server", srv.url, "--key-env", KEY_ENV]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "No projects yet\n");
  } finally {
    await srv.close();
  }
});

test("list-projects with the env var unset (or empty) says so, exits 1 and calls nothing", async () => {
  const srv = await fakeServer(() => assert.fail("no request expected"));
  try {
    for (const key of [undefined, ""]) {
      const r = await runList(["--server", srv.url, "--key-env", KEY_ENV], { key });
      assert.equal(r.code, 1);
      assert.equal(r.stdout, "");
      assert.equal(
        r.stderr.trim(),
        `Environment variable ${KEY_ENV} is not set in this shell. Set it, restart the agent, and try again.`,
      );
    }
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test("list-projects reports a refused key without printing it", async () => {
  const srv = await fakeServer(() => ({ status: 401, body: JSON.stringify({ error: `bad key ${KEY}` }) }));
  try {
    const r = await runList(["--server", srv.url, "--key-env", KEY_ENV]);
    assert.equal(r.code, 1);
    assert.equal(r.stderr.trim(), `The server refused the key in ${KEY_ENV}.`);
    assertNoKey(r);
  } finally {
    await srv.close();
  }
});

test("list-projects reports another HTTP error with its status and 200 chars of the body, key redacted", async () => {
  const body = `upstream said: Bearer ${KEY} is weird ` + "x".repeat(400);
  const srv = await fakeServer(() => ({ status: 502, type: "text/plain", body }));
  try {
    const r = await runList(["--server", srv.url, "--key-env", KEY_ENV]);
    assert.equal(r.code, 1);
    assertNoKey(r);
    const msg = r.stderr.trim();
    assert.match(msg, /502/);
    assert.ok(msg.includes("upstream said: Bearer *** is weird"), msg);
    const echoed = body.replaceAll(KEY, "***").slice(0, 200);
    assert.ok(msg.includes(echoed), msg);
    assert.ok(!msg.includes(body.replaceAll(KEY, "***").slice(0, 201)), "body cut to 200 chars");
  } finally {
    await srv.close();
  }
});

test("list-projects reports a tool error or JSON-RPC error with the key redacted", async () => {
  const replies = [
    { jsonrpc: "2.0", id: 1, error: { code: -32603, message: `boom ${KEY}` } },
    { jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: `denied ${KEY}` }] } },
  ];
  for (const reply of replies) {
    const srv = await fakeServer(() => ({ body: JSON.stringify(reply) }));
    try {
      const r = await runList(["--server", srv.url, "--key-env", KEY_ENV]);
      assert.equal(r.code, 1);
      assertNoKey(r);
      assert.match(r.stderr, /(boom|denied) \*\*\*/);
    } finally {
      await srv.close();
    }
  }
});

test("list-projects reports an unreachable server and validates its arguments", async () => {
  const srv = await fakeServer(() => ({ body: "{}" }));
  const url = srv.url;
  await srv.close();
  const down = await runList(["--server", url, "--key-env", KEY_ENV]);
  assert.equal(down.code, 1);
  assert.match(down.stderr, /Could not reach/);
  assertNoKey(down);

  const badEnv = await runList(["--server", url, "--key-env", "lower-case"]);
  assert.equal(badEnv.code, 1);
  assert.match(badEnv.stderr, /keyEnv/);
  const noServer = await runList(["--key-env", KEY_ENV]);
  assert.equal(noServer.code, 1);
  assert.match(noServer.stderr, /server/);
});

// ---- qa settings ----
const QA = {
  environments: { local: "http://localhost:3000", staging: "https://stg.example.com" },
  accounts: { Admin: { user: "admin@example.com", passwordEnv: "QA_ADMIN_PASSWORD" } },
};
const TEAM = { version: 1, server: SERVER, keyEnv: "SPEC_TOOL_KEY", projects: ["a"] };
const writeCfg = (dir, cfg) => fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify(cfg, null, 2) + "\n");

test("readRepoConfig accepts qaDir and qa", async () => {
  const dir = await tmp();
  await writeCfg(dir, { ...TEAM, qaDir: "tests/qa", qa: QA });
  const cfg = readRepoConfig(dir);
  assert.equal(cfg.qaDir, "tests/qa");
  assert.deepEqual(cfg.qa, QA);
  assert.equal(qaProblem(QA), null);
});

test("readRepoConfig rejects a bad qa", async () => {
  const dir = await tmp();
  const bad = [
    { qaDir: "../x" },
    { qa: { environments: { local: "ftp://x" } } },
    { qa: { environments: { "bad name": "http://x" } } },
    { qa: { accounts: { A: { user: "a", passwordEnv: "lower" } } } },
  ];
  for (const extra of bad) {
    await writeCfg(dir, { ...TEAM, ...extra });
    assert.throws(() => readRepoConfig(dir), /invalid \.canonspec\.json/, JSON.stringify(extra));
  }
  await writeCfg(dir, { ...TEAM, qa: { accounts: { A: { user: "a", password: "p" } } } });
  assert.throws(() => readRepoConfig(dir), /never store a password/);
});

test("writeRepoConfig and writeLocalRepoConfig keep qaDir and qa", async () => {
  const dir = await gitRepo();
  await writeCfg(dir, { ...TEAM, qaDir: "tests/qa", qa: QA });
  const team = writeRepoConfig(dir, { server: SERVER, projects: ["p1"] });
  assert.equal(team.qaDir, "tests/qa");
  assert.deepEqual(team.qa, QA);
  assert.deepEqual(JSON.parse(await read(dir, ".canonspec.json")), team);
  const dir2 = await gitRepo();
  await writeCfg(dir2, { ...TEAM, qaDir: "tests/qa", qa: QA });
  const local = writeLocalRepoConfig(dir2, { projects: ["p1"] });
  assert.equal(local.qaDir, "tests/qa");
  assert.deepEqual(local.qa, QA);
});

test("setQaEnvironment adds and replaces an environment, keeping other keys", async () => {
  const dir = await tmp();
  await writeCfg(dir, { ...TEAM, designDir: "design" });
  setQaEnvironment(dir, "staging", "https://stg.example.com");
  const cfg = setQaEnvironment(dir, "staging", "https://stg2.example.com");
  assert.deepEqual(Object.keys(JSON.parse(await read(dir, ".canonspec.json"))), ["version", "server", "keyEnv", "projects", "designDir", "qa"]);
  assert.deepEqual(cfg.qa, { environments: { staging: "https://stg2.example.com" } });
  assert.deepEqual(readRepoConfig(dir).qa, cfg.qa);
});

test("setQaAccount stores the env var name only", async () => {
  const dir = await tmp();
  await writeCfg(dir, TEAM);
  setQaAccount(dir, "Admin", { user: "admin@example.com", passwordEnv: "QA_ADMIN_PASSWORD" });
  const text = await read(dir, ".canonspec.json");
  assert.match(text, /"passwordEnv": "QA_ADMIN_PASSWORD"/);
  assert.equal(Object.hasOwn(JSON.parse(text).qa.accounts.Admin, "password"), false);
  assert.throws(() => setQaAccount(dir, "A", { user: "a", passwordEnv: "hunter2!" }));
  assert.equal(await read(dir, ".canonspec.json"), text);
});

test("setQaEnvironment without .canonspec.json", async () => {
  const dir = await tmp();
  assert.throws(() => setQaEnvironment(dir, "local", "http://localhost:3000"), /connect the repository first/);
});

test("CLI set-qa-env writes the environment", async () => {
  const dir = await tmp();
  await writeCfg(dir, TEAM);
  const out = execFileSync(process.execPath, [SCRIPT, "set-qa-env", "--name", "local", "--url", "http://localhost:5173"], { cwd: dir, encoding: "utf8" });
  assert.equal(out, "written: .canonspec.json\n");
  assert.deepEqual(readRepoConfig(dir).qa, { environments: { local: "http://localhost:5173" } });
  const out2 = execFileSync(process.execPath, [SCRIPT, "set-qa-account", "--persona", "Admin", "--user", "a@x.com", "--password-env", "QA_PW"], { cwd: dir, encoding: "utf8" });
  assert.equal(out2, "written: .canonspec.json\n");
});

test("readRepoConfig ignores unknown keys inside qa (a newer kit may add some), but never a password", async () => {
  const dir = await tmp();
  const qa = { ...QA, retries: 2, accounts: { Admin: { user: "a@x.com", passwordEnv: "QA_PW", otp: "totp" } } };
  await writeCfg(dir, { ...TEAM, qa });
  assert.deepEqual(readRepoConfig(dir).qa, qa);
  assert.equal(qaProblem(qa, { strict: false }), null);
  assert.match(qaProblem(qa), /unknown key/);
  await writeCfg(dir, { ...TEAM, qa: { retries: 2, accounts: { A: { user: "a", password: "p" } } } });
  assert.throws(() => readRepoConfig(dir), /never store a password/);
});

test("set-qa-* still refuses unknown keys inside qa", async () => {
  const dir = await tmp();
  await writeCfg(dir, { ...TEAM, qa: { retries: 2 } });
  const before = await read(dir, ".canonspec.json");
  assert.throws(() => setQaEnvironment(dir, "local", "http://localhost:3000"), /qa has an unknown key: retries/);
  assert.equal(await read(dir, ".canonspec.json"), before);
});

test("an account may be saved without passwordEnv (the login only)", async () => {
  const dir = await tmp();
  await writeCfg(dir, TEAM);
  const cfg = setQaAccount(dir, "customer", { user: "mai@example.com" });
  assert.deepEqual(cfg.qa.accounts.customer, { user: "mai@example.com" });
  assert.deepEqual(readRepoConfig(dir).qa.accounts.customer, { user: "mai@example.com" });
  const out = execFileSync(process.execPath, [SCRIPT, "set-qa-account", "--persona", "admin", "--user", "a@x.com"], { cwd: dir, encoding: "utf8" });
  assert.equal(out, "written: .canonspec.json\n");
  assert.deepEqual(readRepoConfig(dir).qa.accounts.admin, { user: "a@x.com" });
});

test("sync: local config writes, keeps and refuses sync", async () => {
  const dir = await gitRepo();
  assert.equal("sync" in writeLocalRepoConfig(dir, { projects: ["p1"] }), false);
  assert.equal(writeLocalRepoConfig(dir, { projects: ["p1"], sync: true }).sync, true);
  assert.equal(writeLocalRepoConfig(dir, { projects: ["p1"] }).sync, true);
  const home = await tmp();
  execFileSync(process.execPath, [CONFIG_SCRIPT, "init-local", "--cli", CLI, "--project", "p1", "--harness", "codex", "--sync", "no"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, HOME: home },
  });
  assert.equal(readRepoConfig(dir).sync, false);
  await fs.writeFile(path.join(dir, ".canonspec.json"), JSON.stringify({ version: 1, mode: "local", projects: ["p1"], sync: 1 }));
  assert.throws(() => writeLocalRepoConfig(dir, { projects: ["p1"] }), /invalid sync/);
});
