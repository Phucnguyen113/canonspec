# Canonspec setup on Windows

Read this alongside each step of SKILL.md when `node -p process.platform` prints `win32`, or the shell is PowerShell or Git Bash on Windows. No step needs administrator rights. Never tell the developer to "Run as administrator".

## 1. Which shell

Claude Code runs commands in Git Bash; Codex runs them in PowerShell. Every command below is given for both, labelled. For the developer's own terminal use PowerShell.

`<home>` is the home directory with `/` separators (`C:/Users/Ada`):

- Git Bash: `cygpath -m "$HOME"`
- PowerShell: `($env:USERPROFILE -replace '\\','/')`

`<this skill's directory>` is likewise written with `/` separators.

## 2. Node

```
node --version
```

| Result | Do |
|---|---|
| Missing (command not found) | Ask: "Canonspec needs Node 22.12 or newer and this machine has none. Install one for your user only? No administrator rights needed." Yes → run the script below |
| Below 22.12 | Show the version and the path (`where.exe node`). Tell them to upgrade that Node: the installer from nodejs.org (current LTS), or `nvm install 22` then `nvm use 22` when `nvm` exists. Then restart the harness (step 7). **Do not install a second Node**: the machine PATH would still win over a per-user one |
| 22.12 or newer | Use it. Node is `node`; npm is `npm.cmd` in PowerShell (never bare `npm`: PowerShell resolves it to `npm.ps1`, which the default execution policy blocks) and `npm` in Git Bash |

Install (PowerShell and Git Bash alike):

```
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<this skill's directory>/scripts/install-node.ps1"
```

It prints one JSON line: `{ node, nodePosix, npmCli, version, installed, pathAdded }`. Letters outside ASCII in those paths come escaped as `\uXXXX`, so they survive any console code page: decode them before using a path (`Nguy\u1ec5n` is `Nguyễn`). It installs only Node 22.x (22.12 or newer) into `%LOCALAPPDATA%\Programs\nodejs` and adds that folder and `%APPDATA%\npm` to the user Path. Exit 1 with a message → show it and stop. If the folder holds a Node it did not install, it says so and leaves it alone: tell the developer to delete that folder, then run it again.

The current session's PATH is stale after this. For the rest of this session run:

| | Node | npm |
|---|---|---|
| PowerShell | `& "<node>"` | `& "<node>" "<npmCli>"` |
| Git Bash | `"<nodePosix>"` | `"<nodePosix>" "<npmCli>"` |

A new terminal or harness session finds `node` on its own. Node already on PATH (no install run): use `node` for the Node forms below, and `npm.cmd` (PowerShell) or `npm` (Git Bash) for npm. The commands below are written for the after-install case.

## 3. Install the command

Same as SKILL.md step 1 (long timeout, as there). The commands below are for a missing install only. Installed but older than `cliVersion` → run `upgrade` in the form of step 4 (`... canonspec.mjs" upgrade`), never `npm install` over it: `upgrade` stops the running server first, since Windows cannot replace files it holds open.

PowerShell:

```
& "<node>" "<npmCli>" install --prefix "$env:USERPROFILE/.canonspec/runtime" canonspec@latest
```

Git Bash:

```
"<nodePosix>" "<npmCli>" install --prefix "$HOME/.canonspec/runtime" canonspec@latest
```

Node already on PATH: `npm.cmd install --prefix "$env:USERPROFILE/.canonspec/runtime" canonspec@latest` (PowerShell), `npm install --prefix "$HOME/.canonspec/runtime" canonspec@latest` (Git Bash).

## 4. Run the command

Wherever SKILL.md runs `~/.canonspec/runtime/node_modules/.bin/canonspec <args>`, run the package's script through Node instead. npm does create `.bin/canonspec` (an sh script) and `.bin/canonspec.cmd`, but each needs its own shell to run, so the same Node form is used everywhere:

PowerShell:

```
& "<node>" "<home>/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs" <args>
```

Git Bash:

