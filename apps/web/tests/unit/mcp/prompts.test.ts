import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/usage/record', () => ({ recordUsage: vi.fn() }));

import { auditSpecScript, importSpecScript } from '@/lib/mcp/prompts';

const CONVENTION = [
  'Mã là trích dẫn cuối câu',
  // The form an MCP client actually writes: a ref by id, never a typed code.
  '[@Không có quyền thêm ·BR-2](spec:node/<id>)',
  'Tham chiếu quy tắc bằng `@`',
];

describe('writing convention for rule references', () => {
  it('import_spec carries the convention', () => {
    const text = importSpecScript('màn login');
    for (const part of CONVENTION) expect(text).toContain(part);
    expect(text).not.toContain('·@BR-2');
  });

  it('audit_spec carries the convention and flags ref-only logic lines', () => {
    const text = auditSpecScript('màn login');
    for (const part of CONVENTION) expect(text).toContain(part);
    expect(text).not.toContain('·@BR-2');
    expect(text).toMatch(/only (of )?(references|codes)/i);
  });
});
