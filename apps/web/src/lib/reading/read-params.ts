import type { ReadFilter } from '@canonspec/shared';

// The view page's deep link into Table: ?mode=table&filter=stale|notRewritten. Links from before
// Đọc was merged into Table say mode=read.
export function parseReadParams(sp: { mode?: string; filter?: string }): { initialMode?: 'table'; readFilter?: ReadFilter } {
  if (sp.mode !== 'table' && sp.mode !== 'read') return {};
  const readFilter = sp.filter === 'stale' || sp.filter === 'notRewritten' ? sp.filter : undefined;
  return { initialMode: 'table', ...(readFilter ? { readFilter } : {}) };
}
