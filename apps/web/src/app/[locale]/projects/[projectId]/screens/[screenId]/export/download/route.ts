import { exportAcLabels, loadExportAcSection } from '@/lib/export/acceptance-criteria';
import { hasLocale } from 'next-intl';
import { routing } from '@/i18n/routing';
import { getOptionalSession } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { getTranslations } from 'next-intl/server';
import { prisma } from '@/lib/prisma';
import { buildExportHtml, customerRefs } from '@/lib/export/build-html';
import { screenChangeRequestBanner } from '@/lib/export/change-request-banner';
import { screenExportFilename } from '@/lib/export/screen-slug';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ locale: string; projectId: string; screenId: string }> },
) {
  // Before anything else: this streams a whole screen's spec (NDA content) as a file.
  const user = await getOptionalSession();
  if (!user) {
    return new Response('Unauthorized', { status: 401 });
  }

  const { locale, projectId, screenId } = await params;
  try {
    await authorizeFor(user, { screenId });
  } catch (error) {
    // An id the caller may not see answers exactly like an id that does not exist.
    if (error instanceof ProjectNotFoundError) return new Response('Not found', { status: 404 });
    throw error;
  }

  // Route Handlers don't participate in the [locale] segment's layout.tsx, so its
  // hasLocale/notFound guard never runs here -- unlike every page under this same path,
  // `locale` reaches this file unvalidated. Without this check it flows straight into
  // SpecBundle.lang and gets interpolated into the exported HTML's <html lang="..."> attribute
  // (render-html.ts), which would let an arbitrary path segment break out of that attribute.
  if (!hasLocale(routing.locales, locale)) {
    return new Response('Not found', { status: 404 });
  }

  const screen = await prisma.screen.findUnique({ where: { id: screenId }, select: { id: true, projectId: true, screenId: true } });
  if (!screen || screen.projectId !== projectId) {
    return new Response('Not found', { status: 404 });
  }

  try {
    const refs = await customerRefs(projectId, () => undefined);
    const nav = await getTranslations({ locale, namespace: 'ExportNav' });
    const banner = await screenChangeRequestBanner(screenId, nav.raw('changeRequestBanner'));
    const acceptanceCriteria = await loadExportAcSection(screenId, refs, locale, exportAcLabels(nav));
    const reading = new URL(request.url).searchParams.get('reading') === '1';
    const extras = {
      ...(banner ? { changeRequestBanner: banner } : {}),
      ...(acceptanceCriteria ? { acceptanceCriteria } : {}),
    };
    const { html } = await buildExportHtml(screenId, locale, undefined, refs, extras, { reading });
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="${screenExportFilename(screen.screenId, { devQa: reading })}"`,
      },
    });
  } catch (err) {
    // Not err.message -- it can carry a raw filesystem path (e.g. ENOENT on a missing design
    // PNG under the deploy's cwd). Log the real error server-side, tell the caller nothing
    // more specific than "it failed".
    console.error(`[export/download] failed to build export for screen ${screenId}:`, err);
    return new Response('Failed to build export', { status: 400 });
  }
}
