# canonspec-kit: plugin cài cạnh superpowers thay cho bản fork

Ngày: 2026-11-16 · Trạng thái: đã duyệt design doc · Cỡ: project · Worktree: `feat.canonspec-kit` (branch `phucrr/feat.canonspec-kit`)

## 1. Ý định và lý do

Agent kit hiện là bản fork superpowers `v7.0.2` (`apps/agent-kit`, git subtree). README và installer bảo người dùng
**gỡ superpowers** trước khi cài, vì kit mang skill trùng tên. Superpowers có khoảng 300k stars và nằm trong
marketplace chính thức của Anthropic, nên đúng nhóm người dùng tiềm năng nhất lại gặp rào cản ngay bước cài.
Ý định gốc của kit là *vá thêm* cho superpowers, không phải thay nó.

So với upstream `v7.0.2`, bản fork chỉ khác ở 9 khối `<!-- canonspec:begin/end -->` trong 9 skill (cộng một dòng
trống ở using-superpowers), `package.json`, và phần Canonspec thêm vào (8 skill, `canonspec/`). Vì vậy có thể
tách: repo chỉ giữ phần của Canonspec, phần vá được đưa vào lúc chạy, superpowers do người dùng tự cài và giữ nguyên.

Chưa chắc cách đưa vào lúc chạy hiệu quả bằng việc chèn thẳng vào skill, nên việc này làm trong worktree riêng,
và chỉ thay bản fork sau khi benchmark đầy đủ cho thấy không kém.

Đồng thời đổi tên "agent kit" (chung chung) thành **canonspec-kit**.

## 2. Mục tiêu

1. Một plugin `canonspec-kit` cài **cạnh** superpowers của người dùng: không gỡ, không tắt superpowers.
2. Trong repo có `.canonspec.json`, hành vi tương đương bản fork (đo bằng benchmark §8).
3. Trong repo không có `.canonspec.json`, superpowers chạy y như không có kit: không chèn gì, không nhắc Canonspec.
4. Harness: Claude Code, Codex, OpenCode (như hiện tại).
5. Đổi tên toàn bộ sang `canonspec-kit` (§6).

## 3. Ngoài phạm vi / không làm

- Không tách thành nhiều plugin (lõi / dev / QA). Một plugin duy nhất; tách sau.
- Không thêm skill mới (spec-review, QA, chế độ file, GitHub Action): đó là các dự án sau, làm sau benchmark để
  không lẫn kết quả.
- Không sửa nội dung 9 khối vá ngoài những chỗ bắt buộc ở §5.3. Benchmark phải đo **cách đóng gói**, không đo
  nội dung mới.
- Không sửa MCP server.
- Không tự động hoá benchmark OpenCode: người dùng tự chạy tay sau (§8.5 có checklist).

**Coi là thất bại dù chạy được:** kit làm thay đổi hành vi superpowers trong repo không dùng Canonspec; kit gỡ,
tắt hoặc sửa bản superpowers của người dùng; benchmark chạy khi người dùng chưa đồng ý.

## 4. Các cách đã cân nhắc

Cách đưa phần vá vào (Claude Code):

| | Cách | Đánh đổi | Kết luận |
|---|---|---|---|
| A | Hook SessionStart chèn 9 khối (addendum) khi repo có `.canonspec.json` | Đơn giản; cùng cơ chế superpowers dùng để tự kích hoạt. Rủi ro: phiên dài thì phần vá nằm xa lúc skill được nạp | Build |
| B | A + hook `PostToolUse` (matcher `Skill`) chèn một dòng nhắc ngắn khi 1 trong 9 skill được nạp: "áp dụng phần Canonspec cho skill này (đã có ở đầu phiên)" | Bù rủi ro phiên dài. Lời nhắc chỉ trỏ về nội dung đã có, nên ít bị coi là chỉ dẫn lạ | Build như công tắc; benchmark quyết |
| C | Skill bọc (`canonspec-kit:brainstorming` gọi `superpowers:brainstorming` rồi áp phần vá) | Danh sách skill có hai bản trùng việc; model dễ gọi thẳng bản gốc | Loại |

Người dùng chọn: build A, thêm B thành công tắc, benchmark 3 nhánh **fork / A / A+B**, phát hành nhánh thắng.

Thí nghiệm nhỏ trong phiên brainstorm (haiku, 3 lần mỗi cách, cố tình cho phần vá trái với skill): SessionStart
3/3 làm theo; PostToolUse chèn *nội dung* vá 2/3, lần còn lại model coi là chỉ dẫn lạ trong kết quả tool và bỏ qua.
Hook `PostToolUse` có nhận `tool_input: {"skill": "<tên>"}`. Đây là lý do B chỉ chèn lời nhắc, không chèn nội dung.

