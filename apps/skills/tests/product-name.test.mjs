import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeLocalRepoConfig, writeMcpConfigs } from "../plugin/skills/setup/scripts/config.mjs";

const kitRoot = fileURLToPath(new URL("..", import.meta.url));
const pluginRoot = path.join(kitRoot, "plugin");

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

test("the plugin manifests do not mention superpowers", () => {
  for (const dir of [".claude-plugin", ".codex-plugin"]) {
    const m = JSON.parse(fs.readFileSync(path.join(pluginRoot, dir, "plugin.json"), "utf8"));
    assert.equal(m.name, "canonspec", dir);
    assert.doesNotMatch(JSON.stringify(m), /superpowers/, dir);
  }
});

// Old names of this kit, matched case-insensitively ("Agent kit" in prose too). The pattern is
// assembled from parts so this file never matches itself.
const OLD_KIT_NAMES = ["agent" + "-kit", "canonspec" + "-agent\\b", "agent" + "_kit", "canonspec " + "agent\\b", "agent " + "kit"].join("|");
// Files where an old name is intentional (path -> reason).
const ALLOWED = {
  "docs/design/2026-12-14-redefine-scope-design.md": "the design of this repository restructuring names the old layout it removes",
  "docs/design/2026-12-14-redefine-scope-plan.md": "the plan of this repository restructuring names the old layout it removes",
  "apps/skills/tests/product-name.test.mjs": "this guard (its pattern is built from parts, so it should not match; listed for safety)",
  "apps/skills/evals/experiments/design-iteration/arms.mjs": "git archive of base commit eb65775, where the kit still lived at the old path",
  "apps/skills/evals/experiments/design-iteration/TRIAL.md": "recorded trial that names the old path of base commit eb65775",
  "apps/skills/evals/benchmark/arms.mjs": "benchmark fork arm: git archive of 0914ea7, where the kit lived at the old path and built as the old plugin name",
};
const repoRoot = path.resolve(kitRoot, "..", "..");

test("no old kit names outside history docs", () => {
  let out = "";
  try {
    out = execFileSync(
      "git",
      ["grep", "-inE", OLD_KIT_NAMES, "--", ".", ":!docs/archive", ":!*.jsonl", ":!pnpm-lock.yaml"],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 26 },
    );
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
  }
  const hits = out.split("\n").filter(Boolean).filter((l) => !Object.keys(ALLOWED).some((f) => l.startsWith(f + ":")));
  assert.deepEqual(hits, [], `old kit names found:\n${hits.join("\n")}`);
});
