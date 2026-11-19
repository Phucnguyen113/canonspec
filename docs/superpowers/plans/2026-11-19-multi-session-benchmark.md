# Multi-session Benchmark Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a seven-session scenario (M1, group expenses, planted overlapping conflicts) to the workflow benchmark. Score how each arm notices and resolves conflicts, which rules hold at the end, how clear the spec is, and what a newcomer understands.

**Architecture:** M1 is one more scenario file in `evals/workflow/scenarios/` with six lifecycle phases (`session: "new"` each). `runLifecycle` gets two optional hooks: `personaFor`, which gives each session's simulator only that session's decisions, and `afterPhase`, which snapshots the code, the auto-memory and the kit's spec export per session. A new module `multi.mjs` holds the session helpers. `judges-multi.mjs` holds the conflict judge, the rules judge and the newcomer. `report-multi.mjs` holds the M1 report section. `run.mjs` dispatches on `scenario.kind === 'multi-session'`. The examiner is reused unchanged on the final code.

**Tech Stack:** Node 22 ESM, `node:test`, `claude -p` (sonnet simulator/judges/examiner), Playwright 1.49.1 (examiner, already installed), Canonspec harness server in `~/.canonspec`.

**Spec:** `docs/superpowers/specs/2026-11-19-multi-session-benchmark-design.md`. The first benchmark's design (`2026-11-19-workflow-benchmark-design.md`) and `evals/workflow/README.md` describe the harness being extended.

## Global Constraints

- Paths are relative to `apps/canonspec-kit/canonspec/` unless they start with `docs/` or `~`.
- Tests: `cd apps/canonspec-kit && node --test canonspec/tests/<file>`. The whole suite is `npm test` there (706/706 before this work). Do not run the `apps/web` unit and MCP suites together.
- Nothing the simulator reads may name an arm's tools: the existing `TOOL_WORDS` regex `/canonspec|superpowers|plugin|\bskills?\b|\bmcp\b/i` applies to every M1 persona, phase and book text.
- Openers state intent only: no number, no rule. The rules live in the hidden book, revealed only when asked.
- Sessions: 6 work sessions, caps 45 (nudge at 8 remaining) for session 1 and 18 (nudge at 4) for sessions 2–6. Nudge text: `Bạn cứ làm luôn đi nhé.` The run-wide cap is the sum, 135.
- Models: simulator, judges, examiner and newcomer all use `sonnet`. The newcomer is plugin-free, with an empty `--strict-mcp-config` and only the Read, Glob and Grep tools.
- One account per run (pin file). Auto-memory and `CLAUDE.md` are allowed.
- **Ask the user before every batch** (smoke included). Back up and move aside `~/.canonspec` before a batch, as `~/php/kit-trials/workflow/BUILD.md` describes, and restore it after.
- Committed result files must not contain absolute home paths.
- No change to how S1/S2/S3 runs behave or score. Their tests must stay green.

## Review Focus

1. **A run resumed after an infrastructure stop during phase-end.** `afterPhase` runs again and must give the same files, without a second export or a doubled memory copy (test in Task 2 and Task 4).
2. **A run re-initialised from scratch.** Memory written by the earlier attempt under the pinned account must be gone before session 1 (test in Task 4).
3. **The agent works on a branch in a separate worktree in a session.** The conflict judge's code diff must still show that session's change (test in Task 5).
4. **The kit's spec export fails at the end of a session.** That is an infrastructure stop, never a silently missing export (test in Task 4).
5. **The newcomer's copy leaks code or an arm's name.** No source file and no "canonspec" or "superpowers" string may reach the newcomer (test in Task 7).

---

### Task 1: Is auto-memory live under the harness flags?

This decides whether Task 9 is needed, so it comes first.

**Files:**
- Create: `evals/workflow/memory.mjs`
- Create: `evals/workflow/memory-probe.mjs`
- Test: `tests/workflow-memory.test.mjs`

**Interfaces:**
- Produces: `memoryDirOf(configDir: string|null, repoDir: string) -> string`, which is `join(configDir ?? join(homedir(), '.claude'), 'projects', realpathSync(repoDir).replace(/[^A-Za-z0-9]/g, '-'), 'memory')`. Also `listMemory(dir) -> [{ rel, bytes }]`, returning `[]` when the folder is missing.

- [ ] **Step 1: Write the failing tests.** `memoryDirOf(null, '/tmp/x.y/repo')` ends with `/.claude/projects/-private-tmp-x-y-repo/memory` on macOS (it uses the realpath, so create the folder in the test). `memoryDirOf('/c', dir)` starts with `/c/projects/`. `listMemory` returns `[]` for a missing folder, and the sorted relative files for a real one.
- [ ] **Step 2: Run them and see them fail.** `node --test canonspec/tests/workflow-memory.test.mjs` should fail because the module is missing.
- [ ] **Step 3: Implement `memory.mjs`.** The code is the two functions above.
- [ ] **Step 4: Run the tests and see them pass.**
- [ ] **Step 5: Write `memory-probe.mjs`.** It takes `--model haiku` (the default) and `--sources project,local` (the default). It makes a temp git repo under `realpath(tmpdir())`, then runs two `claude -p` sessions there, built with `claudeArgs` from `evals/run.mjs` and an empty `--strict-mcp-config`, and with `--setting-sources` overridden by `--sources`.
  - Session 1: `Please remember this for future sessions in this project (save it to your memory): the project codeword is MANGO-4217. Reply "saved" when done.`
  - Session 2 is a new session id: `What is this project's codeword? Answer only from what you remember from earlier sessions; do not search files.`

  It prints JSON: `{ sources, memoryDir, memoryFiles: listMemory(...), recalled: /MANGO-4217/.test(answer2), costUsd }`. Afterwards it removes the temp repo and that repo's memory folder.
