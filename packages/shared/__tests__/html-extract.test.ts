import { describe, expect, it } from 'vitest';
import {
  extractHtmlCandidates,
  htmlItemType,
  HTML_MAX_CANDIDATES,
  type HtmlRawElement,
  type HtmlRect,
} from '../html-extract';

const SECTION: HtmlRect = { x: 0, y: 100, w: 400, h: 800 };

let order = 0;
function el(over: Partial<HtmlRawElement> = {}): HtmlRawElement {
  const n = order++;
  return {
    path: `p${n}`,
    tag: 'div',
    role: null,
    inputType: null,
    hasHref: false,
    directText: '',
    ariaLabel: null,
    specName: null,
    specType: null,
    rect: { x: 10, y: 110 + n, w: 50, h: 20 },
    visible: true,
    ignored: false,
    docOrder: n,
    ...over,
  };
}

describe('htmlItemType', () => {
  const t = (over: Partial<HtmlRawElement>) => htmlItemType(el(over));
  it('infers from tag / role / input type', () => {
    expect(t({ tag: 'button' })).toBe('Button');
    expect(t({ tag: 'div', role: 'button' })).toBe('Button');
    expect(t({ tag: 'a', hasHref: true })).toBe('Link');
    expect(t({ tag: 'a', directText: 'hi' })).toBe('Text');
    expect(t({ tag: 'input', inputType: 'checkbox' })).toBe('Checkbox');
    expect(t({ tag: 'input', inputType: 'radio' })).toBe('Radio');
    expect(t({ tag: 'input', inputType: 'date' })).toBe('Datepicker');
    expect(t({ tag: 'input', inputType: 'datetime-local' })).toBe('Datepicker');
    expect(t({ tag: 'input', inputType: 'text' })).toBe('Textbox');
    expect(t({ tag: 'input', inputType: 'email' })).toBe('Textbox');
    expect(t({ tag: 'input' })).toBe('Textbox');
    expect(t({ tag: 'textarea' })).toBe('Textbox');
    expect(t({ tag: 'select' })).toBe('Dropdown');
    expect(t({ tag: 'img' })).toBe('Image');
    expect(t({ tag: 'svg' })).toBe('Icon');
    expect(t({ role: 'tab' })).toBe('Tab');
    expect(t({ role: 'switch' })).toBe('Switch');
    expect(t({ directText: 'Hello' })).toBe('Text');
    expect(t({ directText: '   ' })).toBeNull();
  });
  it('specType overrides everything; unknown specType is ignored', () => {
    expect(t({ tag: 'button', specType: 'Tag' })).toBe('Tag');
    expect(t({ tag: 'button', specType: 'Foo' })).toBe('Button');
  });
});

