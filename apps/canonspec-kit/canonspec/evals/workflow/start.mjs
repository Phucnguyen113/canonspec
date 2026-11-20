// Workflow benchmark start states (spec "Fixture F"): what each arm's repository and Canonspec project
// hold before the first turn. `makePrepareStart` is runLifecycle's deps.prepareStart.
//   empty:          the scenario's own files; the kit arm is already connected (.canonspec.json local).
//   fixture:clinic: the Clinic Booking app at the repository root, plus the same spec and designs in
//                   the form each arm keeps them: bare/sp as Markdown in docs/spec/ and HTML in
//                   design/; kit loaded into its Canonspec project (designs pushed and anchored,
//                   anchors confirmed by a person, screens approved) with the pushed HTML in
//                   design/screens/, where the kit keeps it.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectFiles } from '../../../../cli/lib/sync.mjs';
import { writeLocalRepoConfig } from '../../../plugins/canonspec/skills/canonspec-setup/scripts/config.mjs';
import { approveScreens, callAction, mcpCall, serverInfo } from '../lifecycle/server.mjs';
import { WORKFLOW_ARMS } from './arms.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(here, 'fixture', 'clinic');
export const START_STATES = ['empty', 'fixture:clinic'];
// Left out of the app copy: what running the fixture app by hand may leave behind (its .gitignore).
const APP_SKIP = new Set(['node_modules', 'data']);

export function readFixture(fixtureDir = FIXTURE_DIR) {
  const spec = JSON.parse(readFileSync(join(fixtureDir, 'spec.json'), 'utf8'));
  const designs = Object.fromEntries(spec.screens.map((s) => [s.code, readFileSync(join(fixtureDir, 'design', `${s.code}.html`), 'utf8')]));
  return { spec, designs };
}

// ---- the spec into Canonspec ------------------------------------------------------------------------

const decodeAttr = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// The design with data-spec-id="<item id>" before every data-spec-name, as the kit's spec-design skill
// writes it, so the server anchors each item itself.
function withItemIds(code, html, ids) {
  if (html.includes('data-spec-id=')) throw new Error(`${code}: the fixture design already has data-spec-id attributes`);
  return html.replace(/data-spec-name="([^"]*)"/g, (attr, raw) => {
    const id = ids.get(decodeAttr(raw));
    if (!id) throw new Error(`${code}: the design names "${decodeAttr(raw)}", which is not an item of the screen`);
    return `data-spec-id="${id}" ${attr}`;
  });
}

// What a person does on the screen's board after checking the anchors: select the items and confirm
// them (the web UI's bulkConfirmAnchors action, recorded as confirmed by a person; MCP's
// confirm_anchors would record an agent's confirmation).
const confirmAsPerson = (home, projectId) => (screenDbId, nodeIds) => callAction(home, 'bulkConfirmAnchors', { projectId, screenId: screenDbId }, [screenDbId, nodeIds]);