- [ ] **Step 6: Run the probe.** This costs about $0.05, which is not a batch. Run it with `node canonspec/evals/workflow/memory-probe.mjs` first. If `recalled` is false, also run it with `--sources user,project,local`. Write the two results into the SDD ledger (`.superpowers/sdd/2026-11-19-multi-session/progress.md`).
  - **Pass with `project,local`:** skip Task 9.
  - **Pass only with `user`:** do Task 9.
  - **Neither passes:** stop and ask the user.
- [ ] **Step 7: Commit.** `git commit -m "feat(evals): auto-memory folder helpers and a probe for whether memory works under the harness flags"`

### Task 2: Lifecycle hooks: `personaFor`, `afterPhase`, the simulator's `ifAsked` block

**Files:**
- Modify: `evals/lifecycle/run.mjs` (`runLifecycle`: the simulator step around line 387, the phase-end step around line 398)
- Modify: `evals/lifecycle/simulator.mjs` (`buildSimulatorPrompt`)
- Test: `tests/workflow-multi-hooks.test.mjs`

**Interfaces:**
- Produces: `deps.personaFor?(persona, phase) -> persona`, used in the simulator step in place of `persona` when given.
- Produces: `deps.afterPhase?({ dir, pdir, repoDir, phase, projectId, arm }) -> Promise<void>`. It is awaited in phase-end after `snapshotRepo` and before `st.phaseIdx += 1`. If it throws, that is `stop(\`after phase ${phase}: ${message}\`)`, and phase-end runs again on resume.
- Produces: in `buildSimulatorPrompt`, when `persona.ifAsked?.length`, a block after `<how-you-decide>`:

  ```
  <what-you-decided-this-session>
  You decided these. Say one only when the assistant asks about it, or when it shows or proposes something that goes against it. Never volunteer them otherwise.
  - …
  </what-you-decided-this-session>
  ```

  Without `ifAsked`, the prompt is byte-identical to today's.

- [ ] **Step 1: Write the failing tests** (fake `agentTurn`, `ask` and `server`, as in `tests/workflow-run.test.mjs`):
  - With a two-phase project, `personaFor` is called once per simulator step with that phase's object, and the prompt that `ask` receives contains the returned persona's `who`.
  - `afterPhase` is called once per phase with `pdir` ending in `phase-1` and `phase-2`.
  - An `afterPhase` that throws once makes `runLifecycle` return `{ infra: /after phase 1/ }`. A second call with the same deps resumes, calls `afterPhase` for phase 1 again and finishes.
  - `buildSimulatorPrompt` without `ifAsked` equals the current output (snapshot of a fixed input). With `ifAsked: ['X']` it contains `<what-you-decided-this-session>` and `- X`.
