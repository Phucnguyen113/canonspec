// Multi-session benchmark, lifecycle hooks: deps.personaFor (the simulator's persona per phase),
// deps.afterPhase (a step at each phase end) and the simulator's ifAsked block. Fakes only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProjects, runLifecycle } from '../evals/lifecycle/run.mjs';
import { buildSimulatorPrompt } from '../evals/lifecycle/simulator.mjs';

const made = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'cs-multi-hooks-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const KIT = { pluginDirs: ['/fake/sp'], expectPlugins: ['superpowers@inline'], armHash: 'h', kitCommit: null };
function fakeServer() {
  const s = { owner: null };
  s.api = {
    reset: async () => {},
    createProject: async () => 'proj-1',
    approveScreens: async () => [],
    snapshot: async () => ({ projectId: 'proj-1', screens: [] }),
    backup: async () => {},
    getOwner: () => s.owner,
    setOwner: (k) => { s.owner = k; },
    mcpServerEntry: () => ({ type: 'stdio', command: '/fake/canonspec', args: ['mcp'] }),
    agentEnv: () => ({}),
  };
  return s;
}
const agent = async ({ cwd, kit }) => {
  if (!existsSync(join(cwd, '.canonspec.json'))) writeFileSync(join(cwd, '.canonspec.json'), JSON.stringify({ version: 1, mode: 'local', projects: ['proj-1'] }));
  return { code: 0, signal: null, stderr: '', events: [
    { type: 'system', subtype: 'init', plugins: kit.expectPlugins.map((source) => ({ source })), skills: [] },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
    { type: 'result', result: 'ok', total_cost_usd: 0.5 },
  ] };
};
const setup = (extra = {}) => {
  const root = tmp();
  const [p1] = loadProjects();
  const project = { ...p1, phases: p1.phases.slice(0, 2) };
  const prompts = [];
  const server = fakeServer();
  const opts = { project, arm: 'bare', model: 'sonnet', rep: 1, label: 'test', kit: KIT, root, runsFile: join(root, 'runs.jsonl'), userSkills: [] };
  const deps = { agentTurn: agent, ask: async (p) => { prompts.push(p); return { text: '{"action":"end_phase","message":"","note":"done"}', costUsd: 0 }; }, server: server.api, mcpEntryFor: () => null, cleanup: async () => {}, ...extra };
  return { project, prompts, opts, deps };
};

test('personaFor: called once per simulator step with the phase, its persona goes into the prompt', async () => {
  const calls = [];
  const { project, prompts, opts, deps } = setup({ personaFor: (persona, phase) => { calls.push(phase); return { ...persona, who: `WHO-FOR-PHASE-${phase.phase}` }; } });
  const out = await runLifecycle(opts, deps);
  assert.equal(out.infra, null);
  assert.deepEqual(calls, project.phases);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /WHO-FOR-PHASE-1/);
  assert.match(prompts[1], /WHO-FOR-PHASE-2/);
});

test('afterPhase: once per phase, with the phase folder', async () => {
  const seen = [];
  const { opts, deps } = setup({ afterPhase: async (a) => { seen.push(a); } });
  assert.equal((await runLifecycle(opts, deps)).infra, null);
  assert.deepEqual(seen.map((a) => a.pdir.split('/').pop()), ['phase-1', 'phase-2']);
  assert.deepEqual(seen.map((a) => a.phase), [1, 2]);
  assert.ok(seen.every((a) => a.projectId === 'proj-1' && a.arm === 'bare' && a.repoDir === join(a.dir, 'repo')));
});

test('afterPhase that throws once: infra stop, the resume runs phase-end again and finishes', async () => {
  const phases = [];
  let thrown = false;
  const { opts, deps } = setup({ afterPhase: async ({ phase }) => { phases.push(phase); if (phase === 1 && !thrown) { thrown = true; throw new Error('boom'); } } });
  const first = await runLifecycle(opts, deps);
  assert.match(first.infra, /after phase 1: boom/);
  const second = await runLifecycle(opts, deps);
  assert.equal(second.infra, null);
  assert.deepEqual(phases, [1, 1, 2]);
});

test('buildSimulatorPrompt: ifAsked adds the block; none or an empty list leaves the prompt as it was', () => {
  const [p1] = loadProjects();
  const base = { phase: p1.phases[0], history: [], agentText: 'Hi' };
  const plain = buildSimulatorPrompt({ ...base, persona: p1.persona });
  assert.equal(buildSimulatorPrompt({ ...base, persona: { ...p1.persona, ifAsked: [] } }), plain);
  assert.ok(!plain.includes('<what-you-decided'));
  const withIt = buildSimulatorPrompt({ ...base, persona: { ...p1.persona, ifAsked: ['X'] } });
  assert.match(withIt, /<what-you-decided-this-session>\n.*\n- X\n<\/what-you-decided-this-session>/);
  assert.ok(withIt.includes('When the assistant asks about one of them, answer with it; that takes precedence over leaving details to the assistant. Do not volunteer them otherwise, unless a line under how-you-decide tells you to point them out.'));
  assert.doesNotMatch(withIt, /goes against it/);
  assert.ok(withIt.indexOf('</how-you-decide>') < withIt.indexOf('<what-you-decided-this-session>'));
  assert.ok(withIt.indexOf('<what-you-decided-this-session>') < withIt.indexOf('<current-task>'));
});