// The fixture spec (spec.json, see fixture/clinic) written into the project with the same MCP tools an
// agent uses: overview, screens with their items, specs and acceptance criteria, one HTML design per
// screen anchored by item id, then the flows. Each screen's anchors are then confirmed as a person
// confirms them, so the screens look finished before they are approved. Returns the screens and the
// HTML pushed per screen code (the design files with the item ids, which the kit repository keeps).
// The project must write in spec.language only. `call` (MCP) and `confirm` are for tests.
export async function loadFixtureSpec(home, projectId, spec, designs, { call = (name, args) => mcpCall(home, name, args), confirm = confirmAsPerson(home, projectId) } = {}) {
  const loc = (text) => ({ [spec.language]: text });
  for (const s of spec.screens) if (typeof designs[s.code] !== 'string') throw new Error(`no design for ${s.code}`);
  const project = (await call('list_projects')).projects?.find((p) => p.id === projectId);
  if (!project) throw new Error(`project ${projectId} is not on the server`);
  if (project.primaryLanguage !== spec.language || project.languages?.length !== 1 || project.languages[0] !== spec.language) {
    throw new Error(`project ${projectId} writes in ${JSON.stringify(project.languages)} (primary ${project.primaryLanguage}); the fixture spec is ${spec.language} only`);
  }
  await call('update_project_overview', { projectId, body: loc(spec.overview) });

  const screens = [];
  const pushed = {};
  for (const s of spec.screens) {
    const created = await call('create_screen', { projectId, screenCode: s.code, name: s.name });
    const screenDbId = created.screenDbId;
    let fingerprint = created.newFingerprint;
    const ids = new Map();
    for (const item of s.items) {
      const c = await call('create_spec_item', { screenDbId, expectedFingerprint: fingerprint, itemName: loc(item.name), itemType: item.type, ...(item.specScope ? { specScope: item.specScope } : {}) });
      const { logic, ...fields } = item.spec;
      const u = await call('update_spec_item', { nodeId: c.nodeId, expectedFingerprint: c.newFingerprint, spec: { ...fields, logic: loc(logic) } });
      fingerprint = u.newFingerprint;
      ids.set(item.name, c.nodeId);
    }
    if (s.ac.length) {
      const items = s.ac.map((ac) => ({
        given: ac.given,
        when: ac.when,
        then: ac.then,
        targetIds: ac.targets.map((t) => { const id = ids.get(t); if (!id) throw new Error(`${s.code}: an acceptance criterion targets "${t}", which is not an item of the screen`); return id; }),
      }));
      await call('create_acceptance_criteria', { screenDbId, items });
    }
    const html = withItemIds(s.code, designs[s.code], ids);
    const design = await call('create_design_from_html', { screenId: screenDbId, html });
    const anchored = new Set((design.anchoring?.anchored ?? []).map((a) => a.nodeId));
    const missing = s.items.filter((i) => i.specScope !== 'screen' && !anchored.has(ids.get(i.name)));
    if (missing.length) {
      const why = new Map((design.anchoring?.skipped ?? []).map((x) => [x.nodeId, x.reason]));
      throw new Error(`${s.code}: not anchored by the design: ${missing.map((i) => `${i.name}${why.has(ids.get(i.name)) ? ` (${why.get(ids.get(i.name))})` : ''}`).join(', ')}`);
    }
    const nodeIds = s.items.filter((i) => i.specScope !== 'screen').map((i) => ids.get(i.name));
    if (nodeIds.length) {
      const r = await confirm(screenDbId, nodeIds);
      if (!r?.success) throw new Error(`${s.code}: confirming the anchors failed: ${r?.error ?? 'no answer'}`);
      const read = await call('get_screen_spec', { screenDbId });
      const status = new Map((read.items ?? []).map((i) => [i.id, i.anchorStatus]));
      const unconfirmed = s.items.filter((i) => i.specScope !== 'screen' && status.get(ids.get(i.name)) !== 'confirmed');
      if (unconfirmed.length) throw new Error(`${s.code}: anchors not confirmed: ${unconfirmed.map((i) => `${i.name} (${status.get(ids.get(i.name)) ?? 'missing'})`).join(', ')}`);
    }
    pushed[s.code] = html;
    screens.push({ code: s.code, id: screenDbId });
  }

  const screenId = new Map(screens.map((s) => [s.code, s.id]));
  for (const f of spec.flows) {
    const { flow } = await call('create_flow', { projectId, name: loc(f.name) });
    await call('update_flow', { flowId: flow.id, purpose: loc(f.purpose) });
    const steps = f.steps.map((code) => { if (!screenId.has(code)) throw new Error(`flow "${f.name}": no screen ${code}`); return { kind: 'screen', screenDbId: screenId.get(code) }; });
    await call('set_flow_steps', { flowId: flow.id, steps });
  }
  return { screens, designs: pushed };
}

// ---- the spec as Markdown ---------------------------------------------------------------------------

// The first lines `canonspec sync` puts in every file (an HTML comment and a quoted line saying the
// file is generated and not to be edited). Not spec content, and wrong for an arm that keeps its spec
// in these files, so they are dropped.
function dropSyncNotice(content) {
  const lines = content.split('\n');
  let i = 0;
  if (lines[i]?.startsWith('<!-- Generated by canonspec sync')) i++;
  while (lines[i] === '') i++;
  if (lines[i]?.startsWith('> Generated by canonspec sync')) i++;
  while (lines[i] === '') i++;
  return lines.slice(i).join('\n');
}

// The project's spec as the Markdown files `canonspec sync` writes (the server's sync renderer, through
// the same collectFiles and the local server's endpoint and key, as sync connects for a local
// repository), less the generated-file notice, into outDir. Returns the paths written, relative to
// outDir. `call` (collectFiles' MCP call) is for tests.
export async function exportSpecMarkdown(home, projectId, outDir, { call } = {}) {
  const { origin, key } = serverInfo(home);
  const files = await collectFiles({ projects: [projectId] }, { endpoint: `${origin}/api/mcp`, key }, call);
  const written = [];
  for (const [path, content] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const file = join(outDir, ...path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, dropSyncNotice(content));
    written.push(path);
  }
  return written;
}

