import { describe, expect, it } from 'vitest';
import { htmlContentSig, type HtmlRawElement } from '../html-extract';
import { isPositionalHtmlId, reconcileHtmlDesign, type HtmlPoolCandidate } from '../reconcile-html';

const frame = { width: 100, height: 100 };
const bb = (x: number) => ({ x, y: 0.1, w: 0.1, h: 0.1 });
function cand(id: string, o: Partial<HtmlPoolCandidate> = {}): HtmlPoolCandidate {
  return { figmaNodeId: id, bbox: bb(0.1), figmaName: id, textContent: 'Hi', itemType: 'button', contentSig: 'sig1', ...o };
}
// A content signature as the extractor builds it.
function sig(o: Partial<Pick<HtmlRawElement, 'fullText' | 'placeholder' | 'value' | 'ariaLabel'>>): string {
  return htmlContentSig({ fullText: '', placeholder: null, value: null, ariaLabel: null, ...o } as HtmlRawElement);
}
const run = (
  status: string,
  figmaNodeId: string | null,
  oldPool: HtmlPoolCandidate[],
  newPool: HtmlPoolCandidate[],
  newFrame = frame,
) =>
  reconcileHtmlDesign({
    anchoredNodes: [{ nodeId: 'a', figmaNodeId, anchorStatus: status }],
    oldPool,
    newPool,
    oldFrame: frame,
    newFrame,
  })[0];

