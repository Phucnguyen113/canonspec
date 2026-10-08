// Where a ref target opens inside the app. A path only (no origin, no base path): the app
// prefixes withBasePath, MCP prefixes origin + base path (item-url.ts's AppUrlBase). Same
// view-vs-curate rule as buildItemUrl: the viewer only shows what the export shows.
import type { SpecRefTarget } from './spec-graph';
import type { UiLocale } from './specbundle.schema';

export function refTargetPath(
  target: SpecRefTarget,
  opts: { projectId: string; locale: UiLocale; surface: 'curate' | 'view' },
): string {
  const project = `/${opts.locale}/projects/${encodeURIComponent(opts.projectId)}`;
  if (target.kind === 'flow') return `${project}/flows/${encodeURIComponent(target.id)}`;
  if (target.kind === 'actor') return `${project}/guide?actor=${encodeURIComponent(target.id)}`;
  if (target.kind === 'shared' || !target.screenId) return `${project}/shared-specs`;
  const screen = `${project}/screens/${encodeURIComponent(target.screenId)}`;
  const page = opts.surface === 'view' && target.exported ? 'view' : 'curate';
  if (target.kind === 'node') return `${screen}/${page}?item=${encodeURIComponent(target.id)}`;
  if (target.kind === 'design' && page === 'curate') return `${screen}/curate?design=${encodeURIComponent(target.id)}`;
  return `${screen}/${page}`;
}
