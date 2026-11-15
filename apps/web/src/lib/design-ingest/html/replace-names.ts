// The names a replace summary lists (demoted and upgraded items), so the web answers need no second request.
import 'server-only';
import type { UiLocale } from '@screen-spec/shared';
import { prisma } from '@/lib/prisma';

export const UI_LOCALES: readonly UiLocale[] = ['vi', 'en', 'ja'];

export function pickUiLocale(requested: unknown): UiLocale {
  return UI_LOCALES.find((l) => l === requested) ?? 'en';
}

export async function reconcileItemNames(
  reconcile: { demoted: { nodeId: string }[]; upgraded: { nodeId: string }[] }[],
  locale: UiLocale,
): Promise<Record<string, string>> {
  const listedIds = reconcile.flatMap((r) => [...r.demoted.map((d) => d.nodeId), ...r.upgraded.map((u) => u.nodeId)]);
  const nodes = listedIds.length === 0 ? [] : await prisma.node.findMany({ where: { id: { in: listedIds } }, select: { id: true, itemName: true } });
  return Object.fromEntries(nodes.map((n) => [n.id, displayName(n.itemName, locale) ?? n.id]));
}

function displayName(itemName: unknown, locale: UiLocale): string | null {
  if (!itemName || typeof itemName !== 'object') return null;
  const map = itemName as Record<string, unknown>;
  const pick = [map[locale], ...Object.values(map)].find((v) => typeof v === 'string' && v.trim() !== '');
  return typeof pick === 'string' ? pick : null;
}
