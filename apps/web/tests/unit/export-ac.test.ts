// Acceptance criteria in the customer export: given/when/then are spec Markdown that may link a
// shared spec, so they must leave through the same customer-safe rendering as the overview.
import { beforeEach, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { CUSTOMER_SHARED_REF_LABEL } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { customerRefs } from '@/lib/export/build-html';
import { loadExportAcSection, type ExportAcLabels } from '@/lib/export/acceptance-criteria';
import { buildProjectZipStream, preflightProjectExport, type ProjectExportLabels } from '@/lib/export/build-project-zip';
import { createTestNode, createTestProject, createTestScreen, createTestSharedSpec, loc } from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';

const acLabels: ExportAcLabels = { heading: 'Acceptance criteria', given: 'Given', when: 'When', then: 'Then', verify: 'Verify', targets: 'Checks' };

describe('export: acceptance criteria', () => {
  beforeEach(resetUnitTestDb);

  async function seed() {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const shared = await createTestSharedSpec(project.id, { code: 'CS-07', name: 'Internal secret rule' });
    const node = await createTestNode(screen.id, { badgeNumber: 3, itemName: loc('Email') });
    // Created out of order on purpose: order 0 comes first although its number is larger.
    await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 1, given: 'g1', when: 'w1', then: 't1', order: 1 } });
    await prisma.acceptanceCriterion.create({
      data: {
        screenId: screen.id, number: 2, order: 0, verify: 'auto',
        given: `**valid** per [@CS-07 Internal secret rule](spec:shared/${shared.id})`, when: 'submits', then: 'saved',
        targets: { create: [{ nodeId: node.id }] },
      },
    });
    return { project, screen };
  }

  it('builds rows ordered by order then number, with a customer-safe shared ref and target codes', async () => {
    const { project, screen } = await seed();
    const refs = await customerRefs(project.id, () => undefined);
    const section = await loadExportAcSection(screen.id, refs, 'en', acLabels);
    expect(section?.heading).toBe('Acceptance criteria');
    expect(section?.rows.map((r) => r.code)).toEqual(['AC-2', 'AC-1']);
    const first = section!.rows[0];
    expect(first.givenHtml).toContain(CUSTOMER_SHARED_REF_LABEL);
    expect(first.givenHtml).not.toContain('CS-07');
    expect(first.givenHtml).not.toContain('Internal secret rule');
    expect(first.givenHtml).not.toContain('spec:shared');
    expect(first.verify).toBe('auto');
    expect(first.targets).toEqual(['#3']);
  });

  it('an AC whose text links a shared spec does not show the shared spec code in the customer export', async () => {
    const { project } = await seed();
    const preflight = await preflightProjectExport(project.id);
    const idx = Object.fromEntries(
      ['heading', 'exportedAt', 'screenCount', 'colScreenId', 'colName', 'colStatus', 'colItems', 'skippedHeading', 'skippedBuildFailed', 'emptyState', 'offlineNote', 'overview', 'actors', 'flows', 'flowColCode', 'flowColName', 'flowColPurpose', 'flowColActors', 'flowColStatus'].map((k) => [k, k]),
    );
    const labels: ProjectExportLabels = {
      index: idx as unknown as ProjectExportLabels['index'],
      flow: { stepN: 'Step {n}', external: 'External', broken: 'Deleted', backToIndex: 'Index', purpose: 'Purpose' },
      nav: { indexLabel: 'Index', position: '{current}/{total}', inFlows: 'In flows', changeRequestBanner: 'x' },
      acceptanceCriteria: acLabels,
    };
    const buf = new Uint8Array(await new Response(buildProjectZipStream(preflight!, 'en', labels, '2026-10-07')).arrayBuffer());
    const pages = Object.entries(unzipSync(buf)).filter(([n]) => n.startsWith('screens/')).map(([, b]) => strFromU8(b));
    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('sv-export-ac');
    expect(pages[0]).toContain(CUSTOMER_SHARED_REF_LABEL);
    expect(pages[0]).not.toContain('Internal secret rule');
    expect(pages[0]).not.toMatch(/CS-07/);
  });

  it('a screen with no AC gets no section', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const refs = await customerRefs(project.id, () => undefined);
    expect(await loadExportAcSection(screen.id, refs, 'en', acLabels)).toBeUndefined();
  });

  it('leaves out suggested AC, and a screen with only suggested AC gets no section', async () => {
    const { project, screen } = await seed();
    await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 3, given: 'sg', when: 'sw', then: 'st', order: 2, status: 'suggested' } });
    const refs = await customerRefs(project.id, () => undefined);
    const section = await loadExportAcSection(screen.id, refs, 'en', acLabels);
    expect(section?.rows.map((r) => r.code)).toEqual(['AC-2', 'AC-1']);

    const other = await createTestScreen(project.id, { screenId: 'ONLY-SUGGESTED' });
    await prisma.acceptanceCriterion.create({ data: { screenId: other.id, number: 1, given: 'g', when: 'w', then: 't', order: 0, status: 'suggested' } });
    expect(await loadExportAcSection(other.id, refs, 'en', acLabels)).toBeUndefined();
  });
});
