import { describe, expect, it } from 'vitest';
import { resolveScreenRoot, type RootSourceNode } from '../src/root';

function chain(...types: string[]): RootSourceNode {
  // chain('PAGE', 'FRAME', 'FRAME', 'TEXT') -> the TEXT node (id '3:3'), whose ancestors are the others.
  let node: RootSourceNode | null = null;
  for (const [i, type] of types.entries()) node = { id: `${i}:${i}`, name: `${type} ${i}`, type, parent: node };
  if (!node) throw new Error('empty chain');
  return node;
}

describe('resolveScreenRoot', () => {
  it('walks a deep selection up to the top-level frame, not the nearest nested frame', () => {
    expect(resolveScreenRoot(chain('PAGE', 'FRAME', 'FRAME', 'TEXT'))?.id).toBe('1:1');
  });

  it('stops at a section, so a frame inside a section is the root', () => {
    expect(resolveScreenRoot(chain('PAGE', 'SECTION', 'FRAME', 'GROUP', 'TEXT'))?.id).toBe('2:2');
  });

  it('accepts a top-level component instance (section-hosted modal)', () => {
    expect(resolveScreenRoot(chain('PAGE', 'SECTION', 'INSTANCE', 'TEXT'))?.type).toBe('INSTANCE');
  });

  it('refuses a top-level group or a selected section', () => {
    expect(resolveScreenRoot(chain('PAGE', 'GROUP', 'TEXT'))).toBeNull();
    expect(resolveScreenRoot(chain('PAGE', 'SECTION'))).toBeNull();
  });
});
