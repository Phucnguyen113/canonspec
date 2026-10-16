import { describe, expect, it } from 'vitest';
import { backlinksOf, buildSpecGraph, listRefTargets, parseSpecRefHref, refKey, refTargetPath, type SpecGraphInput } from '../index';

const L = (t: string) => ({ vi: t, en: t, ja: t });

function input(over: Partial<SpecGraphInput> = {}): SpecGraphInput {
  return { languages: ['vi', 'en', 'ja'], screens: [], sections: [], designs: [], nodes: [], sharedSpecs: [], flows: [], overview: null, actors: [], ...over };
}

const screens = [{ id: 's1', code: 'A_01', name: 'Cart', status: 'draft', hasDesign: true }];

describe('flow and actor refs', () => {
  it('parses the new kinds', () => {
    expect(parseSpecRefHref('spec:flow/f1')).toEqual({ kind: 'flow', id: 'f1' });
    expect(parseSpecRefHref('spec:actor/a1')).toEqual({ kind: 'actor', id: 'a1' });
  });

  it('a step note mentioning a screen is a backlink from its flow', () => {
    const graph = buildSpecGraph(
      input({
        screens,
        flows: [{ id: 'f1', code: 'FL-01', name: L('Order'), purpose: L('why'), steps: [{ id: 'st1', note: L('go to [@A_01 Cart](spec:screen/s1)') }] }],
      }),
    );
    const incoming = graph.incoming(refKey('screen', 's1'));
    expect(incoming.map((e) => e.from)).toEqual([refKey('flow', 'f1')]);
    expect(graph.describe(refKey('flow', 'f1'), 'vi')?.label).toBe('Order ·FL-01');
    const rows = backlinksOf(graph, incoming, 'vi');
    expect(rows).toHaveLength(1);
    expect(rows[0].from.label).toBe('Order ·FL-01');
    expect(rows[0].context).toContain('go to');
  });

  it('flow purpose is a source, a missing flow ref is broken, logicOf returns purpose', () => {
    const graph = buildSpecGraph(
      input({
        screens,
        flows: [{ id: 'f1', code: 'FL-01', name: L('Order'), purpose: L('see [@x](spec:flow/gone) [@A](spec:screen/s1)'), steps: [] }],
      }),
    );
    expect(graph.outgoing(refKey('flow', 'f1')).find((e) => e.to === 'flow:gone')?.broken).toBe(true);
    expect(graph.logicOf(refKey('flow', 'f1'))?.vi).toContain('see');
    expect(graph.describe(refKey('actor', 'nope'), 'vi')).toBeNull();
  });

  it('logicOf a flow merges the purpose and every step note per language', () => {
    const graph = buildSpecGraph(
      input({
        flows: [
          {
            id: 'f1',
            code: 'FL-01',
            name: L('Order'),
            purpose: { vi: 'mục đích', en: '' },
            steps: [
              { id: 'st1', note: { vi: 'ghi chú 1', en: 'note 1' } },
              { id: 'st2', note: {} },
              { id: 'st3', note: { vi: 'ghi chú 3' } },
            ],
          },
        ],
      }),
    );
    expect(graph.logicOf(refKey('flow', 'f1'))).toEqual({ vi: 'mục đích\n\nghi chú 1\n\nghi chú 3', en: 'note 1' });
  });

  it('flows and actors are mention targets, and link into the app', () => {
    const data = input({ flows: [{ id: 'f1', code: 'FL-01', name: L('Order'), purpose: L(''), steps: [] }], actors: [{ id: 'a1', name: L('Admin') }] });
    const targets = listRefTargets(data, 'vi');
    expect(targets.map((t) => t.key)).toEqual(expect.arrayContaining(['flow:f1', 'actor:a1']));
    const opts = { projectId: 'p', locale: 'vi' as const, surface: 'view' as const };
    expect(refTargetPath(targets.find((t) => t.key === 'flow:f1')!, opts)).toContain('/projects/p/flows/f1');
    const actor = targets.find((t) => t.key === 'actor:a1')!;
    expect(actor.label).toBe('Admin');
    expect(refTargetPath(actor, opts)).toContain('/projects/p/guide?actor=a1');
  });
});
