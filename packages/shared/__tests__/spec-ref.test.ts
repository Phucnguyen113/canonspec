import { describe, expect, it } from 'vitest';
import {
  formatSpecRefMarkdown,
  parseRefKey,
  parseSpecRefHref,
  refKey,
  rewriteRefLabels,
  rewriteRefLinks,
  sanitizeRefLabel,
  specRefHref,
} from '../spec-ref';

describe('parseSpecRefHref', () => {
  it.each(['node', 'screen', 'section', 'design', 'shared'] as const)('accepts spec:%s/<id>', (kind) => {
    expect(parseSpecRefHref(`spec:${kind}/abc_1-2`)).toEqual({ kind, id: 'abc_1-2' });
  });

  it('accepts a design id shaped like a UUID', () => {
    expect(parseSpecRefHref('spec:design/0b6f3c1e-9f7a-4c2d-8e11-2a3b4c5d6e7f')).toEqual({
      kind: 'design',
      id: '0b6f3c1e-9f7a-4c2d-8e11-2a3b4c5d6e7f',
    });
  });

  it.each(['spec:project/a', 'spec:node/', 'spec:node/a b', 'spec:node/a/b', 'SPEC:node/a', 'https://x', `spec:node/${'a'.repeat(201)}`])(
    'rejects %s',
    (href) => {
      expect(parseSpecRefHref(href)).toBeNull();
    },
  );
});

describe('keys and hrefs', () => {
  it('round-trips a key', () => {
    expect(refKey('node', 'n1')).toBe('node:n1');
    expect(parseRefKey('node:n1')).toEqual({ kind: 'node', id: 'n1' });
    expect(parseRefKey('bogus:n1')).toBeNull();
    expect(specRefHref('shared', 's1')).toBe('spec:shared/s1');
  });
});

describe('sanitizeRefLabel', () => {
  // Review Focus 1: a label comes from a person-typed name and lands inside `[...]`.
  it('keeps a label parseable whatever the name contains', () => {
    expect(sanitizeRefLabel('Nút [Gửi] **đậm** `x`\nhai dòng')).toBe('Nút (Gửi) đậm x hai dòng');
  });

  it('drops a leading @ so the token never reads @@', () => {
    expect(sanitizeRefLabel('@@Ad_CL_002')).toBe('Ad_CL_002');
  });

  it('never returns an empty label', () => {
    expect(sanitizeRefLabel('  [] ')).toBe('()');
    expect(sanitizeRefLabel('')).toBe('?');
  });
});

describe('formatSpecRefMarkdown', () => {
  it('formats the stored token', () => {
    expect(formatSpecRefMarkdown('node', 'n1', 'Ad_CL_002 · #5 Nút')).toBe('[@Ad_CL_002 · #5 Nút](spec:node/n1)');
  });
});

describe('rewriteRefLabels', () => {
  it('relabels refs and leaves ordinary links alone', () => {
    const md = 'Xem [@CS-03 Múi giờ](spec:shared/s1) và [trang](https://x.test) và [@A](spec:node/n1).';
    const out = rewriteRefLabels(md, (kind, _id, label) => (kind === 'shared' ? 'rule' : label));
    expect(out).toBe('Xem [@rule](spec:shared/s1) và [trang](https://x.test) và [@A](spec:node/n1).');
  });
});

describe('rewriteRefLinks', () => {
  it('turns a ref into a plain link when toHref returns a path', () => {
    const out = rewriteRefLinks('see [@Qty](spec:node/n1) now', () => 'CART-01.md#item-3');
    expect(out).toBe('see [Qty](CART-01.md#item-3) now');
  });

  it('falls back to the bare label when toHref returns null', () => {
    expect(rewriteRefLinks('see [@Qty](spec:node/n1) now', () => null)).toBe('see Qty now');
  });

  it('passes kind, id and the label without its @ to toHref', () => {
    const seen: unknown[] = [];
    rewriteRefLinks('[@Ad_CL_002 · #5](spec:section/s9)', (kind, id, label) => {
      seen.push([kind, id, label]);
      return 'x.md';
    });
    expect(seen).toEqual([['section', 's9', 'Ad_CL_002 · #5']]);
  });

  it('leaves text without refs and ordinary links byte-identical', () => {
    const md = 'Plain text with [a link](https://x.test) and no refs.';
    expect(rewriteRefLinks(md, () => 'never.md')).toBe(md);
  });
});

// A ref is inserted straight into Markdown, where a pipe in a table row would shift the cells.
describe('ref label pipes', () => {
  it('turns a pipe into a slash', () => {
    expect(sanitizeRefLabel('A | B|C')).toBe('A / B/C');
  });
});
