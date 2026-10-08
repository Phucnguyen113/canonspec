import { describe, expect, it } from 'vitest';
import { formatIncomingRefsWarning } from '@/lib/spec-ref-warning';
import type { BacklinkDTO } from '@/lib/actions/spec-refs';

const t = (key: 'deleteWarning' | 'deleteWarningConfirm', values?: Record<string, number>) =>
  key === 'deleteWarning' ? `${values?.count} refs` : 'Delete anyway?';

function backlink(label: string, context: string): BacklinkDTO {
  return { from: { key: 'node:x', kind: 'node', id: 'x', prefix: '', name: label, label, exported: false }, href: '/x', context };
}

describe('formatIncomingRefsWarning', () => {
  it('lists up to five sources with their context, then the question', () => {
    const list = Array.from({ length: 7 }, (_, i) => backlink(`Ad_A · #${i}`, `ctx ${i}`));
    const text = formatIncomingRefsWarning(list, t);
    expect(text.split('\n')).toEqual([
      '7 refs',
      '',
      '· Ad_A · #0 — "ctx 0"',
      '· Ad_A · #1 — "ctx 1"',
      '· Ad_A · #2 — "ctx 2"',
      '· Ad_A · #3 — "ctx 3"',
      '· Ad_A · #4 — "ctx 4"',
      '· …',
      '',
      'Delete anyway?',
    ]);
  });
});
