import { describe, expect, it } from 'vitest';
import { reconcileHtmlDesign, type HtmlPoolCandidate } from '../reconcile-html';

const frame = { width: 100, height: 100 };
const bb = (x: number) => ({ x, y: 0.1, w: 0.1, h: 0.1 });
function cand(id: string, o: Partial<HtmlPoolCandidate> = {}): HtmlPoolCandidate {
  return { figmaNodeId: id, bbox: bb(0.1), figmaName: id, textContent: 'Hi', itemType: 'button', contentSig: 'sig1', ...o };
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
      [cand('html:node:a', { textContent: 'Old' })],
      [cand('html:node:a', { textContent: 'New', contentSig: 'sig2' })],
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
});
