// The source links beside a shared spec, the overview, an actor and a flow (design
// 2026-12-22-spec-rewrite §12, P10).
import { beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { writeReadingProjectCore } = await import('@/lib/reading/write-project');
const { loadElementPlaces } = await import('@/lib/reading/element-places');
const { makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { C1, C2 } = await import('./screen-fixture');

const REPO = 'https://github.com/acme/spec';
const LOAN = '_common/loan-rules';
const RULES = ['BR-1', 'BR-2', 'BR-3'];

let user: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;
beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
});

/** Imports the project files at `commit`; `texts` changes pieces, `without` takes them out of the file. */
async function importAt(commit: string, opts: { texts?: Record<string, string>; without?: string[]; dirty?: boolean; repoUrl?: string | null } = {}) {
  const b = makeProjectBundle(
    { sharedSpecs: [{ key: LOAN, name: 'Quy tắc mượn', logic: 'Mượn 14 ngày.' }], overview: { body: 'Thư viện.', actors: [{ name: 'Thủ thư' }] } },
    { extraPieces: [...RULES.map((r) => ({ key: `${LOAN}#${r}`, path: `${LOAN}.md`, text: `- **${r}.** luật` })), { key: 'docs/screen-flow#muon', path: 'docs/screen-flow.md', text: '## 2. Luồng **mượn**\n\nsc1' }] },
  );
  b.sharedSpecs[0].pieces = [`${LOAN}#top`, ...RULES.map((r) => `${LOAN}#${r}`)].filter((k) => !opts.without?.includes(k));
  const pieces = b.pieces
    .map((p, i) => ({ ...p, lineStart: 10 * i + 1, lineEnd: 10 * i + (i % 2 ? 1 : 5), text: opts.texts?.[p.key] ?? p.text }))
    .filter((p) => !opts.without?.includes(p.key));
  const { repoUrl = REPO } = opts;
  await importProjectBundle(
    actorFor(user),
    projectId,
    { ...b, pieces, sync: { ...b.sync, runId: crypto.randomUUID(), commit, dirty: opts.dirty ?? false, ...(repoUrl ? { repoUrl } : {}) } },
    {},
  );
  await prisma.sourceSync.updateMany({ where: { projectId, finishedAt: null }, data: { finishedAt: new Date() } });
}
const sharedId = async () => (await prisma.sharedSpec.findFirstOrThrow({ where: { projectId } })).id;
const loan = async () => (await loadElementPlaces(projectId, { sharedSpecId: { not: null } }))[await sharedId()];

describe('loadElementPlaces', () => {
  it('lists a shared spec’s places in line order, each at the commit that last changed it, and the file at the newest of them', async () => {
    await importAt(C1);
    await importAt(C2, { texts: { [`${LOAN}#BR-2`]: '- **BR-2.** luật mới' } });
    const [file, ...rest] = await loan();
    expect(rest).toEqual([]);
    expect(file).toMatchObject({ name: 'loan-rules.md', path: `${LOAN}.md`, url: `${REPO}/blob/${C2}/${LOAN}.md` });
    expect(file.places.map((p) => p.label)).toEqual(['Quy tắc mượn', 'BR-1', 'BR-2', 'BR-3']);
    expect(file.places[1].url).toMatch(new RegExp(`/blob/${C1}/${LOAN}\\.md\\?plain=1#L\\d+`));
    expect(file.places[2].url).toContain(`/blob/${C2}/`);
  });

  it('gives the overview and each actor their own lines, and only what `where` asks for', async () => {
    await importAt(C1);
    const overview = await prisma.projectOverview.findFirstOrThrow({ where: { projectId }, include: { actors: true } });
    const r = await loadElementPlaces(projectId, { OR: [{ overviewId: { not: null } }, { actorId: { not: null } }] });
    expect(Object.keys(r).sort()).toEqual([overview.id, overview.actors[0].id].sort());
    expect(r[overview.actors[0].id][0].places).toEqual([{ label: 'thủ thư', lines: expect.stringMatching(/^L\d+/), url: expect.stringContaining('project-overview.md?plain=1#L') }]);
  });

  it('a flow links to the piece it was written from, named by its heading', async () => {
    await importAt(C1);
    const w = await writeReadingProjectCore(actorFor(user), {
      projectId,
      flows: [{ key: 'muon', name: 'Mượn sách', purpose: 'Mượn một cuốn.', steps: [{ external: 'Quầy', note: 'Tìm sách.' }], sources: ['docs/screen-flow#muon'] }],
    });
    if (!w.success) throw new Error(w.error);
    const flow = await prisma.flow.findFirstOrThrow({ where: { projectId } });
    const [file] = (await loadElementPlaces(projectId, { flowId: flow.id }))[flow.id];
    expect(file.places.map((p) => p.label)).toEqual(['Luồng mượn']);
  });

  it('text read from uncommitted files has no link; what older commits hold keeps its own', async () => {
    await importAt(C1);
    await importAt(C2, { texts: { [`${LOAN}#BR-2`]: 'nháp' }, dirty: true });
    const [file] = await loan();
    expect(file.url).toBeNull();
    expect(file.places.map((p) => p.label)).toEqual(['Quy tắc mượn', 'BR-1', 'BR-3']);
  });

  it('is empty without a repository, and for another project', async () => {
    await importAt(C1, { repoUrl: null });
    expect(await loan()).toBeUndefined();
    expect(await loadElementPlaces((await createTestProject()).id, {})).toEqual({});
  });
});
