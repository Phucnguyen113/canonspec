// Phase 5 (review-gate + node comments) requirement: NodeComment/ReviewEvent must never
// leak into the exported SpecBundle. build-bundle.ts/specbundle.schema.ts are explicitly
// NOT modified by that phase -- this guards the contract from a future accidental change
// (e.g. someone adding `comments`/`reviewStatus` to make a UI easier to wire up) rather
// than exercising buildBundle itself. (buildBundle's own behaviour IS covered now, against a
// real database, in apps/web/tests/unit/build-bundle.test.ts -- that harness did not exist
// when this file was written. This one still earns its place: it guards the CONTRACT's shape,
// which a DB-backed test cannot, and it runs without Postgres.)
import { describe, expect, it } from 'vitest';
import type { SpecBundle, SpecLogicItem, SpecNode } from '../specbundle.schema';

describe('SpecBundle shape', () => {
  it('has no comment or review-status field at the top level', () => {
    const bundleKeys: (keyof SpecBundle)[] = ['screen', 'designs', 'sections', 'nodes', 'specs', 'logic', 'refs', 'lang', 'mode'];
    expect(bundleKeys).not.toContain('comments');
    expect(bundleKeys).not.toContain('reviewEvents');
    expect(bundleKeys).not.toContain('reviewStatus');
  });

  it('has no comment field on a node', () => {
    const nodeKeys: (keyof SpecNode)[] = [
      'id',
      'bbox',
      'designId',
      'zOrder',
      'badge',
      'itemType',
      'name',
      'sectionId',
      'figmaNodeId',
      'figmaName',
      'nestedInId',
      'textContent',
    ];
    expect(nodeKeys).not.toContain('comments');
    expect(nodeKeys).not.toContain('commentCount');
  });

  // Business-logic items reach the customer through their own array, so the leak guard has to
  // cover it too -- this file is a hand-maintained key list, and a new bundle surface that is
  // not added here is simply not guarded.
  it('has no comment, review or curation-provenance field on a logic item', () => {
    const logicItemKeys: (keyof SpecLogicItem)[] = ['id', 'badge', 'name', 'logic'];
    expect(logicItemKeys).not.toContain('comments');
    expect(logicItemKeys).not.toContain('commentCount');
    expect(logicItemKeys).not.toContain('status');
    expect(logicItemKeys).not.toContain('figmaName');
    expect(logicItemKeys).not.toContain('textContent');
  });

  it('rejects an extra `comments` property at the type level (tsc catches a regression here)', () => {
    const withComments: SpecBundle = {
      screen: { id: 'x', name: 'x', meta: {} },
      designs: [],
      sections: [],
      nodes: [],
      specs: {},
      lang: 'en',
      mode: 'explore',
      // @ts-expect-error -- SpecBundle's excess-property check must still reject this; if a
      // future change adds `comments` to the interface, this line stops erroring and `tsc`
      // (not vitest's runtime pass) is what flags the drift.
      comments: [],
    };
    expect(withComments).toBeTruthy();
  });

  // The key-list tests above are only as good as the list someone remembers to write. This is
  // the guard with teeth: adding a field to SpecLogicItem stops this line erroring and `tsc`
  // flags the drift, which no runtime assertion can do.
  it('rejects an extra `comments` property on a logic item at the type level', () => {
    const item: SpecLogicItem = {
      id: 'l1',
      badge: 1,
      name: { vi: 'x', en: 'x', ja: 'x' },
      logic: { vi: 'x', en: 'x', ja: 'x' },
      // @ts-expect-error -- see the note above.
      comments: [],
    };
    expect(item).toBeTruthy();
  });
});