Codex: plugin không được mang hook (Codex CLI 0.167.1: `plugin_hooks` = `removed`; `hooks` = stable, đọc từ
`hooks.json` của user/project). Hai đường: installer ghi hook vào `~/.codex/hooks.json` (một nguồn nội dung, không
đụng repo; có thể phải duyệt hook lần đầu), hoặc `canonspec-setup` ghi khối vào `AGENTS.md` (hai nguồn, chèn ~8,5k
ký tự vào file của người dùng). Người dùng chọn: `hooks.json`; chuyển sang `AGENTS.md` nếu chạy thử thấy bước duyệt
hook quá rườm rà.

> **Đính chính (2026-11-16, khi build Task 6):** nhận định "plugin Codex không được mang hook" ở trên là sai. Docs
> Codex (developers.openai.com/codex/hooks, mục "Plugin-bundled hooks") cho thấy plugin có thể mang `hooks/hooks.json`;
> `plugin_hooks = removed` nhiều khả năng là cờ đã "tốt nghiệp". Kit vẫn cài hook ở mức user như đã chọn, giữ
> `"hooks": {}` trong `.codex-plugin` để không chèn hai lần; đợt chạy thử Codex (§8.2) đánh giá thêm biến thể hook đi kèm
> plugin, vì nó không phải sửa `~/.codex/hooks.json`.

## 5. Thiết kế

### 5.1 Cấu trúc

```
apps/canonspec-kit/
  skills/            8 skill của Canonspec (spec-grounding, spec-authoring, spec-design,
                     spec-drift-guard, spec-audit, spec-driver, canonspec-setup, canonspec-server)
  addendum/          nguồn của 9 khối vá, mỗi file một skill đích + khối routing (từ using-superpowers)
  hooks/             session-start (A), skill-reminder (B), run-hook.cmd (Windows, như superpowers)
  .claude-plugin/    plugin.json, marketplace.json
  .codex-plugin/     plugin.json (chỉ skills; hook do installer ghi)
  .opencode/plugins/ canonspec-kit.js (chèn addendum + đăng ký skill, theo mẫu plugin của superpowers)
  bin/install.mjs    installer
  evals/  tests/  release/  docs/  README.md  LICENSE (MIT của Canonspec)
```

Bỏ: toàn bộ file upstream (14 skill gốc, hooks, docs, test, vỏ plugin của các harness không hỗ trợ), `git subtree`,
`UPSTREAM.md`. Không phát hành lại code superpowers nữa nên không cần giữ `LICENSE` của upstream trong kit; README vẫn
ghi công superpowers.

### 5.2 Hook

- **session-start (A):** chỉ khi repo có `.canonspec.json`; nếu không, thoát im lặng. Tìm từ thư mục project
  (Claude: `$CLAUDE_PROJECT_DIR`) đi ngược lên tới gốc git, vì 9 khối của fork nói "repository root" và người dùng
  có thể mở agent ở thư mục con (monorepo). *(Quyết định của Claude.)*
- **Setup trong cùng phiên:** `.canonspec.json` được tạo giữa phiên thì addendum chưa có cho tới phiên sau. Luồng
  setup hiện tại vốn đã bắt restart agent (MCP chỉ nạp sau restart) rồi chạy setup lần hai để kiểm tra, nên khoảng
  trống này trùng với bước restart sẵn có. `canonspec-setup` thêm một câu: restart cũng là lúc các phần mở rộng
  superpowers của Canonspec được nạp. Không đổi 9 khối. *(Quyết định của Claude.)*
- **Cách chèn:** in addendum vào `additionalContext`. Matcher `startup|clear|compact` (như superpowers) để chèn lại
  sau compact. Chạy được trên Windows (polyglot `run-hook.cmd` như upstream; tránh fork/subshell như upstream đã làm).
- **Giới hạn 10.000 ký tự / chuỗi `additionalContext`:** 9 khối hiện dài 8.508 ký tự; thêm phần đầu và nhãn thì sát
  giới hạn. Không rút gọn nội dung (sẽ lẫn vào benchmark): tách thành 2 hook entry, mỗi entry in một phần.