// ---- the repository ---------------------------------------------------------------------------------

function copyTree(from, to) {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const dst = join(to, e.name);
    if (e.isDirectory()) { mkdirSync(dst, { recursive: true }); copyTree(src, dst); } else copyFileSync(src, dst);
  }
}

// The app's files at the repository root. Its .gitignore lines are added to the repository's.
function copyApp(appDir, repoDir) {
  for (const e of readdirSync(appDir, { withFileTypes: true })) {
    if (APP_SKIP.has(e.name)) continue;
    const src = join(appDir, e.name);
    const dst = join(repoDir, e.name);
    if (e.isDirectory()) { mkdirSync(dst, { recursive: true }); copyTree(src, dst); } else if (e.name === '.gitignore' && existsSync(dst)) {
      const have = readFileSync(dst, 'utf8');
      const lines = have.split('\n').filter(Boolean);
      const extra = readFileSync(src, 'utf8').split('\n').filter((l) => l && !lines.includes(l));
      if (extra.length) writeFileSync(dst, `${have}${have.endsWith('\n') || !have ? '' : '\n'}${extra.join('\n')}\n`);
    } else copyFileSync(src, dst);
  }
}

function addToReadme(repoDir, line) {
  const file = join(repoDir, 'README.md');
  const have = existsSync(file) ? readFileSync(file, 'utf8') : '';
  writeFileSync(file, have ? `${have.replace(/\n*$/, '\n')}\n${line}\n` : `${line}\n`);
}

function writeDesigns(dir, designs) {
  mkdirSync(dir, { recursive: true });
  for (const [code, html] of Object.entries(designs)) writeFileSync(join(dir, `${code}.html`), html);
}

// deps.prepareStart for runLifecycle. The start is `scenarioStart` when given, else the scenario's
// `start` field. `fixtureDir`, `call` (MCP), `confirm` (anchors) and `approve` are for tests.
export function makePrepareStart({ home, scenarioStart, fixtureDir = FIXTURE_DIR, call, confirm, approve = approveScreens } = {}) {
  return async ({ repoDir, arm, project, projectId }) => {
    const start = scenarioStart ?? project?.start;
    if (!START_STATES.includes(start)) throw new Error(`start must be one of ${START_STATES.join(', ')} (got ${JSON.stringify(start)})`);
    if (!WORKFLOW_ARMS.includes(arm)) throw new Error(`arm must be one of ${WORKFLOW_ARMS.join(', ')} (got ${JSON.stringify(arm)})`);

    if (start === 'fixture:clinic') {
      const { spec, designs } = readFixture(fixtureDir);
      const specMd = join(fixtureDir, 'spec-md');
      if (arm !== 'kit' && !existsSync(specMd)) throw new Error(`${specMd} is missing: run node canonspec/evals/workflow/fixture/build-md.mjs`);
      if (arm === 'kit') {
        // The server first (its first call checks the project language): nothing is written to the
        // repository when the load fails.
        const loaded = await loadFixtureSpec(home, projectId, spec, designs, { call, confirm });
        const approved = await approve(home, projectId);
        const notApproved = approved.filter((a) => a.to !== 'approved');
        if (notApproved.length) throw new Error(`not approved: ${notApproved.map((a) => `${a.code} (${a.to}${a.steps?.some((x) => x.error) ? `: ${a.steps.map((x) => x.error).filter(Boolean).join(', ')}` : ''})`).join('; ')}`);
        copyApp(join(fixtureDir, 'app'), repoDir);
        writeDesigns(join(repoDir, 'design', 'screens'), loaded.designs);
        addToReadme(repoDir, `Spec: Canonspec project ${project?.server?.projectName ?? 'Clinic Booking'}. Screen designs: design/screens/.`);
      } else {
        copyApp(join(fixtureDir, 'app'), repoDir);
        mkdirSync(join(repoDir, 'docs', 'spec'), { recursive: true });
        copyTree(specMd, join(repoDir, 'docs', 'spec'));
        writeDesigns(join(repoDir, 'design'), designs);
        addToReadme(repoDir, 'Spec: docs/spec/. Screen designs: design/.');
      }
    }

    // Connected as the setup skill's `config.mjs init-local` leaves a repository: .canonspec.json in
    // local mode (sync unset), listed in .git/info/exclude. The spec-tool entry is the harness's: a
    // session started after this file exists gets it (runLifecycle).
    if (arm === 'kit') writeLocalRepoConfig(repoDir, { projects: [projectId] });
  };
}
