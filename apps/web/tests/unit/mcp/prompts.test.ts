import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/usage/record', () => ({ recordUsage: vi.fn() }));

import { auditSpecScript, importSpecScript } from '@/lib/mcp/prompts';

const CONVENTION = [
  'Mã là trích dẫn cuối câu',
  '·@BR-2',
  'Tham chiếu quy tắc bằng `@`',
];

describe('writing convention for rule references', () => {
  it('import_spec carries the convention', () => {
    const text = importSpecScript('màn login');
    for (const part of CONVENTION) expect(text).toContain(part);
  });

  it('audit_spec carries the convention and flags ref-only logic lines', () => {
    const text = auditSpecScript('màn login');
    for (const part of CONVENTION) expect(text).toContain(part);
    expect(text).toMatch(/only (of )?(references|codes)/i);
  });
});
