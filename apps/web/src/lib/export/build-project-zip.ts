import {
  flowActorIds,
  flowPosition,
  flowStepKind,
  locText,
  refKey,
  summarizeExportCoverage,
  type ExportCoverage,
  type LocMap,
  type UiLocale,
} from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { changeRequestAnnotations } from '@/lib/change-request/read';
import { formatMessage } from '@/lib/format-message';
import { loadExportAcSection, type ExportAcLabels } from './acceptance-criteria';
import { customerRefLabel } from './customer-ref-label';
import { changeRequestBannerText } from './change-request-banner';
import { STEP_ACTORS_SELECT } from '@/lib/flow-dto';
import { toExportCoverageInput } from './export-inclusion-input';
import { buildExportHtml, customerRefs } from './build-html';
import { renderFlowHtml, specMarkdownToHtml, specMarkdownToText, type ExportFlowStep, type FlowPageLabels } from './render-flow-html';
import { renderIndexHtml, type IndexFlowRow, type IndexLabels, type IndexOverview, type IndexScreenRow, type IndexSkippedRow } from './render-index-html';
import type { ExportNav, ExportNavLink } from './render-html';
import { assignScreenSlugs, exportRefHref, rebaseExportHref, toFlowSlug } from './screen-slug';
import { createZipStream, type ZipEntry } from './zip-stream';

// Project-wide export: one ZIP holding index.html, screens/<slug>.html for every screen that can
// be built, and flows/<slug>.html for every business flow. The Prisma/disk half of the feature --
// the pure halves it composes are render-html.ts, render-index-html.ts, render-flow-html.ts,
// screen-slug.ts and zip-stream.ts.

export interface ExportableScreen {
  id: string;
  screenId: string;
  name: string;
  status: string;
  itemCount: number;
  slug: string;
  coverage: ExportCoverage;
}

export interface ExportOverviewSource {
  body: LocMap;
  actors: { id: string; name: LocMap; description: LocMap }[];
}

export interface ExportFlowStepSource {
  id: string;
  screenId: string | null;
  title: LocMap | null;
  targetLabel: string | null;
  /** In the overview's actor order. */
  actorIds: string[];
  note: LocMap;
  screen: { screenId: string; name: string } | null;
}

export interface ExportFlowSource {
  id: string;
  code: string;
  name: LocMap;
  purpose: LocMap;
  status: string;
  steps: ExportFlowStepSource[];
}

export interface ProjectExportPreflight {
  projectId: string;
  projectName: string;
  languages: string[];
  primaryLanguage: string;
  screens: ExportableScreen[];
  /** null when the project has no overview row. */
  overview: ExportOverviewSource | null;
  /** In the project's flow order, each with its steps in step order. */
  flows: ExportFlowSource[];
}

export interface ProjectExportLabels {
  index: IndexLabels;
  flow: FlowPageLabels;
  nav: {
    indexLabel: string;
    /** Carries {current} and {total} placeholders, e.g. 'Screen {current} / {total}'. */
    position: string;
    /** Heading of the "this screen is a step of" block. */
    inFlows: string;
    /** Carries {code} only (never the CR title): "This screen is being changed in {code} and ...". */
    changeRequestBanner: string;
  };
  acceptanceCriteria: ExportAcLabels;
}

/**
 * Reads what the bundle will contain without building any of it, so the route can answer
 * "nothing to export" or "no such project" before it commits to a 200 and starts streaming.
 * Returns null when the project does not exist.
 */