```
"<nodePosix>" "<home>/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs" <args>
```

(Node on PATH: `node` in place of the quoted Node, no `&`.)

`canonspec version` printing a message that starts with "canonspec needs Node 22.12 or newer" is covered in step 2 (show it, stop). One that says "canonspec runs on Windows x64 only" is step 8.

`init --json` reports what it did about `cspec` in `commands`. `commands.dir` set → it wrote `canonspec.cmd` and `cspec.cmd` there (usually `%APPDATA%\npm`), for terminals opened after the restart. `commands.hint` set → it found no folder on the developer's Path; show `node "<script>"` as the line to run. Either way, do not promise that `cspec` works yet: step 7 checks it.

## 5. Config

From the repository root. `--cli` is the same script path, with `/` separators.

PowerShell:

```
& "<node>" "<this skill's directory>/scripts/config.mjs" init-local --cli "<home>/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs" --project <id> --harness <claude,codex,opencode> --sync <yes|no>
```

Git Bash:

```
"<nodePosix>" "<this skill's directory>/scripts/config.mjs" init-local --cli "<home>/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs" --project <id> --harness <claude,codex,opencode> --sync <yes|no>
```

(Node on PATH: `node ...`.) The MCP entries become `node "<script>" mcp`: `node` is found on PATH when the harness starts, so a later Node switch does not break them. The team `init` is run the same way.

## 6. Team key

The developer sets the variable themselves, in one of two ways. Never run either for them, never ask for the key.

- Through the GUI (simplest): Start → type "Edit environment variables for your account" → New → name `<NAME>`, value the key.
- In their own PowerShell window: the team `init` prints, instead of an `export` line,

  ```
  In PowerShell: [Environment]::SetEnvironmentVariable('<NAME>', (Read-Host '<NAME>'), 'User')
  ```

  They run it as printed and paste the key at the `<NAME>:` prompt it shows, so the key stays out of PowerShell's history.

## 7. Restart

A harness only sees a new `Path` or a new variable when it starts. Tell the developer to quit it completely, including the terminal or VS Code window it was started from, then reopen it. Closing a tab or `/mcp` is not enough. Then run this skill again to verify.

In that new session, before SKILL.md's verify step, check the short command (local setup):

```
cspec status
```

It prints the server status → tell the developer `cspec ui --open` and `cspec status` work in any new terminal. Not found → run `status` in the full Node form of step 4 instead, which always works, and run `init --json` once more the same way: this session has the new Path, so it can usually write the commands now. Until `cspec status` works, give the developer the full Node form to type.

## 8. Windows on ARM

`canonspec version` or `init` printing "canonspec runs on Windows x64 only; this machine is Windows arm64." → local mode is not available here. Show the message and offer the team setup (a team server needs no local Node install).

## 9. A user folder with letters outside ASCII

`init` (or a failed MCP start in `canonspec logs`) saying "Canonspec's local database cannot use the folder … because its name has characters Postgres on Windows cannot read" → the user folder has such letters (`C:\Users\Nguyễn`) and Windows has no short name for it. Install Canonspec in a plain ASCII folder instead, with the developer's yes: everything above, with `C:/canonspec` in place of `<home>/.canonspec`.

1. Point Canonspec at it for this user (not a secret, so you may run it), then for this session too:

   ```
   powershell.exe -NoProfile -Command "[Environment]::SetEnvironmentVariable('CANONSPEC_HOME', 'C:\canonspec', 'User')"
   ```

   This session: `$env:CANONSPEC_HOME = 'C:\canonspec'` (PowerShell) or `export CANONSPEC_HOME='C:\canonspec'` (Git Bash).
2. Step 3 with `--prefix "C:/canonspec/runtime"`, step 4 with `"C:/canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs"`, step 5 with that path as `--cli`.
3. Restart (step 7): the harness then starts `canonspec mcp` with `CANONSPEC_HOME` set. The old `~/.canonspec` holds nothing usable and can be deleted.
