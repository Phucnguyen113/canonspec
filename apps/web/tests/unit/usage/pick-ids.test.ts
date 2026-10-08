// pickIds trích id theo tên trường, KHÔNG đoán. Test này khoá cả hai nửa: nửa map được, và
// nửa cố tình không map -- `update_spec_item` chỉ nhận `nodeId` nên event của nó có
// screenId = null, và đó là quyết định (không đánh thêm một SELECT trên mọi lời gọi write chỉ
// để làm đẹp analytics), không phải bug ai đó sẽ "sửa" sau này.
import { describe, expect, it } from 'vitest';
import { pickIds } from '@/lib/mcp/tool-guard';

describe('pickIds', () => {
  it('map projectId sang projectId', () => {
    expect(pickIds({ projectId: 'proj-1' })).toEqual({ projectId: 'proj-1' });
  });

  it('map screenDbId sang screenId', () => {
    expect(pickIds({ screenDbId: 'screen-1' })).toEqual({ screenId: 'screen-1' });
  });

  it('lấy cả hai khi input có cả hai', () => {
    expect(pickIds({ projectId: 'p', screenDbId: 's', format: 'json' })).toEqual({
      projectId: 'p',
      screenId: 's',
    });
  });

  it('KHÔNG suy screenId từ nodeId hay các id khác', () => {
    expect(pickIds({ nodeId: 'node-1', designDbId: 'd', sectionId: 'sec', sharedSpecId: 'ss' })).toEqual({});
  });

  it('chịu được input không phải object', () => {
    expect(pickIds(undefined)).toEqual({});
    expect(pickIds(null)).toEqual({});
    expect(pickIds('screen-1')).toEqual({});
  });

  it('bỏ qua giá trị không phải chuỗi', () => {
    expect(pickIds({ projectId: 42, screenDbId: { nested: true } })).toEqual({});
  });
});