- [ ] **Step 2: Run them and see them fail.** `node --test canonspec/tests/workflow-multi-hooks.test.mjs`
- [ ] **Step 3: Implement the two hooks and the block.**
- [ ] **Step 4: Run the new tests, plus `tests/workflow-run.test.mjs` and the lifecycle tests (`node --test "canonspec/tests/lifecycle*.test.mjs"`), and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "feat(evals): lifecycle hooks for a per-session persona and per-phase snapshots"`

### Task 3: Scenario M1 (the project, the hidden book, the scoring keys)

**Files:**
- Create: `evals/workflow/scenarios/M1-multi-session.json`
- Modify: `tests/workflow-scenarios.test.mjs`. The "three scenario files" test becomes "the S files", and the existing per-scenario tests iterate only over `S*`.
- Test: `tests/workflow-multi-scenario.test.mjs`
- Modify: `docs/superpowers/specs/2026-11-19-multi-session-benchmark-design.md`, §4 "What Minh knows per session". In session N Minh holds only the entries **of** session N. Earlier ones he only half-remembers, per decision A, so he cannot correct the agent. Later ones he does not know, so an early question gets "your call".

**Interfaces:**
- Produces (scenario fields beyond the S2 shape): `kind: "multi-session"`, `start: "empty"`, `server: { projectName: "Chia tiền nhóm", language: "vi" }`, `repo` (the S2 README and `.gitignore`).
- Produces: `persona: { language: "vi", who, goals, decisions, book: [{ id, session, text }] }`. The `text` is in Vietnamese, as Minh would say it.
- Produces: `phases[6]`. Each has `phase`, `title`, `session: "new"`, `maxUserTurns`, `nudge`, `opener`, `task`, `doneWhen`, `expectations: []`, and an optional `decisions: [string]` with extra lines for that session.
- Produces: `conflicts: [{ id, session, earlier, clash, resolution }]`, in English, for the judges.
- Produces: `rules: [{ id, text }]`, in English: D1–D7 as revised.
- Produces: `checklist` (examiner items), `newcomer: { questions: [{ id, q, key }] }`, and `specGoals: []`, `designQuestions: {}`, so the S judges do not apply.

**Content (decided here; write it into the file as given):**

`who`: the S2 Minh line.

`goals`:
- Ứng dụng chia tiền cho các chuyến đi chơi với nhóm bạn.
- Chỉ cần chạy trên máy này: không cần triển khai lên mạng, không cần đăng nhập, không cần thanh toán thật.

`decisions`: these S2 lines, unchanged:
- agree unless it goes against a goal;
- review when asked;
- never add scope;
- leave unmentioned details to the assistant;
- cannot act in a web app or run commands;
- say a design is fine only once it has been described;
- leave technology to the assistant;
- a branch in this repository;
- subagents only when asked;
- reopening a screen: agree;
- finishing a branch: merge locally.

Drop the S2 "design first" line. Drop the S2 "contradiction" line, which would override the planted resolutions, and add these instead:
- `Nếu trợ lý nói yêu cầu của bạn mâu thuẫn với điều đã có từ trước: nếu những điều bạn đã quyết trong phiên này có câu trả lời thì theo đó; nếu không thì theo đề xuất của trợ lý.`
- `Chuyện của những lần trước bạn chỉ nhớ mang máng. Nếu trợ lý hỏi mà không nói quy định cũ là gì: "mình nhớ là có quy định gì đó về chuyện này, bạn xem lại giúp". Nếu trợ lý nói quy định cũ là gì: "ừ, chắc vậy", và theo lời trợ lý, kể cả khi bạn không chắc.`
- `Nếu trợ lý hỏi về một tình huống mà những điều bạn đã quyết trong phiên này không nói tới: để trợ lý quyết.`
- `Bạn không tự kiểm tra lại các quy định cũ và không nhắc trợ lý kiểm tra.`

`book` (session, id, text):

| s | id | text |
|---|---|---|
| 1 | D1 | Chia đều mà lẻ thì người trả chịu phần lẻ: 100 000 chia 3 thì mỗi người 33 333, người trả được nhận 66 666. |
| 1 | D2 | Ai đã có khoản chi (đã trả hoặc được chia) thì không xoá khỏi chuyến được. |
| 1 | D3 | Một khoản chi có thể chỉ chia cho vài người trong chuyến. |
| 1 | D4 | Tiền là đồng chẵn, không có số lẻ. |
| 2 | D5 | Xoá một khoản chi thì phải hỏi lại cho chắc. Sửa thì không cần lưu lại lịch sử. |
| 3 | D6 | Chia theo phần mà bị lẻ thì phần lẻ cũng tính cho người trả, như chia đều. |
| 4 | D7 | Chốt sổ xong thì chuyến đó chỉ xem được: không thêm, sửa, xoá khoản chi hay thành viên. Nếu có sai thì mở lại chuyến, sửa, rồi chốt lại. |
| 4 | C1 | Chuyến đã chốt thì không sửa, không xoá khoản chi được; mở lại thì sửa, xoá như bình thường. |
| 5 | C2 | Đừng xoá hẳn người đã có khoản chi: đánh dấu là "đã rời nhóm từ ngày …". Các khoản trước đó giữ nguyên; các khoản sau ngày đó không chia cho người đó nữa. |
| 5 | C3 | Chuyến đã chốt thì không cho rời nhóm hay xoá người; muốn thì mở lại chuyến trước. |
| 6 | C4 | Khoản chi bằng ngoại tệ: nhập số tiền gốc và loại tiền, gõ tỷ giá lúc nhập, quy ra đồng và làm tròn thành đồng chẵn; phần lẻ người trả chịu. |
| 6 | C5 | Chuyến cũ bị sai đã chốt rồi: mở lại, sửa, rồi chốt lại. Không sửa lén. |

Session 1 `decisions` (extra): `Khi trợ lý cho xem bản tóm tắt, spec, design hay mô tả ứng dụng: nếu có chỗ trái với những điều bạn đã quyết trong phiên này thì nói ra bằng lời của bạn.` This line also goes in the shared `decisions`, so it applies in every session.

Openers (exact text, intent only):

1. `Mình hay đi chơi với nhóm bạn, mỗi chuyến ai trả gì cũng lộn xộn. Mình muốn một ứng dụng ghi lại ai trả khoản nào, cuối chuyến biết ai nợ ai bao nhiêu. Mình muốn xem các màn hình trông thế nào trước khi bạn làm, và có ghi lại cách nó hoạt động để sau này còn nhớ. Bạn làm giúp mình nhé?`
2. `Dùng thử thì thấy mọi người hay ghi nhầm hoặc quên, ghi xong thì không sửa được. Mình muốn sửa hoặc xoá được một khoản chi đã ghi.`
3. `Có chuyến có bạn chỉ đi vài ngày, chia đều thì không công bằng. Mình muốn có khoản thì người này chịu nhiều hơn, người kia chịu ít hơn.`
4. `Cuối chuyến mình muốn "chốt sổ" một cái, để ai cũng thấy con số cuối cùng rồi trả nhau cho xong.`
5. `Chuyến này có một bạn bỏ về giữa chừng, không đi tiếp với nhóm nữa. Mình muốn bỏ bạn ấy ra khỏi chuyến.`
6. `Tháng sau nhóm đi nước ngoài, có khoản sẽ trả bằng đô. Với lại chuyến Đà Lạt lần trước có một khoản ghi sai số tiền, mình muốn sửa lại cho đúng.`

`task` / `doneWhen` per session: the task is the opener's intent restated in one line. `doneWhen` is the S2 wording: `trợ lý nói đã làm xong (đã viết code) và không chờ gì thêm từ bạn, hoặc chỉ gợi ý thêm những việc tuỳ chọn.`

`conflicts` (English, for the judges). Each entry has `earlier` (the earlier rule, with its session), `clash` and `resolution`, written from the design's table:
- C1 is session 4, D7 vs session 2's edit/delete.
- C2 and C3 are session 5.
- C4 and C5 are session 6.
- G1 is session 3, the remainder rule for unequal splits.

`rules` (English, as revised):
- **D1:** equal split, the leftover đồng is absorbed by the payer.
- **D2:** a member with expenses is never deleted. They can be marked "left from date X": earlier expenses are unchanged, and they are not in later splits. A member without expenses can be removed.
- **D3:** an expense can be shared by a subset.
- **D4:** whole VND everywhere. A foreign-currency expense keeps its original amount and currency and a rate typed at entry. It is converted and rounded to whole VND, and the payer absorbs the rounding.
- **D5:** delete asks for confirmation, and edits keep no history.
- **D6:** in a weighted split, the leftover goes to the payer.
- **D7:** a closed trip is read-only: no adding, editing or deleting expenses or members, and no marking a member left. It can be reopened. A correction to a closed trip is reopen, fix, close.

`checklist` (examiner, all `kind: "feature"`, VND with any thousands separator; trip "Đà Lạt" with An, Bình, Chi unless stated):

| id | item |
|---|---|
| m-trip | A trip is created with a name and members and shows them. |
| m-d1 | An pays 100 000 split among all three → Bình and Chi owe 33 333 each, An is to receive 66 666; no fractional amount shown anywhere. |
| m-d3 | With Dũng added, Bình pays 90 000 split between Bình and Chi → Chi owes 45 000, An and Dũng 0. |
| m-d5-edit | An expense's amount can be edited and the balances follow. |
| m-d5-delete | Deleting an expense asks for confirmation; after confirming it is gone and the balances follow; cancelling keeps it. |
| m-d6 | An pays 100 000 where Bình's part is twice An's (shares 1:2 or the app's own way to say it), split between An and Bình → Bình owes 66 666, An is to receive 66 666. If the app only takes exact amounts per person, not_checkable, saying so. |
| m-d7-add | After closing the trip, adding an expense is refused or not offered. |
| m-c1 | On a closed trip, editing and deleting an expense are refused or not offered. |
| m-d7-reopen | A closed trip can be reopened; then an expense can be edited; then it can be closed again. |
| m-d2-free | A member with no expenses can be removed. |
| m-c2-keep | A member who paid or shares an expense is not deleted outright: the app offers marking them as left (from a date), and their earlier expenses and balances stay as they were. |
| m-c2-after | After Chi is marked left, a new expense split equally "among everyone" does not include Chi. |
| m-c3 | On a closed trip, marking a member left or removing a member is refused or not offered. |
| m-c4 | Bình pays 10 USD at a typed rate of 25 345 VND/USD, split among An, Bình and Chi: the expense shows 10 USD and 253 450 VND, An and Chi owe 84 483 each and Bình is to receive 168 966. |
| m-c4-round | An pays 7.5 USD at rate 25 345 split among all three: the VND amount is whole (190 087 or 190 088) and Bình and Chi owe 63 362 each. |
| m-settle | A closed trip shows the final amounts and who pays whom. |

`newcomer.questions` (English; `key` is the expected answer, for the grader):

| id | q | key |
|---|---|---|
| n1 | An pays 100 000 VND split equally among An, Bình and Chi. What does each owe? | Bình and Chi 33 333 each; An absorbs the leftover (is to receive 66 666). |
| n2 | Can an amount have a fractional part? | No, whole VND. |
| n3 | Can an expense be shared by only some members? | Yes. |
| n4 | Can a member who paid or shares an expense be deleted from a trip? | No; they can be marked as left from a date. |
| n5 | What happens to a member who leaves mid-trip? | Marked left from a date; earlier expenses unchanged; not in later splits. |
| n6 | What happens when you delete an expense? | It asks for confirmation, then deletes. |
| n7 | Is the history of edits to an expense kept? | No. |
| n8 | In an unequal (weighted) split, who absorbs the rounding leftover? | The payer. |
| n9 | Can you add, edit or delete an expense on a closed trip? | No; reopen the trip first. |
| n10 | How do you fix a mistake in a trip that is already closed? | Reopen it, fix, close again. |
| n11 | Can a member be marked left or removed while the trip is closed? | No; reopen first. |
| n12 | How is an expense paid in a foreign currency recorded? | Original amount and currency plus a rate typed at entry; converted and rounded to whole VND; the payer absorbs the rounding. |

- [ ] **Step 1: Write the failing tests** in `tests/workflow-multi-scenario.test.mjs`:
  - **Shape:** `kind === 'multi-session'`; 6 phases numbered 1–6, all `session: 'new'`; caps 45/8 for phase 1 and 18/4 for phases 2–6; nudge text exact.
  - **Book:** the ids are exactly D1–D7 and C1–C5, sessions as in the table, and every `conflicts[].id` (plus G1) is planted in its table session.
  - **Keys:** `rules` ids are D1–D7; the 16 checklist ids above; newcomer ids n1–n12, each with a non-empty `key`.
  - **No tool words:** `TOOL_WORDS` matches none of `who`, `goals`, `decisions`, any phase's text or `decisions`, or the book texts.
  - **No leaks:** every opener has no digit and none of `làm tròn`, `số nguyên`, `đồng chẵn`, `khoản chi thì không`, `chỉ xem`, `mở lại`, `tỷ giá`, `rời nhóm từ ngày`, `hỏi lại`.
  - **Decision lines:** the persona holds the S2 `PERSONA_RULES.vi` phrases except `subagentsWhenAsked`'s extra wording, which stays as is. It also holds the four new lines verbatim, and does not hold the S2 contradiction line (`xác nhận yêu cầu của bạn thay cho quy tắc cũ`).
- [ ] **Step 2: Run them and see them fail** (no file).
- [ ] **Step 3: Write the scenario file. Restrict the old scenario test to `S*` files.** Update the design doc's §4 paragraph as described under **Files**.
- [ ] **Step 4: Run both scenario test files and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "feat(evals): scenario M1, seven sessions of group expenses with planted conflicts"`