export async function preflightProjectExport(projectId: string): Promise<ProjectExportPreflight | null> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      name: true,
      languages: true,
      primaryLanguage: true,
      overview: {
        select: {
          body: true,
          actors: { orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true, name: true, description: true } },
        },
      },
      // Same tie-break as the app (moveFlow/moveFlowStep/moveActor), so duplicate orders read alike.
      flows: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          code: true,
          name: true,
          purpose: true,
          status: true,
          steps: {
            orderBy: [{ order: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              screenId: true,
              title: true,
              targetLabel: true,
              actors: STEP_ACTORS_SELECT,
              note: true,
              screen: { select: { screenId: true, name: true } },
            },
          },
        },
      },
      // Same order as the project's screen list, so the bundle's index and the app agree, and
      // prev/next below walks screens in the order an author already knows.
      screens: {
        orderBy: { screenId: 'asc' },
        select: {
          id: true,
          screenId: true,
          name: true,
          status: true,
          // Both halves of what a reader sees, because buildBundle now emits two lists.
          // Filtered no further than `include` here -- the two scope-specific predicates are
          // applied together below, so they stay visibly parallel to build-bundle.ts's pair.
          nodes: {
            where: { include: true },
            select: {
              include: true,
              bbox: true,
              designId: true,
              anchorStatus: true,
              anchorConfirmedVia: true,
              specScope: true,
              status: true,
              itemName: true,
              spec: { select: { nodeId: true, logic: true } },
            },
          },
        },
      },
    },
  });

  if (!project) return null;

  const exportable: Array<Omit<ExportableScreen, 'slug'>> = [];

  // Every screen is exported, design or not: a screen with no design yet still carries its
  // business logic, and buildBundle builds it with `designs: []`.
  for (const screen of project.screens) {
    // Mirrors build-bundle.ts's own filters -- BOTH of them -- via the single shared rule in
    // packages/shared/export-inclusion.ts. The count printed in index.html has to be what the
    // reader actually sees inside the screen file, and since business-logic items started
    // reaching the viewer through SpecBundle.logic, counting only anchored items would print
    // "0 items" next to a file containing a screen's whole set of rules.
    const coverage = summarizeExportCoverage(
      screen.nodes.map((node) => toExportCoverageInput(node, project.primaryLanguage)),
    );
    exportable.push({
      id: screen.id,
      screenId: screen.screenId,
      name: screen.name,
      status: screen.status,
      itemCount: coverage.exported,
      coverage,
    });
  }

  const asLoc = (value: unknown): LocMap => (value ?? {}) as LocMap;
  return {
    projectId,
    projectName: project.name,
    languages: project.languages,
    primaryLanguage: project.primaryLanguage,
    screens: assignScreenSlugs(exportable),
    overview: project.overview
      ? {
          body: asLoc(project.overview.body),
          actors: project.overview.actors.map((a) => ({ id: a.id, name: asLoc(a.name), description: asLoc(a.description) })),
        }
      : null,
    flows: project.flows.map((f) => ({
      id: f.id,
      code: f.code,
      name: asLoc(f.name),
      purpose: asLoc(f.purpose),
      status: f.status,
      steps: f.steps.map((st) => ({
        id: st.id,
        screenId: st.screenId,
        // Prisma reads a JSON null back as null; flowStepKind keys "external" off title != null.
        title: st.title == null ? null : asLoc(st.title),
        targetLabel: st.targetLabel,
        actorIds: st.actors.map((a) => a.actorId),
        note: asLoc(st.note),
        screen: st.screen,
      })),
    })),
  };
}

function navFor(screens: ExportableScreen[], index: number, labels: ProjectExportLabels, flows: ExportNavLink[]): ExportNav {
  const prev = screens[index - 1];
  const next = screens[index + 1];
  return {
    indexHref: '../index.html',
    indexLabel: labels.nav.indexLabel,
    position: formatMessage(labels.nav.position, { current: index + 1, total: screens.length }),
    prev: prev ? { href: `./${prev.slug}.html`, label: prev.name } : undefined,
    next: next ? { href: `./${next.slug}.html`, label: next.name } : undefined,
    ...(flows.length > 0 ? { flows, flowsLabel: labels.nav.inFlows } : {}),
  };
}

/** Reads the project's Loc content in the export's language: the requested one when the project
 * writes in it and this text has it, the primary language otherwise -- build-bundle.ts's rule,
 * applied per text so one untranslated note does not come out blank. */