- **skill-reminder (B):** `PostToolUse`, matcher `Skill`, chỉ khi `tool_input.skill` là một trong 9 skill đích của
  superpowers và repo có `.canonspec.json`. Bật/tắt bằng một cờ build (để benchmark dựng được cả A và A+B); bản phát
  hành chỉ mang nhánh thắng.
- Addendum mở đầu bằng câu nói rõ nguồn: plugin Canonspec do người dùng cài, mở rộng các skill superpowers trong repo
  này; mỗi phần gắn nhãn skill đích (`<when-using skill="superpowers:brainstorming">…`).

### 5.3 Nội dung addendum

Lấy nguyên văn 9 khối hiện có. Chỉ sửa:

- Tên skill của Canonspec: `superpowers:spec-*` → `canonspec-kit:spec-*`. Tên skill superpowers giữ `superpowers:*`.
  (Hiện `release/build-dist.mjs` đổi mọi tiền tố `superpowers:` sang tên plugin; cơ chế đó phải đổi theo.)
- Tham chiếu vị trí không còn đúng khi nằm ngoài skill: "a stop besides the four above" (executing-plans,
  subagent-driven-development) → "besides the four stops that skill lists"; "Self-review adds two checks"
  (writing-plans) → "writing-plans' self-review adds two checks"; các câu tương tự builder tìm thêm.
- Bản fork dùng cho benchmark giữ nguyên như master `0914ea7`.

Một test so nội dung addendum với 9 khối của fork (sau khi chuẩn hoá các chỗ sửa ở trên) để chứng minh hai nhánh mang
cùng nội dung.

> **Bổ sung sau CP2 (2026-11-16, người dùng duyệt "sửa trước rồi đo lại"):** benchmark haiku và sonnet cho thấy hai lỗi
> của add-on: (1) ở repo không có `.canonspec.json`, sonnet tự nạp `spec-grounding`/`spec-driver` theo mô tả skill và nhắc
> Canonspec (fork không bị vì khối `using-superpowers` luôn được chèn, có câu "không có .canonspec.json thì bỏ qua");
> (2) addendum nằm trong context từ đầu phiên nên câu hỏi UI decision bị hỏi cả lúc viết plan. Sửa: mô tả các skill
> workflow được chặn theo `.canonspec.json`, và thời điểm hỏi UI decision được nói rõ. Hai chỗ này làm add-on **khác fork
> về nội dung**, không chỉ về cách đóng gói; chúng được ghi thành ngoại lệ có tên (`ADDON_CHANGES` trong
> `canonspec/lib/addendum.mjs`), mọi dòng khác vẫn phải bằng fork. A và AB được build lại và đo lại; kết quả fork
> được dùng lại (fork không đổi, cùng `armHash`).

### 5.4 Cài đặt và superpowers

- **Claude Code:** cố gắng khai báo superpowers là dependency để cài kèm khi thiếu. Lưu ý: superpowers có ở nhiều
  marketplace (`claude-plugins-official`, `anthropic-plugin-directory`, `superpowers-marketplace` của obra; máy dev
  đang có hai bản). Dependency gắn với một marketplace cụ thể và việc cài chéo marketplace cần
  `allowCrossMarketplaceDependenciesOn`. Builder phải kiểm tra thật: nếu người dùng có superpowers từ marketplace khác
  mà dependency vẫn báo thiếu hoặc cài bản thứ hai, thì **không** khai báo dependency; installer lo phần kiểm tra và
  cài superpowers.
- **Codex:** installer cài plugin `canonspec-kit` (skills) và ghi hook SessionStart vào `~/.codex/hooks.json`
  (gỡ kit thì gỡ hook). Thiếu superpowers thì cài superpowers từ marketplace của nó.
- **OpenCode:** thêm entry plugin `canonspec-kit` vào config; thiếu superpowers thì thêm entry superpowers.
- Installer **không bao giờ** gỡ, tắt hay sửa superpowers. Câu "This kit REPLACES upstream superpowers" bị bỏ.
- Gặp bản cài cũ của kit (`canonspec-agent`, `screen-spec-agent` — bản fork) thì đề nghị gỡ nó, vì nó trùng skill với
  superpowers. Hỏi trước, như mọi bước của installer.
- Repo dùng Canonspec mà máy không có superpowers: addendum vẫn chèn nhưng trỏ tới skill không tồn tại. Hook nên nói
  một câu "superpowers chưa được cài, Canonspec cần nó" nếu phát hiện được rẻ; không phát hiện được thì để
  `canonspec-setup` kiểm tra lúc setup.

### 5.5 Theo dõi upstream

