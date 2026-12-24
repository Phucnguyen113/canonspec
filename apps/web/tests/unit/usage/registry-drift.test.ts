// Registry là mẫu số của trang admin: nó là thứ khiến "tool chưa ai gọi lần nào" hiện ra với
// số 0 thay vì vắng mặt khỏi GROUP BY. Registry viết tay thì sẽ trôi, và một bề mặt trôi khỏi
// registry là bề mặt vô hình vĩnh viễn -- đúng loại lỗi hệ thống này sinh ra để chống. Test
// fail theo CẢ HAI chiều: thiếu tên (bề mặt mới chưa khai báo) và thừa tên (bề mặt đã xoá còn
// sót lại). Không cần DB.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACTION_NAMES,
  EXEMPT_PAGE_PATHS,
  MCP_PROMPT_NAMES,
  MCP_TOOL_NAMES,
  PAGE_ROUTES,
  PLUGIN_API_NAMES,
  WEB_UPLOAD_NAMES,
} from '@/lib/usage/registry';

const SRC = path.resolve(__dirname, '../../../src');

function read(relative: string): string {
  return readFileSync(path.join(SRC, relative), 'utf8');
}

function matchAll(source: string, pattern: RegExp): string[] {
  // Patterns may have multiple capture groups (e.g., alternative branches).
  // Return whichever one actually matched, not always the first.
  return [...source.matchAll(pattern)].map((match) => match[1] ?? match[2]);
}

function findPageFiles(dir: string, base = ''): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    const relative = base ? `${base}/${entry}` : entry;
    if (statSync(full).isDirectory()) return findPageFiles(full, relative);
    return entry === 'page.tsx' ? [relative] : [];
  });
}

function findRouteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return findRouteFiles(full);
    return entry === 'route.ts' ? [full] : [];
  });
}