describe('reconcileHtmlDesign', () => {
  it('confirmed with same sig keeps confirmed and refreshes bbox', () => {
    const r = run('confirmed', 'html:node:a', [cand('html:node:a')], [cand('html:node:a', { bbox: bb(0.5) })]);
    expect(r).toMatchObject({ type: 'keep', anchorStatus: 'confirmed', bbox: bb(0.5), figmaNodeId: 'html:node:a' });
  });
  it('confirmed with changed sig demotes', () => {
    const r = run(
      'confirmed',
      'html:node:a',
      [cand('html:node:a', { textContent: 'Old', contentSig: sig({ fullText: 'Old' }) })],
      [cand('html:node:a', { textContent: 'New', contentSig: sig({ fullText: 'New' }) })],
    );
    expect(r).toMatchObject({
      type: 'demote',
      before: { text: 'Old', itemType: 'button' },
      after: { text: 'New', itemType: 'button' },
    });
  });
  it('confirmed with changed type demotes', () => {
    const r = run('confirmed', 'html:node:a', [cand('html:node:a')], [cand('html:node:a', { itemType: 'link' })]);
    expect(r).toMatchObject({ type: 'demote', before: { itemType: 'button' }, after: { itemType: 'link' } });
  });
  it('suggested present keeps suggested', () => {
    expect(run('suggested', 'html:node:a', [cand('html:node:a')], [cand('html:node:a')])).toMatchObject({
      type: 'keep',
      anchorStatus: 'suggested',
    });
  });
  it('missing goes stale', () => {
    expect(run('confirmed', 'html:node:a', [cand('html:node:a')], [])).toEqual({ nodeId: 'a', type: 'markStale' });
  });
  it('stale and missing stays untouched', () => {
    expect(run('stale', 'html:node:a', [], [])).toEqual({ nodeId: 'a', type: 'untouched' });
  });
  it('stale and back rematches', () => {
    expect(run('stale', 'html:node:a', [], [cand('html:node:a')])).toMatchObject({ type: 'rematch' });
  });
  it('positional id present in new pool is still never matched', () => {
    expect(run('confirmed', 'html:0.3', [cand('html:0.3')], [cand('html:0.3')])).toEqual({ nodeId: 'a', type: 'markStale' });
  });
  it('legacy positional confirmed upgrades to confirmed when text and type match', () => {
    const r = run(
      'confirmed',
      'html:0.3',
      [cand('html:0.3', { contentSig: null, textContent: ' Hi  ' })],
      [cand('html:node:a', { textContent: 'Hi' })],
    );
    expect(r).toMatchObject({ type: 'upgrade', anchorStatus: 'confirmed', figmaNodeId: 'html:node:a' });
  });
  it('legacy upgrade without old candidate goes suggested', () => {
    expect(run('confirmed', 'html:0.3', [], [cand('html:node:a')])).toMatchObject({
      type: 'upgrade',
      anchorStatus: 'suggested',
    });
  });
  it('stale upgrade goes suggested', () => {
    expect(run('stale', 'html:0.3', [cand('html:0.3')], [cand('html:node:a')])).toMatchObject({
      type: 'upgrade',
      anchorStatus: 'suggested',
    });
  });
  it('hand-drawn anchor stale only on frame resize', () => {
    expect(run('confirmed', null, [], [])).toEqual({ nodeId: 'a', type: 'untouched' });
    expect(run('confirmed', null, [], [], { width: 200, height: 100 })).toEqual({ nodeId: 'a', type: 'markStale' });
    expect(run('stale', null, [], [], { width: 200, height: 100 })).toEqual({ nodeId: 'a', type: 'untouched' });
  });
  describe('stale positional anchors (figmaNodeId cleared)', () => {
    it('a stale anchor with no element meets a pool reusing its old path id: not matched', () => {
      expect(run('stale', null, [], [cand('html:0.3')])).toEqual({ nodeId: 'a', type: 'untouched' });
    });
    it('a stale anchor with no element upgrades once html:node:<id> appears', () => {
      expect(run('stale', null, [], [cand('html:0.3'), cand('html:node:a')])).toMatchObject({
        type: 'upgrade',
        anchorStatus: 'suggested',
        figmaNodeId: 'html:node:a',
      });
    });
    it('a hand-drawn anchor that is not stale keeps Figma behaviour even when html:node:<id> appears', () => {
      expect(run('confirmed', null, [], [cand('html:node:a')])).toEqual({ nodeId: 'a', type: 'untouched' });
      expect(run('suggested', null, [], [cand('html:node:a')], { width: 200, height: 100 })).toEqual({ nodeId: 'a', type: 'markStale' });
    });
  });

  describe('rule B details', () => {
    it('confirmed html:node anchor absent from the old pool demotes', () => {
      expect(run('confirmed', 'html:node:a', [], [cand('html:node:a')])).toMatchObject({
        type: 'demote',
        before: { text: null, itemType: '' },
        after: { itemType: 'button' },
      });
    });
    it('old signature present, new one missing: demotes', () => {
      expect(run('confirmed', 'html:node:a', [cand('html:node:a')], [cand('html:node:a', { contentSig: null })])).toMatchObject({ type: 'demote' });
    });
    it('old signature missing: falls back to the direct text on the keep path', () => {
      const old = [cand('html:node:a', { contentSig: null, textContent: 'Pay ' })];
      expect(run('confirmed', 'html:node:a', old, [cand('html:node:a', { textContent: 'Pay' })])).toMatchObject({ type: 'keep', anchorStatus: 'confirmed' });
      expect(run('confirmed', 'html:node:a', old, [cand('html:node:a', { textContent: 'Pay now' })])).toMatchObject({ type: 'demote' });
    });
    it('a suggested anchor that upgrades stays suggested, with nothing to report as old -> new', () => {
      const r = run('suggested', 'html:0.3', [cand('html:0.3', { contentSig: null })], [cand('html:node:a')]);
      expect(r).toEqual(expect.objectContaining({ type: 'upgrade', anchorStatus: 'suggested' }));
      expect(r).not.toHaveProperty('before');
    });
    it('legacy element with no direct text (placeholder change) cannot be compared: upgrade goes suggested', () => {
      const r = run(
        'confirmed',
        'html:0.3',
        [cand('html:0.3', { contentSig: null, textContent: null, itemType: 'Textbox' })],
        [cand('html:node:a', { textContent: null, itemType: 'Textbox', contentSig: sig({ placeholder: 'Phone' }) })],
      );
      expect(r).toMatchObject({ type: 'upgrade', anchorStatus: 'suggested', before: { text: null, itemType: 'Textbox' }, after: { text: 'Phone', itemType: 'Textbox' } });
    });
    it('legacy element with only whitespace direct text cannot be compared either', () => {
      const r = run('confirmed', 'html:0.3', [cand('html:0.3', { contentSig: null, textContent: '  ' })], [cand('html:node:a', { textContent: '  ' })]);
      expect(r).toMatchObject({ type: 'upgrade', anchorStatus: 'suggested' });
    });
    it('an upgrade that stays confirmed reports no old -> new', () => {
      const r = run('confirmed', 'html:0.3', [cand('html:0.3', { contentSig: null })], [cand('html:node:a')]);
      expect(r).toMatchObject({ type: 'upgrade', anchorStatus: 'confirmed' });
      expect(r).not.toHaveProperty('before');
    });
  });

  describe('display text in demotions', () => {
    it('comes from the signature, so a nested label change shows', () => {
      const r = run(
        'confirmed',
        'html:node:a',
        [cand('html:node:a', { textContent: null, contentSig: sig({ fullText: 'Pay' }) })],
        [cand('html:node:a', { textContent: null, contentSig: sig({ fullText: 'Pay now' }) })],
      );
      expect(r).toMatchObject({ type: 'demote', before: { text: 'Pay' }, after: { text: 'Pay now' } });
    });
    it('falls back to placeholder, value, then aria-label when the element has no text', () => {
      const r = run(
        'confirmed',
        'html:node:a',
        [cand('html:node:a', { textContent: null, contentSig: sig({ placeholder: 'Email' }) })],
        [cand('html:node:a', { textContent: null, contentSig: sig({ ariaLabel: 'Phone' }) })],
      );
      expect(r).toMatchObject({ type: 'demote', before: { text: 'Email' }, after: { text: 'Phone' } });
    });
    it('uses the direct text when the candidate has no signature', () => {
      const r = run('confirmed', 'html:node:a', [cand('html:node:a', { contentSig: null, textContent: 'Old' })], [cand('html:node:a', { contentSig: null, textContent: 'New' })]);
      expect(r).toMatchObject({ type: 'demote', before: { text: 'Old' }, after: { text: 'New' } });
    });
  });

  it('isPositionalHtmlId', () => {
    expect(isPositionalHtmlId('html:0.3.1')).toBe(true);
    expect(isPositionalHtmlId('html:node:a')).toBe(false);
    expect(isPositionalHtmlId('12:34')).toBe(false);
  });
});
