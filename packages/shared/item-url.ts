// Links from an agent's answer back into the app (2026-09-28-spec-search-mcp). Pure: the env is
// read by apps/web/src/lib/app-url.ts and passed in, so every edge (base path, NEXTAUTH_URL's
// `/api/auth` suffix) is unit-testable here.
import { isExportedItem, type ExportInclusionInput } from './export-inclusion';
import type { AgentSpecItem } from './render-agent-spec';
import type { UiLocale } from './specbundle.schema';

// `view` only shows what the export shows; everything else is findable only on the authoring
// board. Linking an unexported item to `view` would open a screen that does not contain it.
export type ItemLinkTarget = 'view' | 'curate';

export interface AppUrlBase {
  origin: string;
  basePath: string;
}

const URL_LOCALES: readonly UiLocale[] = ['vi', 'en', 'ja'];

/**
 * Origin only: with a base path, NEXTAUTH_URL must end in `<basePath>/api/auth` (see
 * apps/web/.env.example), so its path is next-auth's mount point, not the app root. Throws rather
 * than returning a relative link -- a link that silently points nowhere is worse than a failed call.
 */
export function parseAppUrlBase(nextAuthUrl: string | undefined, basePath: string | undefined): AppUrlBase {
  if (!nextAuthUrl) throw new Error('NEXTAUTH_URL is not set -- cannot build links into the app');
  let origin: string;
  try {
    origin = new URL(nextAuthUrl).origin;
  } catch {
    throw new Error(`NEXTAUTH_URL is not a valid URL: ${nextAuthUrl}`);
  }
  const trimmed = (basePath ?? '').trim().replace(/\/+$/, '');
  return { origin, basePath: trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed };
}

// A spec language (ko, zh…) is not necessarily a UI locale; the route only exists for UI locales.
export function pickUrlLocale(language: string | undefined, fallback: UiLocale): UiLocale {
  return URL_LOCALES.find((locale) => locale === language) ?? fallback;
}

export function itemLinkTarget(input: ExportInclusionInput): ItemLinkTarget {
  return isExportedItem(input) ? 'view' : 'curate';
}

// buildAgentSpecInput only ever loads include=true items, hence the literal `include: true`.
export function agentSpecItemInclusion(item: AgentSpecItem): ExportInclusionInput {
  return {
    include: true,
    specScope: item.specScope ?? 'node',
    anchorStatus: item.anchorStatus,
    status: item.status,
    hasBbox: item.bbox != null,
    hasDesign: item.designId != null,
    hasSpec: item.spec != null,
  };
}

export interface ItemLink {
  projectId: string;
  screenId: string;
  nodeId: string;
  target: ItemLinkTarget;
  locale: UiLocale;
}

// Path only: the in-app copy-link buttons prefix location.origin + withBasePath, buildItemUrl
// prefixes the AppUrlBase read from env.
export function itemPath(link: ItemLink): string {
  return (
    `/${link.locale}/projects/${encodeURIComponent(link.projectId)}` +
    `/screens/${encodeURIComponent(link.screenId)}/${link.target}?item=${encodeURIComponent(link.nodeId)}`
  );
}

export function buildItemUrl(base: AppUrlBase, target: ItemLink): string {
  return buildAppUrl(base, itemPath(target));
}

export function buildAppUrl(base: AppUrlBase, path: string): string {
  return `${base.origin}${base.basePath}${path}`;
}

// Pages an agent opens for a person to review after a design push or a spec change
// (2026-11-18-open-review-page): the screen's board, optionally on one design, and a design's
// compare page (its default compares the approved, else previous, version with the newest).
function screenPathPrefix(link: { projectId: string; screenId: string; locale: UiLocale }): string {
  return `/${link.locale}/projects/${encodeURIComponent(link.projectId)}/screens/${encodeURIComponent(link.screenId)}`;
}

export function screenBoardPath(link: { projectId: string; screenId: string; locale: UiLocale; designId?: string }): string {
  const query = link.designId ? `?design=${encodeURIComponent(link.designId)}` : '';
  return `${screenPathPrefix(link)}/curate${query}`;
}

export function designComparePath(link: { projectId: string; screenId: string; designId: string; locale: UiLocale }): string {
  return `${screenPathPrefix(link)}/designs/${encodeURIComponent(link.designId)}/compare`;
}

// The selected item mirrored into the address bar (history.replaceState), so a URL copied by hand
// opens the same item. Takes and returns `location.search`; other params (?design=) survive.
export function withItemParam(search: string, nodeId: string | null): string {
  const params = new URLSearchParams(search);
  if (nodeId) params.set('item', nodeId);
  else params.delete('item');
  const next = params.toString();
  return next ? `?${next}` : '';
}
