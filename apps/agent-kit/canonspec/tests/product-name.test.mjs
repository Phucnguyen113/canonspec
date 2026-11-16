import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeLocalRepoConfig, writeMcpConfigs } from "../../skills/canonspec-setup/scripts/config.mjs";

const kitRoot = fileURLToPath(new URL("../..", import.meta.url));

function gitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-name-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

test("local setup writes .canonspec.json and keeps it out of git", () => {
  const dir = gitRepo();
  writeLocalRepoConfig(dir, { projects: ["p1"] });
  assert.ok(fs.existsSync(path.join(dir, ".canonspec.json")));
  assert.match(fs.readFileSync(path.join(dir, ".git", "info", "exclude"), "utf8"), /^\.canonspec\.json$/m);
});

test("the MCP registration name is still spec-tool", () => {
  const dir = gitRepo();
  writeMcpConfigs(dir, { server: "https://spec.example.com", harnesses: ["claude"] });
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, ".mcp.json"), "utf8")).mcpServers["spec-tool"]);
});

test("the kit's own fork blocks use canonspec markers", () => {
  const text = fs.readFileSync(path.join(kitRoot, "skills", "brainstorming", "SKILL.md"), "utf8");
  assert.ok(text.includes("<!-- canonspec:begin -->"));
  assert.ok(text.includes("<!-- canonspec:end -->"));
});

test("the kit is published as canonspec-agent", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(kitRoot, "canonspec", "kit.config.json"), "utf8"));
  assert.equal(cfg.distRepo, "https://github.com/Phucnguyen113/canonspec-agent");
});