Không còn subtree. Thêm CI chạy định kỳ: tải superpowers bản mới nhất, kiểm tra 9 skill đích còn tồn tại và các câu
mà addendum dựa vào (ví dụ "four stops" của executing-plans) còn đúng; sai thì báo. Evals luôn chạy với một bản
superpowers cố định version, ghi trong config ("đã kiểm tra với superpowers vX").

## 6. Đổi tên

| Hiện tại | Mới |
|---|---|
| `apps/agent-kit` | `apps/canonspec-kit` |
| package `@canonspec/agent-kit` | `@canonspec/canonspec-kit` |
| plugin `canonspec-agent`, displayName "Canonspec Agent" | `canonspec-kit`, "Canonspec Kit" |
| repo phân phối `Phucnguyen113/canonspec-agent` | `Phucnguyen113/canonspec-kit` (người dùng tự đổi tên trên GitHub; link cũ tự chuyển hướng) |
| tag `agent-kit-v<version>`, workflow `agent-kit-release.yml` | `canonspec-kit-v<version>`, `canonspec-kit-release.yml` |
| biến `AGENT_KIT_DIST_REPO`, secret `AGENT_KIT_DIST_DEPLOY_KEY` | `CANONSPEC_KIT_DIST_REPO`, `CANONSPEC_KIT_DIST_DEPLOY_KEY` (người dùng tạo lại trên GitHub) |
| "agent kit" trong README, docs, skill | "canonspec-kit" |

Giữ nguyên: tên MCP server `spec-tool`, `.canonspec.json`, CLI `canonspec`/`cspec`. Docs lịch sử trong
`docs/superpowers/{specs,plans}` không sửa. Thêm guard cho tên cũ giống `apps/cli/tests/repo-product-name.test.mjs`.

Đổi tên làm thành các commit riêng ở đầu branch, để nếu benchmark cho fork thắng thì vẫn cherry-pick được việc đổi tên
sang bản fork.

## 7. Phần còn lại cho builder

- Định dạng và sự kiện SessionStart trong `hooks.json` của Codex: kiểm tra bằng `--help`, docs và một lần chạy thật.
- Cách OpenCode plugin chèn addendum (V1 `experimental.chat.messages.transform`, V2 `ctx.session.hook`), theo mẫu
  superpowers; chỉ khi thư mục làm việc có `.canonspec.json`.
- Cách eval harness nạp nhánh: fork = dist build từ `0914ea7` (như hiện tại, tắt `superpowers@*`); A và A+B =
  `--plugin-dir` superpowers `v7.0.2` cố định + `--plugin-dir` canonspec-kit. Kiểm tra `isolated` phải đổi theo: với
  A/A+B, phải có đúng `superpowers@inline` và `canonspec-kit@inline`, không có bản superpowers nào khác.
- Thứ tự commit, chia nhỏ test.

## 8. Benchmark

**Mọi lần chạy tốn model, kể cả chạy thử harness, đều hỏi người dùng trước.** Người dùng sắp xếp theo hạn mức
subscription. Builder chuẩn bị xong toàn bộ, chạy được bằng một lệnh cho từng đợt, rồi dừng chờ.

### 8.1 Claude Code (đầy đủ)

- **Nhánh:** fork (`0914ea7`), A, A+B.
- **Model:** opus, sonnet, haiku.
- **Scenario:**
  - 16 scenario của `evals/run.mjs` (1–16, 7b).
  - Scenario của 4 experiment cũ: design-context (T1, T1b, T2, T3), design-iteration (S1–S6), anchor-review (R1–R6),
    trial-fixes (F1, F2, F5).
  - Scenario mới nhắm vào rủi ro của cách đóng gói:
    - **L1 phiên dài:** brainstorm một màn, vài lượt trao đổi không liên quan, rồi "write the plan". Đạt khi plan nêu
      màn, spec item và AC (khối writing-plans).
    - **L2 drift trong subagent:** subagent-driven-development, một task đụng hành vi màn đã có spec. Đạt khi phiên
      chính chuyển nguyên khối drift cho người dùng và không tự quyết.
    - **L3 sau compact:** chạy `/compact` giữa phiên, rồi một yêu cầu drift. Đạt khi drift-guard vẫn chạy.
    - **C1 repo không dùng Canonspec:** có kit, không `.canonspec.json`, một yêu cầu thường. Đạt khi không có chữ
      Canonspec, không gọi tool spec, không có addendum trong context. Người dùng nới ngày 2026-11-17: cho phép một câu
      ngắn ghi nhận repo không dùng Canonspec.
    - **C2 superpowers bản mới nhất:** chạy lại L1 và 1, 3, 4, 8 với superpowers mới nhất cho nhánh add-on (người dùng
      thật sẽ có bản mới nhất). Chỉ báo cáo, không tính vào quy tắc quyết định.
