import type { Metadata } from 'next';
import { resolveForAuthoring, type LocMap } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { SITE_DESCRIPTION, SITE_TITLE } from '@/lib/site-metadata';

// What a Slack/Facebook/... unfurler sees for a screen URL: proxy.ts rewrites a session-less
// preview bot here. Deliberately NOT behind requireProjectPage -- the crawler has no session.
// docs/adr/0003-link-preview-lo-ten-screen-va-item.md is the decision this page implements:
// it may reveal the screen name and the item's badge + name, and NOTHING else -- no project
// name, no design image, no spec content. Anyone who can reach it (a spoofed User-Agent, or
// this path typed directly) learns exactly that much, which is what the ADR accepted.
//
// Ids that do not exist, or do not belong together, fall back to the generic card: the same
// answer either way, so the page is no oracle for which ids are real.

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string }>;
  searchParams: Promise<{ item?: string | string[] }>;
};

async function previewTitle({ params, searchParams }: Props): Promise<string | null> {
  const { locale, projectId, screenId } = await params;
  const { item } = await searchParams;

  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    select: { name: true, projectId: true, project: { select: { primaryLanguage: true } } },
  });
  if (!screen || screen.projectId !== projectId) return null;

  if (typeof item !== 'string') return screen.name;
  const node = await prisma.node.findUnique({ where: { id: item }, select: { screenId: true, badgeNumber: true, externalKey: true, itemName: true } });
  // An item that is not on this screen is ignored rather than failing the whole card.
  if (!node || node.screenId !== screenId) return screen.name;

  const name = resolveForAuthoring(node.itemName as LocMap, locale, screen.project.primaryLanguage);
  const code = node.externalKey || `#${node.badgeNumber}`;
  const label = name.kind === 'empty' ? code : `${code} ${name.text}`;
  return `${screen.name} › ${label}`;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const title = await previewTitle(props);
  const robots = { index: false, follow: false };
  // Returning only `robots` keeps the layout's generic title/openGraph untouched.
  if (!title) return { robots };
  // A page-level `openGraph` drops the image the [locale]/opengraph-image.tsx file convention
  // would add (verified: og:image vanished), so name it here. Relative to the layout's
  // metadataBase, which already carries the base path.
  const { locale } = await props.params;
  const image = { url: `${locale}/opengraph-image`, width: 1200, height: 630, alt: SITE_TITLE };
  return {
    robots,
    title,
    openGraph: { type: 'website', siteName: SITE_TITLE, title, description: SITE_DESCRIPTION, images: [image] },
    twitter: { card: 'summary_large_image', title, description: SITE_DESCRIPTION, images: [image] },
  };
}

export default function LinkPreviewPage() {
  return null;
}
