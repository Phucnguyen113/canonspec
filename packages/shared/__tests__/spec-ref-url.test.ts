import { describe, expect, it } from 'vitest';
import { refTargetPath } from '../spec-ref-url';
import type { SpecRefTarget } from '../spec-graph';

const base = { projectId: 'p1', locale: 'vi' as const };
function target(overrides: Partial<SpecRefTarget>): SpecRefTarget {
  return { key: 'node:n1', kind: 'node', id: 'n1', prefix: '', name: '', label: '', screenId: 's1', exported: true, ...overrides };
}

describe('refTargetPath', () => {
  it('opens an exported item in the viewer and anything else on the board', () => {
    expect(refTargetPath(target({}), { ...base, surface: 'view' })).toBe('/vi/projects/p1/screens/s1/view?item=n1');
    expect(refTargetPath(target({ exported: false }), { ...base, surface: 'view' })).toBe('/vi/projects/p1/screens/s1/curate?item=n1');
    expect(refTargetPath(target({}), { ...base, surface: 'curate' })).toBe('/vi/projects/p1/screens/s1/curate?item=n1');
  });

  it('opens a design on the board with ?design=, and a screen or section on its screen', () => {
    expect(refTargetPath(target({ key: 'design:d1', kind: 'design', id: 'd1' }), { ...base, surface: 'curate' })).toBe(
      '/vi/projects/p1/screens/s1/curate?design=d1',
    );
    expect(refTargetPath(target({ key: 'screen:s1', kind: 'screen', id: 's1' }), { ...base, surface: 'view' })).toBe('/vi/projects/p1/screens/s1/view');
    expect(refTargetPath(target({ key: 'section:x', kind: 'section', id: 'x' }), { ...base, surface: 'curate' })).toBe('/vi/projects/p1/screens/s1/curate');
  });

  it('opens a shared spec on the project shared-spec page', () => {
    expect(refTargetPath(target({ key: 'shared:c1', kind: 'shared', id: 'c1', screenId: undefined }), { ...base, surface: 'view' })).toBe(
      '/vi/projects/p1/shared-specs',
    );
  });
});
