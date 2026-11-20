import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeLocalRepoConfig, writeMcpConfigs } from "../../plugins/canonspec/skills/canonspec-setup/scripts/config.mjs";
import { PLUGINS } from "../lib/layout.mjs";
import { loadAddendum, renderAddendumParts } from "../lib/addendum.mjs";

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

// The fork's canonspec:begin/end markers went with the upstream skills; the add-on's parts are tagged instead.
test("the kit's addendum parts are tagged canonspec-addendum", () => {
  const parts = renderAddendumParts(loadAddendum(path.join(kitRoot, "plugins", "canonspec-dev", "addendum")));
  for (const part of parts) assert.ok(part.startsWith("<canonspec-addendum "));
});

test("the kit is published as canonspec-kit", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(kitRoot, "canonspec", "kit.config.json"), "utf8"));
  assert.equal(cfg.distRepo, "https://github.com/Phucnguyen113/canonspec-kit");
  assert.deepEqual(Object.keys(PLUGINS), ["canonspec", "canonspec-dev"]);
});

test("the core plugin manifests do not mention superpowers; the dev ones say they build on it", () => {
  for (const plugin of Object.keys(PLUGINS)) {
    for (const dir of [".claude-plugin", ".codex-plugin"]) {
      const m = JSON.parse(fs.readFileSync(path.join(kitRoot, "plugins", plugin, dir, "plugin.json"), "utf8"));
      if (plugin === "canonspec") assert.doesNotMatch(JSON.stringify(m), /superpowers/, `${plugin} ${dir}`);
      else assert.match(m.description, /needs installed beside it|superpowers/, `${plugin} ${dir}`);
    }
  }
});

// Old names of this kit, matched case-insensitively ("Agent kit" in prose too). The pattern is
// assembled from parts so this file never matches itself.
const OLD_KIT_NAMES = ["agent" + "-kit", "canonspec" + "-agent\\b", "agent" + "_kit", "canonspec " + "agent\\b", "agent " + "kit"].join("|");
// Files where an old name is intentional (path -> reason).
const ALLOWED = {
  "apps/canonspec-kit/canonspec/tests/product-name.test.mjs": "this guard (its pattern is built from parts, so it should not match; listed for safety)",
  "apps/canonspec-kit/canonspec/evals/experiments/design-iteration/arms.mjs": "git archive of base commit eb65775, where the kit still lived at the old path",
  "apps/canonspec-kit/canonspec/evals/experiments/design-iteration/TRIAL.md": "recorded trial that names the old path of base commit eb65775",
  "apps/canonspec-kit/canonspec/evals/benchmark/arms.mjs": "benchmark fork arm: git archive of 0914ea7, where the kit lived at the old path and built as the old plugin name",
  "apps/canonspec-kit/canonspec/tests/eval-arms.test.mjs": "asserts the fork arm built from 0914ea7 has the old plugin name",
  "apps/canonspec-kit/canonspec/bin/install.mjs": "the installer finds an installed old fork of the kit by its old plugin names and offers to remove it",
  "apps/canonspec-kit/canonspec/tests/install.test.mjs": "tests the installer's old-kit detection and removal, which match the old plugin names",
  "apps/canonspec-kit/canonspec/docs/harness-install.md": "documents the old plugin names the installer offers to remove",
};
const repoRoot = path.resolve(kitRoot, "..", "..");

test("no old kit names outside history docs", () => {
  let out = "";
  try {
    out = execFileSync(
      "git",
      ["grep", "-inE", OLD_KIT_NAMES, "--", ".", ":!docs/superpowers", ":!*.jsonl", ":!pnpm-lock.yaml"],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 26 },
    );
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
  }
  const hits = out.split("\n").filter(Boolean).filter((l) => !Object.keys(ALLOWED).some((f) => l.startsWith(f + ":")));
  assert.deepEqual(hits, [], `old kit names found:\n${hits.join("\n")}`);
});

test("the kit README states the installer's --yes default and old-kit handling as the installer does", () => {
  const readme = fs.readFileSync(path.join(kitRoot, "canonspec", "README.md"), "utf8");
  assert.ok(readme.includes("yes when the single-plugin `canonspec-kit` or `canonspec-dev` is already installed, else no"));
  assert.ok(readme.includes("offers to remove it (`--remove-old-kit` removes it under `--yes`)"));
  assert.doesNotMatch(readme, /is migrated/);
});
