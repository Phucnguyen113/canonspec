import { describe, expect, it } from 'vitest';
import type { SpecDesign } from '@screen-spec/shared';
import { stageVars } from '../stage-vars';

function design(width: number, height: number): SpecDesign {
  return { id: 'd1', label: 'D', imageUrl: 'x.png', width, height, order: 0 };
}

describe('stageVars', () => {
  it('exposes the design dimensions as custom properties', () => {
    expect(stageVars(design(1440, 900))).toEqual({ '--sv-design-w': '1440', '--sv-design-h': '900' });
  });

  // Unitless on purpose. The CSS both multiplies by these (to fit the frame height) and feeds
  // them to aspect-ratio, and neither works with a px suffix -- the `* 1px` that caps the
  // stage at 1:1 lives in the stylesheet, not here.
  it('emits plain numbers with no unit suffix', () => {
    const vars = stageVars(design(420, 560));
    expect(vars['--sv-design-w']).toBe('420');
    expect(vars['--sv-design-h']).toBe('560');
  });

  it('carries a portrait design through unswapped', () => {
    expect(stageVars(design(420, 560))).toEqual({ '--sv-design-w': '420', '--sv-design-h': '560' });
  });
});