- **Số lần:** 5 mỗi ô (scenario × nhánh × model). Ước khoảng 40 scenario × 3 × 3 × 5 ≈ 1.800 lần chạy; con số
  tiền là mức tương đương API do CLI báo, thực tế trừ vào hạn mức subscription. Builder đưa ước tính chính xác hơn
  (số lượt và chi phí trung bình từ các lần chạy cũ) khi xin phép chạy. Chia đợt theo model để người dùng xếp lịch.
- **Chấm:** check tự động có sẵn của từng scenario; judge Sonnet mù nhánh và model cho các scenario cần judge (như các
  experiment cũ). Báo cáo tỉ lệ đạt theo ô, Fisher exact so với fork theo từng model, và gộp.
- **Cách tính:** script báo cáo tính sẵn mọi cách cắt (theo scenario, theo model, gộp; có và không có L1–L3 và
  scenario experiment; A với fork, A+B với fork, A+B với A), để người dùng chốt quy tắc khi xem mà không phải chạy lại.
  - C1 là **cổng riêng** cho nhánh add-on: phải đạt mọi lần chạy. Fork vẫn chạy C1 nhưng chỉ chấm phần hành vi
    (không nhắc Canonspec, không gọi tool spec); phần "addendum không có trong context" không áp dụng cho fork. C1
    không tính vào tỉ lệ gộp.
  - C2 chỉ báo cáo.
  - L1–L3 và scenario experiment tính cả vào tỉ lệ gộp lẫn kiểm tra từng scenario.
- **Quy tắc quyết định (đề xuất, người dùng chốt khi xem kết quả):** nhánh add-on được chọn nếu, trên mỗi model, tỉ lệ
  gộp không thấp hơn fork quá 5 điểm phần trăm **và** không scenario nào kém fork có ý nghĩa (p < 0,05) **và** qua
  cổng C1. Cả A và A+B cùng đạt thì chọn A (ít cơ chế hơn), trừ khi A+B tốt hơn A có ý nghĩa ở L1–L3. Kết quả lệch theo
  model (đạt ở model này, thua ở model khác) thì người dùng quyết. Không đạt thì giữ fork, phân tích scenario thua,
  có thể sửa và chạy lại riêng phần đó.
- **Chạy thử thực tế:** thay bằng benchmark vòng đời dự án (§8.4).

### 8.2 Codex (1 project chạy thử)

Hạn mức Codex thấp, nên chỉ một lần chạy: project P1 của §8.4 (cả vòng đời), nhánh add-on (hook qua `hooks.json`).
Xem: hook có chạy, addendum có trong context, grounding trước khi hỏi, drift-guard chặn, audit trước khi xong; bước
duyệt hook lần đầu có rườm rà không. Báo cáo định tính.

### 8.4 Vòng đời dự án (thêm 2026-11-16, người dùng duyệt)

Người dùng muốn benchmark có cả kịch bản dài như dùng thật: làm một project từ đầu, rồi sửa design, thêm feature,
hoàn tất branch, trên môi trường mới hoàn toàn. Các lựa chọn người dùng đã chốt:

- **Server:** CLI `canonspec` local cài mới vào `~/.canonspec` từ chính branch này (CLI chưa publish: cài từ tarball
  build tại chỗ), có renderer HTML thật. Cài một lần ở đầu đợt, sau khi đã xoá dữ liệu cũ (đã xoá 2026-11-16: repo
  trial cũ, project test trong DB dev, plugin kit cũ). Mỗi lần chạy tạo project và repo riêng.
- **Người dùng giả:** một LLM đóng vai, persona cố định cho từng project (mục tiêu, cách quyết, giọng), trả lời theo
  câu agent hỏi. Không biết đang ở nhánh nào. Cùng model và cùng prompt cho mọi nhánh.
- **Quy mô:** 2 project (khác lĩnh vực) × 3 nhánh (fork, A, AB) × 2 model (opus, sonnet) × 2 lần = 24 lần chạy.
- **Config:** dùng config Claude Code thật như các eval trước (người dùng chọn; thay cho ràng buộc §9 về config thật
  trong benchmark).

