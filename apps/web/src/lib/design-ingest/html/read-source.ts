// Reads the stored file behind an HTML design back (MCP get_design_html, the web download). One
// upload can back several designs of a screen; they share `sourceHash`, and the same hash is what
// replace_design_html wants as expectedSourceHash.
import 'server-only';
import { readFile } from 'node:fs/promises';
import { prisma } from '@/lib/prisma';
import { designHtmlPath } from '@/lib/uploads-path';
import { IngestError } from '../errors';

export interface DesignHtmlSource {
  html: string;
  sourceHash: string;
  designs: { id: string; label: string }[];
}

const MISSING = 'The HTML file behind this design is missing on the server. Push the design again.';

export async function readDesignHtml(designId: string): Promise<DesignHtmlSource> {
  const design = await prisma.design.findUnique({ where: { id: designId }, select: { screenId: true, source: true, sourceHash: true } });
  if (!design) throw new IngestError('not_found', 'unknown design id');
  if (design.source !== 'html') throw new IngestError('not_html', `This design was not made from HTML (source: ${design.source}); there is no HTML to read.`);
  if (!design.sourceHash) throw new IngestError('source_missing', MISSING);

  let html: string;
  try {
    html = await readFile(designHtmlPath(design.screenId, design.sourceHash), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new IngestError('source_missing', MISSING);
    throw error;
  }

  const siblings = await prisma.design.findMany({
    where: { screenId: design.screenId, sourceHash: design.sourceHash },
    orderBy: { order: 'asc' },
    select: { id: true, label: true },
  });
  return { html, sourceHash: design.sourceHash, designs: siblings };
}