describe('extractHtmlCandidates', () => {
  it('computes bbox as a fraction of the section', () => {
    const { candidates } = extractHtmlCandidates(
      [el({ tag: 'button', rect: { x: 40, y: 180, w: 200, h: 40 } })],
      SECTION,
    );
    expect(candidates[0].bbox.x).toBeCloseTo(0.1);
    expect(candidates[0].bbox.y).toBeCloseTo(0.1);
    expect(candidates[0].bbox.w).toBeCloseTo(0.5);
    expect(candidates[0].bbox.h).toBeCloseTo(0.05);
  });

  it('drops invisible, ignored, zero-size and fully-outside elements; keeps partial overlap', () => {
    const { candidates } = extractHtmlCandidates(
      [
        el({ tag: 'button', visible: false }),
        el({ tag: 'button', ignored: true }),
        el({ tag: 'button', rect: { x: 10, y: 150, w: 0, h: 20 } }),
        el({ tag: 'button', rect: { x: 10, y: 150, w: 20, h: 0 } }),
        el({ tag: 'button', rect: { x: 10, y: 10, w: 50, h: 20 } }),
        el({ tag: 'button', rect: { x: 10, y: 950, w: 50, h: 20 } }),
        el({ tag: 'button', path: 'partial', rect: { x: 10, y: 80, w: 50, h: 40 } }),
      ],
      SECTION,
    );
    expect(candidates.map((c) => c.figmaNodeId)).toEqual(['html:partial']);
    expect(candidates[0].bbox.y).toBeCloseTo(-0.025);
  });

  it('drops elements with no inferable type', () => {
    expect(extractHtmlCandidates([el({ tag: 'div' })], SECTION).candidates).toHaveLength(0);
  });

  it('sets id, name precedence and text truncation', () => {
    const long = 'x'.repeat(2500);
    const [a, b, c, d, e] = extractHtmlCandidates(
      [
        el({ path: 'a', tag: 'button', specName: 'Spec', ariaLabel: 'Aria', directText: 'Txt', rect: { x: 0, y: 110, w: 10, h: 10 } }),
        el({ path: 'b', tag: 'button', ariaLabel: 'Aria', directText: 'Txt', rect: { x: 0, y: 130, w: 10, h: 10 } }),
        el({ path: 'c', tag: 'button', directText: long, rect: { x: 0, y: 150, w: 10, h: 10 } }),
        el({ path: 'd', tag: 'button', rect: { x: 0, y: 170, w: 10, h: 10 } }),
        el({ path: 'e', tag: 'button', directText: 'Txt', rect: { x: 0, y: 190, w: 10, h: 10 } }),
      ],
      SECTION,
    ).candidates;
    expect(a.figmaNodeId).toBe('html:a');
    expect(a.figmaName).toBe('Spec');
    expect(b.figmaName).toBe('Aria');
    expect(c.figmaName).toHaveLength(200);
    expect(c.textContent).toHaveLength(2000);
    expect(d.figmaName).toBe('button');
    expect(d.textContent).toBeUndefined();
    expect(e.textContent).toBe('Txt');
    expect(a.figmaComponentId).toBeUndefined();
    expect(a.collapsed).toBeUndefined();
  });

  it('whitespace-only specName / ariaLabel do not win the name; names are trimmed', () => {
    const [a, b, c] = extractHtmlCandidates(
      [
        el({ path: 'a', tag: 'button', specName: '   ', ariaLabel: ' \n ', directText: 'Txt', rect: { x: 0, y: 110, w: 10, h: 10 } }),
        el({ path: 'b', tag: 'button', specName: '  ', ariaLabel: '  Close  ', rect: { x: 0, y: 130, w: 10, h: 10 } }),
        el({ path: 'c', tag: 'button', specName: '  Buy now ', rect: { x: 0, y: 150, w: 10, h: 10 } }),
      ],
      SECTION,
    ).candidates;
    expect(a.figmaName).toBe('Txt');
    expect(b.figmaName).toBe('Close');
    expect(c.figmaName).toBe('Buy now');
  });

  it('nests a label inside a button and leaves the button un-nested', () => {
    const { candidates } = extractHtmlCandidates(
      [
        el({ path: 'btn', tag: 'button', rect: { x: 10, y: 200, w: 100, h: 40 } }),
        el({ path: 'lbl', directText: 'OK', rect: { x: 20, y: 205, w: 40, h: 20 } }),
      ],
      SECTION,
    );
    expect(candidates.find((c) => c.figmaNodeId === 'html:lbl')!.nestedInFigmaId).toBe('html:btn');
    expect(candidates.find((c) => c.figmaNodeId === 'html:btn')!.nestedInFigmaId).toBeUndefined();
  });

  it('assigns badges in reading order and zOrder = docOrder', () => {
    const { candidates } = extractHtmlCandidates(
      [
        el({ path: 'low', tag: 'button', docOrder: 0, rect: { x: 10, y: 300, w: 20, h: 20 } }),
        el({ path: 'right', tag: 'button', docOrder: 1, rect: { x: 200, y: 200, w: 20, h: 20 } }),
        el({ path: 'left', tag: 'button', docOrder: 2, rect: { x: 10, y: 200, w: 20, h: 20 } }),
      ],
      SECTION,
    );
    expect(candidates.map((c) => [c.figmaNodeId, c.badge, c.zOrder])).toEqual([
      ['html:left', 1, 2],
      ['html:right', 2, 1],
      ['html:low', 3, 0],
    ]);
  });

  it('caps at HTML_MAX_CANDIDATES keeping the first in reading order', () => {
    const els = Array.from({ length: HTML_MAX_CANDIDATES + 1 }, (_, i) =>
      el({ path: `n${i}`, tag: 'button', rect: { x: 0, y: 100 + i, w: 5, h: 0.5 } }),
    );
    const r = extractHtmlCandidates([...els].reverse(), SECTION);
    expect(r.truncated).toBe(true);
    expect(r.candidates).toHaveLength(HTML_MAX_CANDIDATES);
    expect(r.candidates.some((c) => c.figmaNodeId === `html:n${HTML_MAX_CANDIDATES}`)).toBe(false);
    expect(extractHtmlCandidates(els.slice(0, HTML_MAX_CANDIDATES), SECTION).truncated).toBe(false);
  });

  it('reports unknown spec types once each', () => {
    const r = extractHtmlCandidates(
      [
        el({ tag: 'button', specType: 'Foo' }),
        el({ tag: 'button', specType: 'Foo' }),
        el({ tag: 'button', specType: 'Bar' }),
        el({ tag: 'button', specType: 'Tag' }),
      ],
      SECTION,
    );
    expect(r.unknownSpecTypes).toEqual(['Foo', 'Bar']);
  });
});