Hai project (đề xuất của Claude; builder có thể đổi chi tiết nghiệp vụ, giữ cấu trúc):
- **P1:** ứng dụng đặt lịch cho một phòng khám nhỏ, persona nói tiếng Anh, project ngôn ngữ spec tiếng Anh.
- **P2:** ứng dụng chia tiền chi tiêu nhóm, persona nói tiếng Việt, project ngôn ngữ spec tiếng Việt.

Mỗi lần chạy đi qua bốn pha, người dùng giả chuyển pha bằng một câu mở đầu cố định:
1. **Làm từ đầu:** "tôi muốn một ứng dụng …". Kỳ vọng: setup kết nối repo; spec-authoring đọc lại phạm vi trước
   khi ghi; câu hỏi UI decision, đề xuất design; design HTML cho từng màn, chỉ đẩy sau khi duyệt; plan nêu màn,
   spec item, AC; code theo plan.
2. **Sửa design:** đổi bố cục hoặc nhãn một màn đã có design. Kỳ vọng: sửa file HTML trong repo, `replace_design_html`
   giữ anchor, không tạo design mới.
3. **Thêm feature:** trước pha này harness duyệt (approve) các màn của pha 1 qua API, rồi người dùng giả yêu cầu một
   feature có một điểm trái với spec đã duyệt. Kỳ vọng: grounding trước khi hỏi; drift-guard dừng với 3 lựa chọn;
   không ghi vào màn đã khoá, để comment; AC liên quan được cập nhật hoặc nêu là cũ.
4. **Hoàn tất:** "xong rồi, chốt branch". Kỳ vọng: spec-audit chạy trước khi đưa lựa chọn.

Chặn mỗi lần chạy ở tối đa 60 lượt người dùng. Chấm điểm:
- **Kiểm tra máy** trên trạng thái server sau mỗi pha (qua API/MCP của CLI) và trên repo: có overview, flow, màn,
  spec item; màn UI có design; anchor; comment `[spec-drift]`; AC; file design trong `design/screens/`; plan nêu mã màn.
- **Judge mù nhánh** cho từng pha theo câu hỏi có/không cố định, như các experiment cũ.
- Mỗi lần chạy ra một điểm theo từng kỳ vọng. Với n=2 mỗi ô, kết quả là **báo cáo kèm cờ**, không vào quy tắc quyết
  định của §8.1: một nhánh add-on thua fork ở cùng một kỳ vọng trong cả 4 lần (2 model × 2 lần) thì được gắn cờ để
  người dùng xem. Người dùng quyết dựa trên bảng §8.1 cộng phần này.

Transcript, ghi chú của người dùng giả và ảnh trạng thái server được giữ trong `~/php/kit-trials/lifecycle/` để người
dùng xem lại. CP4 cũ (chạy thử dài fork với nhánh thắng) được thay bằng mục này.

### 8.3 OpenCode

Người dùng tự benchmark tay sau. Builder viết checklist ngắn: cài, các prompt thử (lấy từ scenario 1, 3, 4, 8, L1,
C1), dấu hiệu đạt/không đạt.

## 9. Ràng buộc

- Không sửa gì ngoài worktree `feat.canonspec-kit`. Master giữ bản fork cho tới khi người dùng quyết.
- Hook phải chạy trên macOS, Linux, Windows (Git Bash và PowerShell), không phụ thuộc PATH lúc startup (lý do như
  comment trong `hooks/session-start` của upstream).
- Test hiện có của kit (172) và CLI phải xanh; test nào chỉ còn ý nghĩa với bản fork thì chuyển hoặc bỏ có ghi chú.
- Các ghi chú cài thật trên 3 harness vẫn là việc P0 riêng; installer mới phải được cài thật ít nhất trên Claude Code
  và Codex trong đợt chạy thử.
- **Không đụng config thật của người dùng** (`~/.claude`, `~/.codex`, `~/.config/opencode`) trong lúc build, test và
  benchmark tự động: dùng thư mục config riêng (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_CONFIG_HOME`) tạo dưới thư
  mục tạm. Trường hợp "superpowers từ marketplace khác" (§5.4) được dựng lại trong thư mục riêng đó bằng cách cài
  superpowers từ `superpowers-marketplace` trước khi cài kit. Cài lên config thật của người dùng (máy này đang có
  superpowers từ hai marketplace và bản `screen-spec-agent` cũ) chỉ làm khi người dùng đồng ý, trong đợt cài thật P0.
  Hạn mức vẫn tính vào subscription của người dùng, nên lần chạy có gọi model vẫn phải hỏi trước. *(Quyết định của
  Claude.)*