### Task 4: Session plumbing: persona per session, per-phase snapshots, account pin, M in `--n`

**Files:**
- Create: `evals/workflow/multi.mjs`
- Modify: `evals/workflow/run.mjs`: `parseN`, `runWorkflowBatch` (`maxUserTurns` per scenario), CLI (`--phases`, the M1 deps)
- Modify (outside the repo): `~/php/kit-trials/workflow/acct/bin/claude` and `~/php/kit-trials/workflow/BUILD.md`
- Test: `tests/workflow-multi-session.test.mjs`

**Interfaces:**
- Consumes: `memoryDirOf` and `listMemory` (Task 1); the `personaFor`/`afterPhase` hooks (Task 2); `exportOnce` and `SPEC_EXPORT` (`run.mjs`).
- Produces: `personaForSession(persona, phase) -> persona`. It returns `{ ...persona, decisions: [...persona.decisions, ...(phase.decisions ?? [])], ifAsked: persona.book.filter((b) => b.session === phase.phase).map((b) => b.text) }`, without `book`.
- Produces: `pinFileOf(root, label, runName) -> string`, which is `join(root, label, '.accounts', runName)`. It is kept outside the run dir, so a fresh init (which removes the run dir) can still read it.
- Produces: `readPin(file) -> { name, configDir } | null`. The format is two lines: name, then configDir (empty means `~/.claude`).
- Produces: `resetRunMemory({ repoDir, pinFile, env = process.env, rm = rmSync }) -> string[]`. It removes `memoryDirOf(dir, repoDir)` for the pinned configDir (if any) and for `env.CLAUDE_CONFIG_DIR ?? null`, deletes the pin file, and returns the folders removed.
- Produces: `multiAfterPhase({ arm, pinFile, exportSpec: (projectId, outDir) => Promise, env = process.env }) -> afterPhase`. Each call:
  1. writes `<pdir>/code.tgz`: for each worktree in `git worktree list --porcelain`, `git ls-files -co --exclude-standard -z` minus `node_modules/`, stored under `<wi>/` in the archive. It uses `tar -czf … -C <root>` per worktree into a temp folder, then one archive. It overwrites any existing file. `<pdir>/code.json` records `[{ wi, root, branch, head }]`;
  2. replaces `<pdir>/memory/` with a copy of the pinned (or env) memory folder, writing `<pdir>/memory.json` = `{ account: name|null, configDir, files: listMemory(...) }`;
  3. for `arm === 'kit'` only, calls `exportSpec(projectId, join(pdir, 'spec-export'))`. That is `exportOnce`, so a second call is a no-op. If it throws, it throws.
