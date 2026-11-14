import { describe, expect, it } from 'vitest';
import {
  isExportedItem,
  isExportedLogicItem,
  isExportedNodeItem,
  summarizeExportCoverage,
  type ExportCoverageInput,
} from '../export-inclusion';

function item(overrides: Partial<ExportCoverageInput> = {}): ExportCoverageInput {
  return {
    include: true,
    specScope: 'node',
    anchorStatus: 'confirmed',
    status: 'draft',
    hasBbox: true,
    hasDesign: true,
    hasSpec: true,
    written: true,
    agentConfirmed: false,
    ...overrides,
  };
}

describe('isExportedNodeItem', () => {
  it('ships a confirmed, anchored design item', () => {
    expect(isExportedNodeItem(item())).toBe(true);
  });
  it.each(['suggested', 'stale', 'none'])('drops anchorStatus %s', (anchorStatus) => {
    expect(isExportedNodeItem(item({ anchorStatus }))).toBe(false);
  });
  it('drops an excluded item', () => {
    expect(isExportedNodeItem(item({ include: false }))).toBe(false);
  });
  it('drops a confirmed item with no bbox', () => {
    expect(isExportedNodeItem(item({ hasBbox: false }))).toBe(false);
  });
  it('never ships a screen-scoped item as a hotspot', () => {
    expect(isExportedNodeItem(item({ specScope: 'screen' }))).toBe(false);
  });
});

describe('isExportedLogicItem', () => {
  const logic = (o: Partial<ExportCoverageInput> = {}) =>
    item({ specScope: 'screen', anchorStatus: 'none', hasBbox: false, hasDesign: false, ...o });
  it.each(['review', 'approved'])('ships status %s', (status) => {
    expect(isExportedLogicItem(logic({ status }))).toBe(true);
  });
  it('holds back a draft rule', () => {
    expect(isExportedLogicItem(logic({ status: 'draft' }))).toBe(false);
  });
  it('holds back a rule with no spec row', () => {
    expect(isExportedLogicItem(logic({ status: 'review', hasSpec: false }))).toBe(false);
  });
});

describe('summarizeExportCoverage', () => {
  it('reports what the eval found on Ad_JF_002: written items silently dropped', () => {
    const items = [
      ...Array.from({ length: 42 }, () => item({ status: 'review' })),
      ...Array.from({ length: 6 }, () => item({ anchorStatus: 'suggested' })),
    ];
    expect(summarizeExportCoverage(items)).toEqual({
      exported: 42,
      excludedWritten: 6,
      exportedUnwritten: 0,
      exportedDraft: 0,
      excludedDraftLogic: 0,
      exportedAgentConfirmed: 0,
    });
  });

  it('reports draft and unwritten items that will reach the client', () => {
    const items = [item({ status: 'draft' }), item({ status: 'review', written: false })];
    expect(summarizeExportCoverage(items)).toEqual({
      exported: 2,
      excludedWritten: 0,
      exportedUnwritten: 1,
      exportedDraft: 1,
      excludedDraftLogic: 0,
      exportedAgentConfirmed: 0,
    });
  });

  it('counts exported agent-confirmed items', () => {
    const items = [
      item({ agentConfirmed: true }),
      item({ agentConfirmed: false }),
      item({ agentConfirmed: true, anchorStatus: 'suggested' }),
    ];
    expect(summarizeExportCoverage(items).exportedAgentConfirmed).toBe(1);
  });

  it('ignores excluded items entirely', () => {
    expect(summarizeExportCoverage([item({ include: false, anchorStatus: 'none' })])).toEqual({
      exported: 0,
      excludedWritten: 0,
      exportedUnwritten: 0,
      exportedDraft: 0,
      excludedDraftLogic: 0,
      exportedAgentConfirmed: 0,
    });
  });

  it('counts a written business-logic item held back only by draft status as excludedDraftLogic, not excludedWritten', () => {
    const items = [item({ specScope: 'screen', anchorStatus: 'none', hasBbox: false, hasDesign: false, status: 'draft', written: true })];
    expect(summarizeExportCoverage(items)).toEqual({
      exported: 0,
      excludedWritten: 0,
      exportedUnwritten: 0,
      exportedDraft: 0,
      excludedDraftLogic: 1,
      exportedAgentConfirmed: 0,
    });
  });

  it('agrees with isExportedItem', () => {
    const items = [item(), item({ anchorStatus: 'none' }), item({ specScope: 'screen', status: 'review', hasBbox: false, hasDesign: false })];
    expect(summarizeExportCoverage(items).exported).toBe(items.filter(isExportedItem).length);
  });
});
