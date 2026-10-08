// Excel re-import x SharedSpec guard (2026-08-29-shared-spec-reuse, phase 3). Covers an
// unlinked node -- where re-import writes the languages its file carries, and only those --
// alongside the guard on a linked node (re-import must skip `logic`, still
// update the other 5 spec fields, and report which nodes it skipped).
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { importParsedItems } from '@/lib/excel/import';
import { linkSpecToSharedCore } from '@/lib/spec-write/shared-spec-core';
import type { ParseResult } from '@screen-spec/shared';
import { actorFor, createTestNode, createTestProject, createTestScreen, createTestSharedSpec, createTestSpec, createTestUser, loc } from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';

function parseResultFor(itemNameEn: string): ParseResult {
  return {
    sections: [],
    warnings: [],
    items: [
      {
        sectionCode: null,
        itemName: { vi: itemNameEn, en: itemNameEn, ja: itemNameEn },
        itemType: 'Text',
        required: true,
        min: '1',
        max: '99',
        default: 'd',
        formatPlaceholder: 'p',
        logic: { vi: 'excel logic', ja: 'excel logic' },
      },
    ],
  };
}

describe('importParsedItems x SharedSpec', () => {
  beforeEach(resetUnitTestDb);

  it('on an UNLINKED node, re-import writes the languages its file carries and records a revision', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { itemName: loc('Foo') });
    await createTestSpec(node.id, { required: false, logic: loc('old logic') });

    const report = await importParsedItems(screen.id, null, parseResultFor('Foo'), user.id);
    expect(report.updatedCount).toBe(1);
    expect(report.skippedSharedLogic).toHaveLength(0);

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(spec.required).toBe(true);
    expect((spec.logic as { vi: string }).vi).toBe('excel logic');

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    const latest = revisions[revisions.length - 1].data as { spec: { logic: { vi: string } } };
    expect(latest.spec.logic.vi).toBe('excel logic');
  });

  it('on a LINKED node, re-import keeps logic unchanged, still updates the other fields, and reports the skip', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { itemName: loc('Foo') });
    const shared = await createTestSharedSpec(project.id, { code: 'CS-01', logic: loc('shared text') });
    const linkResult = await linkSpecToSharedCore(actorFor(user), node.id, shared.id);
    expect(linkResult.success).toBe(true);

    const report = await importParsedItems(screen.id, null, parseResultFor('Foo'), user.id);
    expect(report.updatedCount).toBe(1);
    expect(report.skippedSharedLogic).toHaveLength(1);
    expect(report.skippedSharedLogic[0]).toMatchObject({ nodeId: node.id, sharedSpecCode: 'CS-01' });

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    // logic untouched -- still the shared text, not the Excel sheet's 'excel logic'
    expect((spec.logic as { vi: string }).vi).toBe('shared text');
    expect(spec.sharedSpecId).toBe(shared.id);
    // the other 5 fields DO update, same as any other re-import
    expect(spec.required).toBe(true);
    expect(spec.min).toBe('1');
    expect(spec.max).toBe('99');
    expect(spec.default).toBe('d');
    expect(spec.formatPlaceholder).toBe('p');
  });

  it('on a LINKED node, the SpecRevision snapshot records the ACTUAL DB logic, not the Excel sheet logic', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { itemName: loc('Foo') });
    const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });
    await linkSpecToSharedCore(actorFor(user), node.id, shared.id);

    await importParsedItems(screen.id, null, parseResultFor('Foo'), user.id);

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id }, orderBy: { createdAt: 'asc' } });
    const latest = revisions[revisions.length - 1].data as { spec: { logic: { vi: string } } };
    // must NOT be 'excel logic' -- that value was never actually written to Spec.logic
    expect(latest.spec.logic.vi).toBe('shared text');
  });
});

describe('languages an Excel file does not carry', () => {
  beforeEach(resetUnitTestDb);

  it('keeps them, instead of blanking them on every re-import', async () => {
    // The template has two logic columns. That is not a claim that every other language is
    // empty -- and replacing rather than merging was already wiping English on each re-import,
    // silently, for every project.
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { itemName: { en: 'Submit', ja: '送信' } });
    await prisma.spec.create({
      data: { nodeId: node.id, required: false, logic: { vi: 'cũ', en: 'written by a human', ja: '古い' } },
    });

    const parseResult: ParseResult = {
      sections: [],
      items: [
        {
          sectionCode: null,
          itemName: { en: 'Submit', ja: '送信' },
          itemType: 'Button',
          required: false,
          min: null,
          max: null,
          default: null,
          formatPlaceholder: null,
          logic: { vi: 'mới', ja: '新しい' },
        },
      ],
      warnings: [],
    };

    const actor = await createTestUser({ role: 'editor' });
    await importParsedItems(screen.id, null, parseResult, actor.id);

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(spec.logic).toEqual({ vi: 'mới', en: 'written by a human', ja: '新しい' });
  });
});
