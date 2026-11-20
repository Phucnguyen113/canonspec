import { exportAcLabels } from '@/lib/export/acceptance-criteria';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { UiLocale } from '@canonspec/shared';
import { routing } from '@/i18n/routing';
import { getOptionalSession } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError } from '@/lib/project-access';
import { buildProjectZipStream, preflightProjectExport, type ProjectExportLabels } from '@/lib/export/build-project-zip';
import { toScreenSlug } from '@/lib/export/screen-slug';

async function loadLabels(locale: UiLocale): Promise<ProjectExportLabels> {
  // The generated files carry their own copy of these strings, so they are read here (where the
  // request locale is known) rather than inside the pure renderers, which cannot reach next-intl.
  const index = await getTranslations({ locale, namespace: 'ExportIndex' });
  const nav = await getTranslations({ locale, namespace: 'ExportNav' });
  return {
    index: {
      heading: index('heading'),
      exportedAt: index('exportedAt'),
      screenCount: index('screenCount'),
      colScreenId: index('colScreenId'),
      colName: index('colName'),
      colStatus: index('colStatus'),
      colItems: index('colItems'),
      skippedHeading: index('skippedHeading'),
      skippedBuildFailed: index('skippedBuildFailed'),
      emptyState: index('emptyState'),
      offlineNote: index('offlineNote'),
      overview: index('overview'),
      actors: index('actors'),
      flows: index('flows'),
      flowColCode: index('flowColCode'),
      flowColName: index('flowColName'),
      flowColPurpose: index('flowColPurpose'),
      flowColActors: index('flowColActors'),
      flowColStatus: index('flowColStatus'),
    },
    flow: {
      // Raw: the {n} placeholder is filled per step by the renderer.
      stepN: index.raw('stepN'),
      external: index('external'),
      broken: index('broken'),
      backToIndex: index('backToIndex'),
      purpose: index('flowColPurpose'),
    },
    nav: { indexLabel: nav('indexLabel'), position: nav.raw('position'), inFlows: nav('inFlows'), changeRequestBanner: nav.raw('changeRequestBanner') },
    acceptanceCriteria: exportAcLabels(nav),
  };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string; projectId: string }> },
) {
  // Before anything else: this streams every screen's spec (NDA content) as a file.
  const user = await getOptionalSession();
  if (!user) {
    return new Response('Unauthorized', { status: 401 });
  }

  const { locale, projectId } = await params;
  try {
    await authorizeFor(user, { projectId });
  } catch (error) {
    // An id the caller may not see answers exactly like an id that does not exist.
    if (error instanceof ProjectNotFoundError) return new Response('Not found', { status: 404 });
    throw error;
  }

  // Route Handlers don't participate in the [locale] segment's layout.tsx, so its
  // hasLocale/notFound guard never runs here -- `locale` reaches this file unvalidated and
  // selects the chrome strings below. It is the APP's locale, which is a different question
  // from which language the spec content is exported in: buildBundle answers that against the
  // project's own languages, falling back to its primary.
  if (!hasLocale(routing.locales, locale)) {
    return new Response('Not found', { status: 404 });
  }

  let preflight;
  let labels;
  try {
    // Everything foreseeable is decided here, before a single byte goes out: once the stream
    // starts, the 200 is already sent and a failure can only reach the client as a truncated
    // archive their unzip tool rejects.
    [preflight, labels] = await Promise.all([preflightProjectExport(projectId), loadLabels(locale)]);
  } catch (err) {
    // Not err.message -- it can carry a connection string or a filesystem path.
    console.error(`[export/project] pre-flight failed for project ${projectId}:`, err);
    return new Response('Failed to prepare export', { status: 500 });
  }

  if (!preflight) {
    return new Response('Not found', { status: 404 });
  }
  if (preflight.screens.length === 0) {
    // An archive holding nothing but an index of failures is worse than a clear refusal; the
    // export page shows the same state with links to fix it.
    return new Response('No exportable screen', { status: 400 });
  }

  const exportedAt = new Date().toISOString().slice(0, 10);
  // Slugged, never interpolated raw: the project name is user input, and a quote or newline in
  // it would break out of the header value.
  const filename = `${toScreenSlug(preflight.projectName)}-spec-${exportedAt}.zip`;

  return new Response(buildProjectZipStream(preflight, locale, labels, exportedAt), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      // The archive is built per request and reflects the spec at this moment.
      'Cache-Control': 'no-store',
    },
  });
}
