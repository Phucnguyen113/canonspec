import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/usage/record', () => ({ recordUsage: vi.fn() }));

import { auditSpecScript, draftAcScript, importSpecScript } from '@/lib/mcp/prompts';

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

describe('draft_acceptance_criteria script', () => {
  const text = draftAcScript('màn login');

  it('names the AC tools and the screen', () => {
    expect(text).toContain('màn login');
    for (const tool of [
      'get_screen_spec',
      'list_acceptance_criteria',
      'set_screen_fixture',
      'create_acceptance_criteria',
    ])
      expect(text).toContain(tool);
    expect(text).toContain('uncoveredRules');
  });

  it('carries batch limit, ref convention and primary language', () => {
    expect(text).toContain('50');
    expect(text).toContain('spec:node/');
    expect(text).toContain('[@Không có quyền thêm ·BR-2](spec:node/<id>)');
    expect(text).toMatch(/primary language/i);
    expect(text).toContain('suggested');
  });

  it('uses the rules arg when given, else uncoveredRules', () => {
    expect(draftAcScript('x', 'BR-1, BR-3')).toContain('BR-1, BR-3');
    expect(draftAcScript('x')).not.toContain('BR-1, BR-3');
  });

  it('never names a spec write tool', () => {
    for (const tool of ['update_spec_item', 'create_spec_item', 'write_screen_spec', 'delete_spec_item', 'anchor_spec_item'])
      expect(text).not.toContain(tool);
  });

  it('passes the fixture stamp (or null) to set_screen_fixture', () => {
    expect(text).toContain('expectedUpdatedAt');
    expect(text).toMatch(/fixture\.updatedAt/);
    expect(text).toContain('null');
  });

  it('sets the fixture before it creates criteria', () => {
    expect(text.indexOf('set_screen_fixture')).toBeLessThan(text.indexOf('create_acceptance_criteria'));
  });
});
