// The flow pages of the project ZIP are customer files: an off-screen step's title is written in
// the same spec Markdown editor as a note (with @ refs), so it must leave the bundle the
// customer-safe way -- shared refs relabelled, markup dropped -- never as the raw source.
import { beforeEach, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildProjectZipStream, preflightProjectExport, type ProjectExportLabels } from '@/lib/export/build-project-zip';
import { CUSTOMER_SHARED_REF_LABEL } from '@canonspec/shared';
import { createTestActor, createTestFlow, createTestFlowStep, createTestOverview, createTestProject, createTestSharedSpec, loc } from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';

const labels: ProjectExportLabels = {
  index: {
    heading: 'Index',
    exportedAt: 'Exported {date}',
    screenCount: '{count} screens',
    colScreenId: 'ID',
    colName: 'Name',
    colStatus: 'Status',
    colItems: 'Items',
    skippedHeading: 'Skipped',
    skippedBuildFailed: 'Build failed',
    emptyState: 'Empty',
    offlineNote: 'Offline',
    overview: 'Overview',
    actors: 'Actors',
    flows: 'Flows',
    flowColCode: 'Code',
    flowColName: 'Name',
    flowColPurpose: 'Purpose',
    flowColActors: 'Actors',
    flowColStatus: 'Status',
  },
  flow: { stepN: 'Step {n}', external: 'External', broken: 'Screen deleted', backToIndex: 'Index', purpose: 'Purpose' },
  nav: { indexLabel: 'Index', position: 'Screen {current} / {total}', inFlows: 'In flows', changeRequestBanner: 'held by {code} "{title}"' },
  acceptanceCriteria: { heading: 'Acceptance criteria', given: 'Given', when: 'When', then: 'Then', verify: 'Verify', targets: 'Checks' },
};

async function readZip(stream: ReadableStream<Uint8Array>): Promise<Record<string, string>> {
  const buffer = new Uint8Array(await new Response(stream).arrayBuffer());
  return Object.fromEntries(Object.entries(unzipSync(buffer)).map(([name, bytes]) => [name, strFromU8(bytes)]));
}

describe('project export: flow pages', () => {
  beforeEach(resetUnitTestDb);

  it('renders an external step title customer-safe: no raw ref, no shared code or name, no markup', async () => {
    const project = await createTestProject();
    const shared = await createTestSharedSpec(project.id, { code: 'CS-03', name: 'Internal secret rule' });
    const flow = await createTestFlow(project.id, { code: 'FL-01', name: loc('Order'), order: 0 });
    await createTestFlowStep(flow.id, {
      order: 0,
      title: loc(`**Pay** via gateway per [@CS-03 Internal secret rule](spec:shared/${shared.id})`),
      note: loc('n'),
    });

    const preflight = await preflightProjectExport(project.id);
    const files = await readZip(buildProjectZipStream(preflight!, 'en', labels, '2026-10-07'));
    const page = files['flows/FL-01.html'];

    expect(page).toBeDefined();
    expect(page).toContain(`Pay via gateway per ${CUSTOMER_SHARED_REF_LABEL}`);
    expect(page).not.toContain('spec:shared');
    expect(page).not.toContain('CS-03');
    expect(page).not.toContain('Internal secret rule');
    expect(page).not.toContain('**');
  });

  it('names every user of a step, comma-joined, on the flow page and in the index', async () => {
    const project = await createTestProject();
    const overview = await createTestOverview(project.id);
    const candidate = await createTestActor(overview.id, { name: loc('Candidate'), order: 0 });
    const hr = await createTestActor(overview.id, { name: loc('HR'), order: 1 });
    const flow = await createTestFlow(project.id, { code: 'FL-01', name: loc('Interview'), order: 0 });
    await createTestFlowStep(flow.id, { order: 0, title: loc('Interview call'), actorIds: [hr.id, candidate.id], note: loc('n') });

    const preflight = await preflightProjectExport(project.id);
    const files = await readZip(buildProjectZipStream(preflight!, 'en', labels, '2026-10-07'));

    expect(files['flows/FL-01.html']).toContain('<span class="tag actor">Candidate, HR</span>');
    expect(files['index.html']).toContain('<td>Candidate, HR</td>');
  });
});