describe('usage registry stays in sync with the source', () => {
  it('liệt kê đúng mọi MCP tool đã đăng ký', () => {
    const registered = [
      ...matchAll(read('lib/mcp/tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/write-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/search-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/related-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/narrative-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/ac-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/diff-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/history-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/design-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/sync-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/import-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/reading-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/excel-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/question-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/change-request-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/checklist-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
      ...matchAll(read('lib/mcp/project-tools.ts'), /server\.registerTool\(\s*'([a-z0-9_]+)'/g),
    ];
    expect(registered.length).toBeGreaterThan(0); // regex hỏng thì fail ở đây, không phải fail rỗng
    expect([...MCP_TOOL_NAMES].sort()).toEqual([...registered].sort());
  });

  // Đăng ký đúng tên (test trên) không chứng minh tool đó CÓ GHI usage: `server.registerTool`
  // chỉ khai báo tool với MCP SDK, còn `guard(...)` mới là chỗ thật sự gọi recordUsage
  // (tool-guard.ts). Một tool quên bọc guard vẫn đăng ký được, vẫn chạy được, và vẫn nằm trong
  // MCP_TOOL_NAMES -- nhưng sẽ mãi mãi hiện là "chưa ai dùng" trên /admin/usage dù được gọi mỗi
  // ngày. Đây chính là loại số 0 giả mà cả tính năng này sinh ra để chống, nên test riêng.
  it('mỗi tool trong MCP_TOOL_NAMES thật sự được bọc bằng guard với đúng tên của nó', () => {
    const source = read('lib/mcp/tools.ts') + '\n' + read('lib/mcp/write-tools.ts') + '\n' + read('lib/mcp/search-tools.ts') + '\n' + read('lib/mcp/related-tools.ts') + '\n' + read('lib/mcp/narrative-tools.ts') + '\n' + read('lib/mcp/ac-tools.ts') + '\n' + read('lib/mcp/diff-tools.ts') + '\n' + read('lib/mcp/history-tools.ts') + '\n' + read('lib/mcp/design-tools.ts') + '\n' + read('lib/mcp/sync-tools.ts') + '\n' + read('lib/mcp/import-tools.ts') + '\n' + read('lib/mcp/reading-tools.ts') + '\n' + read('lib/mcp/excel-tools.ts') + '\n' + read('lib/mcp/question-tools.ts') + '\n' + read('lib/mcp/change-request-tools.ts') + '\n' + read('lib/mcp/checklist-tools.ts') + '\n' + read('lib/mcp/project-tools.ts');
    const missing = MCP_TOOL_NAMES.filter((name) => !source.includes(`guard('${name}'`));
    expect(missing).toEqual([]);
  });

  it('MCP prompts are gone: none registered, none listed', () => {
    const mcpDir = path.join(SRC, 'lib/mcp');
    const registering = readdirSync(mcpDir).filter((f) => readFileSync(path.join(mcpDir, f), 'utf8').includes('server.registerPrompt('));
    expect(registering).toEqual([]);
    expect(MCP_PROMPT_NAMES).toEqual([]);
  });

  it('liệt kê đúng mọi Server Action đã export', () => {
    const actionsDir = path.join(SRC, 'lib/actions');
    const exported = readdirSync(actionsDir)
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) =>
        matchAll(
          readFileSync(path.join(actionsDir, file), 'utf8'),
          // Bắt cả hai dạng: `export async function x` (trước Task 7) và
          // `export const x = withUsage(...)` (sau Task 7).
          /^export (?:async function ([a-zA-Z0-9_]+)|const ([a-zA-Z0-9_]+) = withUsage)/gm,
        ).filter(Boolean),
      );
    expect(exported.length).toBeGreaterThan(0);
    expect([...ACTION_NAMES].sort()).toEqual([...exported].sort());
  });

  // Test trên chấp nhận CẢ HAI dạng export để không phải sửa lại giữa Task 2 và Task 7 (xem
  // comment tại chỗ) -- nhưng đó cũng là lỗ hổng: một action mới viết theo dạng cũ (`export
  // async function foo`) vẫn khớp test trên, người viết chỉ cần thêm 'foo' vào ACTION_NAMES là
  // xanh, trong khi action đó không hề đi qua withUsage nên không bao giờ ghi usage -- một số 0
  // giả, đọc như bằng chứng "chưa ai gọi" trong khi thực ra được gọi mỗi ngày. Sau Task 7,
  // KHÔNG action nào còn hợp lệ ở dạng cũ nữa, nên khoá hẳn nó lại.
  it('không còn action nào khai theo dạng export async function (Task 7 đã đổi hết sang withUsage)', () => {
    const actionsDir = path.join(SRC, 'lib/actions');
    const bareExports = readdirSync(actionsDir)
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) =>
        matchAll(
          readFileSync(path.join(actionsDir, file), 'utf8'),
          /^export async function ([a-zA-Z0-9_]+)/gm,
        ).map((name) => `${file}:${name}`),
      );
    expect(bareExports).toEqual([]);
  });

  // Và ngay cả khi dạng cũ đã bị khoá ở trên: tên nằm trong ACTION_NAMES không tự chứng minh nó
  // được `withUsage` bọc bằng ĐÚNG tên đó (chép nhầm tên lúc bọc là lỗi hoàn toàn có thể xảy
  // ra) -- test này khớp trực tiếp chuỗi gọi, cùng kiểu với test guard/recordPrompt phía trên.
  it('mỗi action trong ACTION_NAMES thật sự được bọc bằng withUsage với đúng tên của nó', () => {
    const actionsDir = path.join(SRC, 'lib/actions');
    const source = readdirSync(actionsDir)
      .filter((file) => file.endsWith('.ts'))
      .map((file) => readFileSync(path.join(actionsDir, file), 'utf8'))
      .join('\n');
    const missing = ACTION_NAMES.filter((name) => !source.includes(`withUsage('${name}'`));
    expect(missing).toEqual([]);
  });

  it('mỗi page.tsx hoặc có tên, hoặc được miễn tường minh', () => {
    const pages = findPageFiles(path.join(SRC, 'app'));
    expect(pages.length).toBeGreaterThan(0);
    const unaccounted = pages.filter(
      (page) => !(page in PAGE_ROUTES) && !EXEMPT_PAGE_PATHS.includes(page),
    );
    expect(unaccounted).toEqual([]);
  });

  it('không giữ lại tên trang đã bị xoá', () => {
    const pages = new Set(findPageFiles(path.join(SRC, 'app')));
    const stale = Object.keys(PAGE_ROUTES).filter((page) => !pages.has(page));
    expect(stale).toEqual([]);
  });

  it('mỗi trang được đo thật sự có gọi recordPageView với đúng tên của nó', () => {
    const missing = Object.entries(PAGE_ROUTES).filter(([file, name]) => {
      const source = readFileSync(path.join(SRC, 'app', file), 'utf8');
      return !source.includes(`recordPageView('${name}'`);
    });
    expect(missing).toEqual([]);
  });

  // Route handler của plugin Figma (2026-10-02-figma-plugin-sync): mỗi route.ts dưới app/api/plugin
  // truyền tên của nó cho pluginRoute(), và pluginRoute mới là chỗ gọi recordUsage -- nên khớp
  // chuỗi `pluginRoute('<tên>'` vừa chứng minh route có tên trong registry, vừa chứng minh nó ghi
  // usage, theo cả hai chiều.
  it('liệt kê đúng mọi route của plugin API', () => {
    const registered = findRouteFiles(path.join(SRC, 'app/api/plugin')).flatMap((file) =>
      matchAll(readFileSync(file, 'utf8'), /pluginRoute(?:<[^>]*>)?\(\s*'([a-z_]+)'/g),
    );
    expect(registered.length).toBeGreaterThan(0);
    expect([...PLUGIN_API_NAMES].sort()).toEqual([...registered].sort());
  });

  it('liệt kê đúng mọi route ghi thiết kế (designUploadRoute, hoặc withUsage trực tiếp cho route JSON)', () => {
    const registered = findRouteFiles(path.join(SRC, 'app/api/screens')).flatMap((file) =>
      matchAll(readFileSync(file, 'utf8'), /(?:designUploadRoute|withUsage)\(\s*'([A-Za-z]+)'/g),
    );
    expect(registered.length).toBeGreaterThan(0);
    expect([...WEB_UPLOAD_NAMES].sort()).toEqual([...registered].sort());
  });
});
