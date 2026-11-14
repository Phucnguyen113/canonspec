// matchSectionsToDesigns: which existing html design each section of a new file replaces
// (spec §3: map, then same label, then one section <-> the one html design).
import { describe, expect, it } from 'vitest';
import { matchSectionsToDesigns } from '@/lib/design-ingest/html/replace-match';

const html = (id: string, label: string) => ({ id, label, source: 'html' });
const figma = (id: string, label: string) => ({ id, label, source: 'figma' });
const sections = (...labels: string[]) => labels.map((label) => ({ label }));

describe('matchSectionsToDesigns', () => {
  it('map wins over a same-label design', () => {
    const r = matchSectionsToDesigns(sections('Home'), [html('d1', 'Home'), html('d2', 'Old home')], { Home: 'd2' });
    expect(r).toEqual({ ok: true, pairs: [{ sectionAt: 0, designId: 'd2' }], untouched: [{ id: 'd1', label: 'Home' }] });
  });

  it('a design claimed by map is not matched again by label', () => {
    const r = matchSectionsToDesigns(sections('A', 'B'), [html('d1', 'B')], { A: 'd1' });
    expect(r).toEqual({ ok: true, pairs: [{ sectionAt: 0, designId: 'd1' }, { sectionAt: 1, designId: null }], untouched: [] });
  });

  it('same label matches an html design; an unknown label creates', () => {
    const r = matchSectionsToDesigns(sections('Home', 'Settings'), [html('d1', 'Home')]);
    expect(r).toEqual({ ok: true, pairs: [{ sectionAt: 0, designId: 'd1' }, { sectionAt: 1, designId: null }], untouched: [] });
  });

  it('same label never matches a figma design', () => {
    const r = matchSectionsToDesigns(sections('Home', 'Cart'), [figma('f1', 'Home'), html('d1', 'Cart')]);
    expect(r).toEqual({ ok: true, pairs: [{ sectionAt: 0, designId: null }, { sectionAt: 1, designId: 'd1' }], untouched: [] });
  });

  it('a single section matches the single html design whatever its label', () => {
    const r = matchSectionsToDesigns(sections('checkout-v2'), [html('d1', 'Checkout'), figma('f1', 'checkout-v2')]);
    expect(r).toEqual({ ok: true, pairs: [{ sectionAt: 0, designId: 'd1' }], untouched: [] });
  });

  it('the single-section rule needs exactly one section and one html design', () => {
    expect(matchSectionsToDesigns(sections('X', 'Y'), [html('d1', 'Home')])).toMatchObject({ ok: false, reason: 'nothing_matches' });
    expect(matchSectionsToDesigns(sections('X'), [html('d1', 'Home'), html('d2', 'Cart')])).toMatchObject({ ok: false, reason: 'nothing_matches' });
  });

  it('duplicate existing label -> refused', () => {
    const r = matchSectionsToDesigns(sections('Home'), [html('d1', 'Home'), html('d2', 'Home'), html('d3', 'Cart')]);
    expect(r).toMatchObject({ ok: false, reason: 'duplicate_existing_label' });
    expect(!r.ok && r.detail).toContain('"Home"');
  });

  it('a duplicate existing label no section names is not a refusal', () => {
    const r = matchSectionsToDesigns(sections('Cart'), [html('d1', 'Home'), html('d2', 'Home'), html('d3', 'Cart')]);
    expect(r).toEqual({ ok: true, pairs: [{ sectionAt: 0, designId: 'd3' }], untouched: [{ id: 'd1', label: 'Home' }, { id: 'd2', label: 'Home' }] });
  });

  it('two sections same label -> refused', () => {
    const r = matchSectionsToDesigns(sections('Home', 'Home'), [html('d1', 'Home')]);
    expect(r).toMatchObject({ ok: false, reason: 'duplicate_section_label' });
    expect(!r.ok && r.detail).toContain('"Home"');
  });

  it('no section maps -> refused, lists labels', () => {
    const r = matchSectionsToDesigns(sections('X', 'Y'), [html('d1', 'Home'), html('d2', 'Cart'), figma('f1', 'Figma one')]);
    expect(r).toMatchObject({ ok: false, reason: 'nothing_matches' });
    const detail = !r.ok ? r.detail : '';
    expect(detail).toContain('"Home"');
    expect(detail).toContain('"Cart"');
    expect(detail).not.toContain('Figma one');
  });

  it('no section maps on a screen without html designs -> refused', () => {
    expect(matchSectionsToDesigns(sections('X'), [figma('f1', 'X')])).toMatchObject({ ok: false, reason: 'nothing_matches' });
  });

  it('map to a figma design -> bad_map', () => {
    const r = matchSectionsToDesigns(sections('Home'), [html('d1', 'Home'), figma('f1', 'Figma')], { Home: 'f1' });
    expect(r).toMatchObject({ ok: false, reason: 'bad_map' });
  });

  it('map naming an unknown section or design, or one design twice -> bad_map', () => {
    const existing = [html('d1', 'Home'), html('d2', 'Cart')];
    expect(matchSectionsToDesigns(sections('Home'), existing, { Nope: 'd1' })).toMatchObject({ ok: false, reason: 'bad_map' });
    expect(matchSectionsToDesigns(sections('Home'), existing, { Home: 'no-such' })).toMatchObject({ ok: false, reason: 'bad_map' });
    expect(matchSectionsToDesigns(sections('A', 'B'), existing, { A: 'd1', B: 'd1' })).toMatchObject({ ok: false, reason: 'bad_map' });
  });

  it('existing html design missing from file -> untouched', () => {
    const r = matchSectionsToDesigns(sections('Home'), [html('d1', 'Home'), html('d2', 'Cart'), figma('f1', 'Figma')]);
    expect(r).toEqual({ ok: true, pairs: [{ sectionAt: 0, designId: 'd1' }], untouched: [{ id: 'd2', label: 'Cart' }] });
  });
});