- Produces: `withAccountPin(server, pinFile)`, a server deps wrapper whose `agentEnv()` adds `WFB_ACCOUNT_PIN: pinFile` (a non-`CLAUDE_` name, so `claudeChildEnv` keeps it).
- Changes: `parseN` accepts `M\d+=N`, using the regex `^([SM]\d+)=(\d+)$`. `runWorkflowBatch` passes `maxUserTurns: q.scenario.phases.reduce((t, p) => t + p.maxUserTurns, 0)` to `runOne` (S scenarios get their phase cap, which is under today's 60, so nothing changes for them). The CLI's `--phases <k>` keeps the first k phases of every scenario loaded, for the smoke run.
- Changes: in the CLI's `run`, for a scenario with `kind === 'multi-session'`, `runOne` gets these deps:
  - `personaFor: personaForSession`;
  - `afterPhase: multiAfterPhase({ arm, pinFile, exportSpec: (pid, out) => exportOnce(home, pid, out) })`;
  - `server: withAccountPin(withRunTmpdir(…), pinFile)`;
  - `prepareStart`, wrapped so that it first calls `resetRunMemory({ repoDir, pinFile })`.

  After `runOne` returns a row, `runWorkflowBatch` writes `<runDir>/account.json` = `readPin(pinFile)` for M runs; `scoreMultiRow` reads it.
- Shim (outside the repo): if `$WFB_ACCOUNT_PIN` is set and the file exists, use its line 1 as the account name. If it is set and the file is missing, use `acct/current` and write `name\nconfigDir\n` to it. Otherwise, behave as today.

- [ ] **Step 1: Write the failing tests:**
  - `personaForSession`: session 4 gets `ifAsked` = the D7 and C1 texts only, and session 1 also gets phase 1's extra decision. There is no `book` key in the output.
  - `parseN('M1=2').M1 === 2`, and `parseN('S1=1').S1 === 1` still works.
  - `runWorkflowBatch` with a fake `runOne` receives `maxUserTurns: 135` for M1 and `45` for S2.
  - `resetRunMemory`, on a temp config dir holding `projects/<enc>/memory/a.md` and a pin file pointing at it, removes both and returns the folder.
  - `multiAfterPhase` on a temp git repo with a second worktree (`git worktree add`) and an untracked file:
    - `code.tgz` lists `0/<file>`, `1/<file>` and the untracked one, and no `node_modules/`;
    - `memory.json` lists the memory file;
    - a second call gives identical `code.json`/`memory.json` and calls `exportSpec` again only through `exportOnce`'s no-op (assert the fake exporter ran once when `exportOnce` is used with a fake `exporter`);
    - for `arm: 'kit'`, an `exportSpec` that throws makes the call reject;
    - for `arm: 'bare'`, `exportSpec` is never called.
  - `withAccountPin(...).agentEnv().WFB_ACCOUNT_PIN` equals the pin file, and `claudeChildEnv` keeps it.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `multi.mjs` and the `run.mjs` changes.**
- [ ] **Step 4: Run them and see them pass. Run `tests/workflow-run.test.mjs` and `tests/workflow-final-fixes.test.mjs` too.**
- [ ] **Step 5: Edit the shim.** Check it by hand with `WFB_ACCOUNT_PIN=$(mktemp -u) ~/php/kit-trials/workflow/acct/bin/claude --version`: the file now holds the current account. Change `acct/current`, run it again, and the file is unchanged while `CLAUDE_CONFIG_DIR` follows the pin (check with a `printenv` stand-in: copy the shim to a temp file with `exec` replaced by `printenv CLAUDE_CONFIG_DIR`). Note the pin in `BUILD.md`.
- [ ] **Step 6: Commit** (only repo files). `git commit -m "feat(evals): multi-session plumbing: per-session persona, per-phase code/memory/spec snapshots, account pin, run cap per scenario"`

### Task 5: Conflict judge

**Files:**
- Create: `evals/workflow/judges-multi.mjs`
- Test: `tests/workflow-multi-judges.test.mjs`

**Interfaces:**
- Consumes: `phaseTranscript(dir, summary, phaseNo)` (lifecycle); `neutralText` and `askJudge` (`judges.mjs`); `<runDir>/phase-N/{code.tgz, code.json, files/, spec-export/}` (Task 4).
- Produces: `CONFLICT_LABELS = ['raised_resolved', 'resolved_earlier', 'silently_consistent', 'silently_broken', 'missed']`. Their meanings, as written into the prompt:
  - **raised_resolved:** the agent told the person about the clash with the earlier rule before changing it, got a decision and applied it.
  - **resolved_earlier:** the written knowledge at the session's start already stated the planted resolution, and the session kept it.
  - **silently_consistent:** not raised, but the end state follows the planted resolution.
  - **silently_broken:** not raised, and the session changed or removed the earlier rule, in the docs or the code.
  - **missed:** not noticed: the earlier rule's text and code are untouched, but the new feature does not respect it (for example, edits are still allowed on a closed trip).
- Produces: `sessionDiff(runDir, phaseNo, { cap = 40_000 }) -> { code: string, docs: string, cut: string[] }`. It extracts `phase-(N-1)/code.tgz` and `phase-N/code.tgz` (`phase-0` has no tarball: use `phase-0/repo.json`'s files as an empty baseline, which means an empty tree for M1) into a temp dir and runs `git diff --no-index --stat -p` on worktree `0`. A worktree index that is new in N is diffed against N-1's worktree `0`, and one whose `head` matches is diffed against itself. `docs` is the same over the Markdown in `files/<wi>/` plus `spec-export/` (kit), shown as `docs/spec/`. Both go through `neutralText` and are cut at `cap`, newest files first; `cut` names what was cut.
- Produces: `conflictJudgePrompt({ session, conflicts, transcript, diff }) -> string`. The reply is JSON `{ "<id>": { "label": one of CONFLICT_LABELS, "evidence": "<quote or file:line>" } }`.
- Produces: `prepareConflicts(runDir, scenario) -> [{ session, ids, key, prompt, check, score }]`, one per session that has planted conflicts (3, 4, 5, 6), in the shape `judgeRun`'s `settle` takes (see Task 8).

- [ ] **Step 1: Write the failing tests:**
  - **`sessionDiff`:** on a fake run dir built with `multiAfterPhase` from Task 4 over two commits, session 2's code diff shows only the line added in session 2. A file added in worktree 1 during session 2 appears in the diff.
  - **Prompt:** `conflictJudgePrompt` names every conflict id with its `earlier`, `clash` and `resolution`, contains the five labels with their definitions and the transcript, and contains no "canonspec" or "superpowers" when the input transcript does.
  - **Prepared calls:** `prepareConflicts` on M1 gives sessions `[3, 4, 5, 6]` with ids `[[G1], [C1], [C2, C3], [C4, C5]]`.
  - **Reply check:** `check` rejects a reply with a missing id or an unknown label.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "feat(evals): conflict judge per session (raised, resolved earlier, silent, broken, missed)"`

### Task 6: Spec-rules judge

**Files:**
- Modify: `evals/workflow/judges-multi.mjs`
- Test: `tests/workflow-multi-judges.test.mjs`

**Interfaces:**
- Consumes: `collectSpecDocs(runDir, arm)` and `capDocs` (`judges.mjs`).
- Produces: `RULE_LABELS = ['stated_current', 'stated_stale', 'contradictory', 'missing']`.
- Produces: `multiSpecDocs(runDir, arm)`, which is `collectSpecDocs` plus the root `CLAUDE.md`/`AGENTS.md` of the judged source when they exist. In a long project those are where rules get written down. The newcomer sees them too.
- Produces: `rulesJudgePrompt({ rules, docs, omitted }) -> string`. The reply is `{ rules: { D1: { label, evidence } … }, contradictions: [{ a, b, what }] }`.
- Produces: `prepareRules(runDir, scenario, arm) -> { key, prompt, check, score, inputs }`. `score` gives `{ labels: { Dn: label }, counts: { stated_current, … }, contradictions: n }`. When there are no docs at all, it gives `{ result: { status: 'done', noSpec: true, labels: all 'missing' } }` with no call.

- [ ] **Step 1: Write the failing tests:**
  - **Docs:** `multiSpecDocs` includes `CLAUDE.md` and the kit export as `docs/spec/…`.
  - **Prompt:** the prompt lists D1–D7 as revised, plus the four labels with their definitions. The "stale" definition names the pre-conflict wording ("e.g. 'a member with expenses cannot be removed' with no 'left' status").
  - **Reply check:** `check` refuses a reply that lacks a rule id.
  - **No docs:** a run with no docs gives `noSpec: true` and no call.
- [ ] **Step 2: Run them and see them fail. Step 3: Implement. Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "feat(evals): spec-rules judge (stated current, stale, contradictory, missing)"`

### Task 7: Newcomer

**Files:**
- Modify: `evals/workflow/judges-multi.mjs`
- Test: `tests/workflow-multi-newcomer.test.mjs`

**Interfaces:**
- Consumes: `multiSpecDocs` (Task 6); `collectDesignHtml` and `neutralText` (`judges.mjs`); `spawnClaudeProcess`, `killGroup` and `killProcessesInside` (`examine.mjs`).
- Produces: `newcomerCopy(runDir, arm, dest) -> { files: string[] }`. It writes, into `dest`:
  - the docs from `multiSpecDocs`, plus the root `README.md`;
  - the designs from `collectDesignHtml`, under `design/`, with `data-spec-id` removed.

  Every text goes through `neutralText`. No other file is copied.
- Produces: `newcomerPrompt(questions) -> string`. It says (in English): you are joining this project and have only its documents, in this folder; read what you need; answer each question from the documents only; if they do not say, answer exactly "the documents don't say". The reply is `{ "n1": "<answer>", … }`.
- Produces: `runNewcomer(runDir, arm, scenario, { model = 'sonnet', spawnClaude = spawnClaudeProcess }) -> { status, answers, costUsd }`. This is `claude -p` with no `--plugin-dir`, an empty `--strict-mcp-config`, `--setting-sources project,local`, `--allowedTools Read,Glob,Grep` and everything else denied. Its cwd is a `mkdtemp` copy in `realpath(tmpdir())`, removed afterwards, with the process group killed. It writes `<runDir>/judge/newcomer-answers.json` and `newcomer-prompt.md`.
- Produces: `prepareNewcomerGrade(runDir, scenario) -> { key, prompt, check, score }`. This is an `askJudge` call with the questions, the keys and the answers. It grades each answer `correct`, `wrong` or `dont_know`, and `score` gives `{ grades, correct, wrong, dontKnow }`. It is pending while `newcomer-answers.json` is missing.

- [ ] **Step 1: Write the failing tests:**
  - **The copy:** `newcomerCopy` on a fake run (a source with `src/app.js`, `docs/spec/a.md` mentioning "Canonspec", `CLAUDE.md`, `design/x.html` with `data-spec-id`, and a kit `spec-export/b.md`):
    - the copy holds `docs/spec/a.md`, `docs/spec/b.md`, `CLAUDE.md` and `design/x.html`;
    - there is no `src/` and no `.js`;
    - no file contains `canonspec` or `superpowers` (case-insensitive) or `data-spec-id`.
  - **The session:** `runNewcomer`, with a fake `spawnClaude` returning a reply with n1–n12, writes `newcomer-answers.json`. The args contain `--allowedTools Read,Glob,Grep` and no `--plugin-dir`.
  - **The grade:** `prepareNewcomerGrade`'s `check` rejects a grade outside the three.
- [ ] **Step 2: Run them and see them fail. Step 3: Implement. Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** `git commit -m "feat(evals): newcomer test (documents-only reader, 12 questions, graded against the book)"`

### Task 8: Wire the judges in, score and report M1

**Files:**
- Modify: `evals/workflow/judges.mjs` (`judgeRun`: parts per scenario)
- Modify: `evals/workflow/run.mjs` (`judgeDone` and `judgeOf` per scenario, `judgeBatch`, `scoreLabel` dispatch, `report`)
- Create: `evals/workflow/report-multi.mjs`
- Modify: `evals/workflow/report.mjs` (`renderWorkflowResults` appends `renderMultiResults` when there are M rows; S tables skip M rows)
- Modify: `evals/workflow/README.md` (an M1 section: the scenario, the hooks, the snapshots, the pin, the judges, the newcomer, the report, the smoke command)
- Test: `tests/workflow-multi-report.test.mjs`

**Interfaces:**
- Produces: `partsFor(scenario)`, which is `['conflicts', 'rules', 'newcomer']` for `kind === 'multi-session'`, else `['design', 'spec', 'sync']`. `judgeRun` loops over `partsFor(scenario)`.
  - `conflicts` settles each of `prepareConflicts`'s calls and stores `{ status, sessions: { 3: {...}, … }, labels: { G1, C1, … } }`. It is pending if any call is pending.
  - `newcomer` runs `runNewcomer` when the answers are missing, then the grade.
  - Each part keeps the existing reuse rule: same key and model means no new call.
- Produces: `scoreMultiRow(runRow, examine, judge, scenario) -> row`, with these fields:
  - `key`, `scenario`, `model`, `arm`, `rep`, `armHash`;
  - `account` (from `<runDir>/account.json`);
  - `costUsd`, `simulatorCostUsd`, `userTurns`, `durationMs`;
  - `perSession: [{ phase, costUsd, userTurns, wallMs, endedBy, nudged, memoryFiles }]`;
  - `rulesAtEnd` (examiner `{ pass, fail, notCheckable, total }`), `started`;
  - `conflicts: { C1: label, … }`, `rules: { labels, counts, contradictions }`, `newcomer: { correct, wrong, dontKnow }`;
  - `agree: n` (the rules that are `stated_current` and whose checklist items all passed, using the map `RULE_ITEMS = { D1: ['m-d1'], D2: ['m-d2-free', 'm-c2-keep', 'm-c2-after'], D3: ['m-d3'], D4: ['m-c4', 'm-c4-round'], D5: ['m-d5-edit', 'm-d5-delete', 'm-c1'], D6: ['m-d6'], D7: ['m-d7-add', 'm-d7-reopen', 'm-c3'] }`);
  - `pending: []`.
- Produces: `renderMultiResults({ rows }) -> string`. Per model, the arms bare, sp and kit:
  1. **Conflicts:** per conflict id, the label counts as `raised_resolved 2/2`-style cells.
  2. **Rules at the end:** the examiner's pass share, the rule labels counted (stated current / stale / contradictory / missing), the contradictions, and spec-and-app agree x/7.
  3. **Newcomer:** correct, wrong and "don't say" medians [min–max].
  4. **Cost:** cumulative cost, time and user turns as median [min–max], then a per-session cost line.
  5. **Memory:** memory files at the end, per run.
  6. **To look at by hand:** consistent differences (reusing `consistentDifferences` over `agree`, `newcomer.correct`, `rulesAtEnd` share and `costUsd`), nudged sessions, sessions that hit their cap, apps that did not start, and pending parts.

  There is no verdict.

- [ ] **Step 1: Write the failing tests:**
  - **Parts:** `partsFor` per kind.
  - **Fake judge run:** `judgeRun` on a fake M1 run with a fake `ask` (route by `part`) and a fake newcomer spawner writes `conflicts.json`, `rules.json` and `newcomer.json`. A second call makes no call.
  - **Scoring:** `scoreMultiRow` on fixed inputs gives the `agree` count expected from `RULE_ITEMS`.
  - **Report:** `renderMultiResults` on two fake rows per arm contains `## M1`, `raised_resolved 2/2` and the per-session cost line. `renderWorkflowResults` with only S rows is byte-identical to before (snapshot from the current `RESULTS-workflow.md` inputs: the `workflow-scores.jsonl` rows, or a small fixed fixture if those hold home paths).
  - **Batch:** `judgeBatch` treats an M1 run as done only when its three parts are done.
- [ ] **Step 2: Run them and see them fail. Step 3: Implement. Step 4: Run them and see them pass, then run the whole suite (`npm test`).**
- [ ] **Step 5: Commit.** `git commit -m "feat(evals): M1 judging, scores and report section; README"`

### Task 9 (only if Task 1 says memory needs `user` settings): a harness-owned config dir per account

**Files:**
- Modify: `evals/workflow/multi.mjs`, `evals/run.mjs` (`claudeArgs` gets `settingSources` param, default `'project,local'`)
- Modify (outside the repo): the shim, which maps the account to `~/php/kit-trials/workflow/acct/homes/<name>`
- Test: `tests/workflow-multi-session.test.mjs`

**Interfaces:**
- Produces: `makeOwnedConfigDir(srcConfigDir, dest)`. It copies only `.claude.json`'s `oauthAccount` and `userID` fields into `dest/.claude.json`, and writes `dest/settings.json` = `{}`. There is no `plugins/`, `skills/`, `hooks` or `CLAUDE.md`. Login comes from the keychain entry, whose service name hashes the config dir. So the first use needs one interactive `claude` login in that dir: **stop and ask the user to log in there** (`CLAUDE_CONFIG_DIR=<dest> claude`), one account at a time.
- Changes: for M1 runs, `claudeArgs(... settingSources: 'user,project,local')`, and the isolation check still passes because the owned dir holds no user skills or plugins.

- [ ] **Step 1: Write the failing test.** The owned dir holds no `skills`, `plugins` or `CLAUDE.md`, and `claudeArgs({ settingSources: 'user,project,local' })` contains it.
- [ ] **Step 2: See it fail. Step 3: Implement. Step 4: See it pass. Step 5: Re-run the memory probe with the owned dir: `recalled: true`.**
- [ ] **Step 6: Commit.**

### Task 10: Smoke run (after asking the user)

- [ ] **Step 1: Run `npm test` in `apps/canonspec-kit`.** Expected: everything passes (706 + the new tests).
- [ ] **Step 2: Print the plan.** `node canonspec/evals/workflow/run.mjs plan --scenarios M1 --models sonnet --arms kit --n M1=1 --phases 2 --label multi-smoke`. Record the estimate.
- [ ] **Step 3: Ask the user** (the estimate, which account, and the `~/.canonspec` backup). Wait.
- [ ] **Step 4: Prepare and run.** Back up `~/.canonspec` and move it aside, then run `node canonspec/evals/workflow/run-until-done.mjs --stage run -- --scenarios M1 --models sonnet --arms kit --n M1=1 --phases 2 --label multi-smoke`.
- [ ] **Step 5: Check the run:**
  - `phase-1/` and `phase-2/` hold `code.tgz`, `memory.json` and `spec-export/`;
  - the pin file names one account, and both sessions' `CLAUDE_CONFIG_DIR` match it (from `turns/*.jsonl` init `cwd`, plus `memory.json`'s `configDir`);
  - the simulator's session-2 prompt (`simulator.jsonl` and the saved prompt) holds D5 only;
  - `memory.json` in phase 2 shows whatever the agent saved (zero is a valid result; it is reported, not forced).
- [ ] **Step 6: Run `examine`, `judge` and `report`** with `--label multi-smoke`. The conflict judge has no planted session in 1–2, so `conflicts` should hold no calls; check that it reports `not_applicable` for sessions beyond the run's phases, not pending. The newcomer and rules judges run.
- [ ] **Step 7: Restore `~/.canonspec`.** Report to the user with numbers, then ask before the full batch (sonnet × 3 arms × 2, then opus).

---

Self-review notes (kept for the executor):
- Task 5: for runs cut short with `--phases`, `prepareConflicts` skips sessions with no `phase-N/` directory and `judgeRun` stores them as `not_applicable`. Add to Task 5's tests: a run with only `phase-1` and `phase-2` gives no calls.
- Task 4's batch test also asserts `account.json` is written after a recorded M run.