function contentReader(preflight: ProjectExportPreflight, lang: string) {
  const language = preflight.languages.includes(lang) ? lang : preflight.primaryLanguage;
  return { language, text: (loc: LocMap | null): string => (loc ? (locText(loc, language) ?? locText(loc, preflight.primaryLanguage) ?? '') : '') };
}

/** "Thuộc luồng" for one screen: every flow that has it as a screen step (its first occurrence),
 * with where it sits in that flow. */
function flowLinksFor(screenId: string, flows: ExportFlowSource[], flowSlugById: ReadonlyMap<string, string>, name: (f: ExportFlowSource) => string): ExportNavLink[] {
  const links: ExportNavLink[] = [];
  for (const flow of flows) {
    const pos = flowPosition(flow.steps, screenId);
    if (!pos) continue;
    links.push({ href: `../flows/${flowSlugById.get(flow.id)}.html`, label: `${flow.code} ${name(flow)} — ${pos.index + 1}/${pos.total}` });
  }
  return links;
}

export function buildProjectZipStream(
  preflight: ProjectExportPreflight,
  lang: UiLocale,
  labels: ProjectExportLabels,
  exportedAt: string,
  // `reading`: every screen with a source layer is exported for dev/QA (see buildExportHtml).
  options: { reading?: boolean } = {},
): ReadableStream<Uint8Array> {
  return createZipStream(async function* (): AsyncIterable<ZipEntry> {
    // One graph for the whole bundle -- building it per screen would re-read the project N times.
    const slugByScreenId = new Map(preflight.screens.map((s) => [s.id, s.slug]));
    // FL-xx codes are unique per project, but they are still strings from the database: the same
    // collision guard as screens keeps two entries from ever landing on one file name.
    const flowSlugById = new Map(
      assignScreenSlugs(preflight.flows.map((f) => ({ id: f.id, screenId: toFlowSlug(f.code) }))).map((f) => [f.id, f.slug]),
    );
    const refs = await customerRefs(preflight.projectId, (target) => exportRefHref(slugByScreenId, target, flowSlugById));
    const { language, text } = contentReader(preflight, lang);
    const flowName = (f: ExportFlowSource) => text(f.name);
    // One query for every screen held by an open CR; a `planned` one is skipped by the banner helper.
    const heldByCr = await changeRequestAnnotations(prisma, 'screen', preflight.screens.map((s) => s.id));
    const exported: IndexScreenRow[] = [];
    const skipped: IndexSkippedRow[] = [];
    // Screens whose file is actually in the archive -- what flow pages and the index may link to.
    const builtSlugById = new Map<string, string>();

    for (const [index, screen] of preflight.screens.entries()) {
      try {
        const nav = navFor(preflight.screens, index, labels, flowLinksFor(screen.id, preflight.flows, flowSlugById, flowName));
        const held = heldByCr.get(screen.id);
        const banner = changeRequestBannerText(held, labels.nav.changeRequestBanner);
        const acceptanceCriteria = await loadExportAcSection(screen.id, refs, language, labels.acceptanceCriteria);
        const { html } = await buildExportHtml(screen.id, lang, nav, refs, {
          ...(banner ? { changeRequestBanner: banner } : {}),
          ...(acceptanceCriteria ? { acceptanceCriteria } : {}),
        }, { reading: options.reading });
        yield { name: `screens/${screen.slug}.html`, content: html };
        builtSlugById.set(screen.id, screen.slug);
        exported.push({
          slug: screen.slug,
          screenId: screen.screenId,
          name: screen.name,
          status: screen.status,
          itemCount: screen.itemCount,
          ...(banner && held ? { changeRequest: held.code } : {}),
        });
      } catch (err) {
        // One screen failing (a design PNG missing from disk while the row still exists in
        // Postgres, say) must not cost the reader the other twenty-nine. Logged here with the
        // real error; the bundle reports it as a skip.
        console.error(`[export/project] failed to build screen ${screen.screenId} (${screen.id}):`, err);
        skipped.push({ screenId: screen.screenId, name: screen.name, reason: 'build-failed' });
      }
    }

    // Flow pages and the index come after the screens, so they link only to screen files that
    // actually made it into the archive.
    const labelFor = customerRefLabel(refs.graph, language);
    const markdownFrom = (from: 'flows' | 'root') => (loc: LocMap | null) =>
      specMarkdownToHtml(
        text(loc),
        (kind, id) => {
          const target = refs.graph.describe(refKey(kind, id), language);
          const href = target ? exportRefHref(builtSlugById, target, flowSlugById) : undefined;
          return href ? rebaseExportHref(href, from) : undefined;
        },
        labelFor,
      );
    const flowMarkdown = markdownFrom('flows');
    const actorName = new Map((preflight.overview?.actors ?? []).map((a) => [a.id, text(a.name)]));

    for (const flow of preflight.flows) {
      const steps: ExportFlowStep[] = flow.steps.map((step, i) => {
        const kind = flowStepKind(step);
        const screenSlug = kind === 'screen' && step.screenId ? builtSlugById.get(step.screenId) : undefined;
        return {
          n: i + 1,
          kind,
          // Every user of the step, comma-joined; null when it names none.
          actor: step.actorIds.map((id) => actorName.get(id) ?? '').filter(Boolean).join(', ') || null,
          screenHref: screenSlug ? `../screens/${screenSlug}.html` : null,
          screenLabel: kind === 'screen' && step.screen ? `${step.screen.screenId} ${step.screen.name}` : null,
          // The title is spec Markdown with @ refs like any note: flatten it the customer-safe way
          // (shared refs read CUSTOMER_SHARED_REF_LABEL, markup dropped) rather than print it raw.
          title: kind === 'external' ? specMarkdownToText(text(step.title), labelFor) : null,
          targetLabel: kind === 'broken' ? step.targetLabel : null,
          noteHtml: flowMarkdown(step.note),
        };
      });
      yield {
        name: `flows/${flowSlugById.get(flow.id)}.html`,
        content: renderFlowHtml({
          code: flow.code,
          name: text(flow.name),
          purposeHtml: flowMarkdown(flow.purpose),
          status: flow.status,
          steps,
          lang: language,
          labels: labels.flow,
        }),
      };
    }

    const rootMarkdown = markdownFrom('root');
    const overview: IndexOverview | null = preflight.overview
      ? {
          bodyHtml: rootMarkdown(preflight.overview.body),
          actors: preflight.overview.actors.map((a) => ({ name: text(a.name), descriptionHtml: rootMarkdown(a.description) })),
        }
      : null;
    const flowRows: IndexFlowRow[] = preflight.flows.map((flow) => ({
      slug: flowSlugById.get(flow.id)!,
      code: flow.code,
      name: text(flow.name),
      // One line of plain text in a table cell: refs keep their customer label, markup goes.
      purpose: specMarkdownToText(text(flow.purpose), labelFor),
      actors: flowActorIds(flow.steps).map((id) => actorName.get(id) ?? '').filter(Boolean),
      status: flow.status,
    }));

    // Last on purpose: only now is it known which screens actually made it, so the index can
    // list the runtime failures above alongside the ones pre-flight already knew about. Entry
    // order inside a zip does not affect how a reader opens it (proven in zip-stream.test.ts).
    //
    // Known gap, accepted: a screen that fails here leaves its neighbours' prev/next pointing
    // at a file that is not in the bundle. Closing that would mean buffering every screen
    // before writing any, which is exactly what streaming exists to avoid -- and the index
    // does tell the reader which screens are missing and why.
    yield {
      name: 'index.html',
      content: renderIndexHtml({
        projectName: preflight.projectName,
        exportedAt,
        lang,
        screens: exported,
        skipped,
        overview,
        flows: flowRows,
        labels: labels.index,
      }),
    };
  });
}
