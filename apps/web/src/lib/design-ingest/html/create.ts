// Designs from an uploaded HTML file (spec §3, §5, §6): one design per chosen [data-design]
// section, or one for the whole page. All or nothing: any refusal (scan, renderer, screenshot
// check, transaction) leaves no Design row and no new file behind.
//
//   width -> target pre-check -> analyzeHtml (layers 0-1) -> sections -> render (layers 2-5)
//   -> candidates + PNG re-encode -> write HTML (once per content) + PNGs -> one transaction
//
// The web routes and the MCP tool both call this; they know who is asking, so they log refusals
// (logHtmlRejection, ./audit.ts).
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import sharp, { type OutputInfo } from 'sharp';
import { extractHtmlCandidates, HTML_MAX_CANDIDATES, type ExtractedNode } from '@screen-spec/shared';
import { Prisma } from '@/generated/prisma/client';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { settleRevisionImages, stageRevisionImage, type RecordedRevision } from '@/lib/design-history/record';
import { publishScreenEvent } from '@/lib/realtime/publish';
import type { ActorRef } from '@/lib/realtime/protocol';
import { designHtmlPath, designImagePath } from '@/lib/uploads';
import { IngestError } from '../errors';
import {
  CODE_TAKEN,
  insertDesignWithPool,
  nextDesignOrder,
  prepareScreenInTx,
  resolveTarget,
  writeFilesThenTransact,
  type CreateDesignTarget,
} from '../persist';
import { autoAnchorInTx, type AutoAnchorResult } from './auto-anchor';
import { htmlDesignConfig } from './config';
import { capLabel, HTML_DEVICE_SCALE, HTML_MAX_WARNINGS, HTML_WIDTH_MAX, HTML_WIDTH_MIN } from './limits';
import { renderHtmlSections, type RenderedSection, type RenderSectionRequest } from './render';
import { analyzeHtml, type HtmlAnalysis, type HtmlViolation } from './scan';

export interface CreateHtmlDesignsInput {
  /** Who is uploading; attributed on the realtime events. */
  actor: ActorRef;
  target: CreateDesignTarget;
  /** The uploaded file, as uploaded: its sha256 names the stored copy. */
  html: Buffer;
  fileName: string | null;
  /** Viewport width (CSS px) for sections without their own data-width. */
  width: number;
  /** analyzeHtml's section indexes; null = all. In whole-page mode the page is index 0. */
  sectionIndexes: number[] | null;
  /** Called once the file passed the static scan and its sections are known, before anything is
   * rendered: the web route charges the render rate limit here, so a refused file costs no render.
   * Throwing refuses the upload. */
  beforeRender?: () => void;
}

export interface CreateHtmlDesignsResult {
  screenId: string;
  designs: { id: string; label: string; width: number; height: number; candidateCount: number }[];
  warnings: string[];
  /** Spec items anchored (suggested) from data-spec-id, and why others were not. */
  anchoring: AutoAnchorResult;
  /** Fingerprint of the screen after the upload (recorded); null if it cannot be built. */
  newFingerprint: string | null;
}

/** Whole page, no <title>, no usable file name. */
export const HTML_DESIGN_FALLBACK_LABEL = 'HTML design';
/** How far (device px, per side) a screenshot may be from its box × HTML_DEVICE_SCALE: Chromium
 * rounds a fractional clip. */
const PNG_SIZE_TOLERANCE = 2;

const REJECTED = 'The file was rejected (see details). Fix it and upload again.';

export async function createDesignsFromHtml(
  input: CreateHtmlDesignsInput,
  deps: { render?: typeof renderHtmlSections } = {},
): Promise<CreateHtmlDesignsResult> {
  const { target } = input;
  assertHtmlWidth(input.width);
  // Refuses an approved screen before any render; the transaction checks again.
  const { screenId } = await resolveTarget(target);
  const { designs, warnings, sourceHash } = await renderHtmlForScreen({ ...input, screenId }, deps);

  let anchoring: AutoAnchorResult = { anchored: [], skipped: [] };
  let newFingerprint: string | null = null;
  const revisionImages = designs.map((d) => stageRevisionImage(screenId, d.png));
  const revisions: (RecordedRevision | null)[] = [];
  try {
    await writeFilesThenTransact(
      [
        { path: designHtmlPath(screenId, sourceHash), data: input.html, shared: true },
        ...designs.map((d) => ({ path: designImagePath(screenId, d.id), data: d.png })),
        ...revisionImages,
      ],
      async (tx) => {
        const { projectId } = await prepareScreenInTx(tx, target, screenId, input.actor);
        const first = await nextDesignOrder(tx, screenId);
        const snapshotIds: (string | null)[] = [];
        for (const [at, d] of designs.entries()) {
          const inserted = await insertDesignWithPool(tx, {
            designId: d.id,
            screenId,
            label: d.label,
            order: first + at,
            source: 'html',
            sourceHash,
            figma: null,
            width: d.width,
            height: d.height,
            candidates: d.candidates,
            revision: { image: revisionImages[at], via: input.actor.via, actorId: input.actor.userId, sectionLabel: d.sectionLabel, renderWidth: d.renderWidth },
          });
          snapshotIds.push(inserted.snapshotId);
          revisions.push(inserted.revision);
        }
        // Only the created sections' ids: an id living only in an unchosen section is not asked for.
        const requestedIds = [...new Set(designs.flatMap((d) => [...d.requestedIds]))];
        anchoring = await autoAnchorInTx(
          tx,
          screenId,
          designs.map((d, at) => ({
            designId: d.id,
            snapshotId: snapshotIds[at]!,
            candidateIds: d.candidates.map((c) => c.figmaNodeId),
          })),
          requestedIds,
        );
        // Last in the transaction: listeners hear of the designs only if they commit.
        await publishScreenEvent(tx, { projectId, screenId, kind: 'design.changed', actor: input.actor });
        if (anchoring.anchored.length > 0) {
          await publishScreenEvent(tx, { projectId, screenId, kind: 'nodes.bulk', actor: input.actor });
        }
        newFingerprint = await screenFingerprint(screenId, tx, { record: true });
      },
    );
    await settleRevisionImages(revisionImages, revisions);
  } catch (err) {
    // HTML designs have no uniqueness constraint of their own, so a P2002 is the new screen's code.
    if (target.kind === 'new' && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new IngestError('screen_code_taken', CODE_TAKEN);
    }
    throw err;
  }

  return {
    screenId,
    designs: designs.map((d) => ({ id: d.id, label: d.label, width: d.width, height: d.height, candidateCount: d.candidates.length })),
    warnings,
    anchoring,
    newFingerprint,
  };
}

export type OkAnalysis = Extract<HtmlAnalysis, { ok: true }>;

/** The width check every HTML entry point runs first, before touching the database. */
export function assertHtmlWidth(width: number): void {
  if (!Number.isInteger(width) || width < HTML_WIDTH_MIN || width > HTML_WIDTH_MAX) {
    throw invalid(`The width must be a whole number of CSS px between ${HTML_WIDTH_MIN} and ${HTML_WIDTH_MAX}.`);
  }
}

/** Shared by create, replace and preview: static scan -> sections -> render -> candidates and
 * re-encoded PNGs, in section order. Writes nothing. `beforeRender` gets the (capped) labels of
 * the sections about to be rendered; throwing from it refuses the file before any render. */
export async function renderHtmlForScreen(
  input: {
    screenId: string;
    html: Buffer;
    fileName: string | null;
    width: number;
    sectionIndexes: number[] | null;
    beforeRender?: (labels: string[]) => void;
  },
  deps: { render?: typeof renderHtmlSections } = {},
): Promise<{ analysis: OkAnalysis; designs: PreparedDesign[]; warnings: string[]; sourceHash: string }> {
  const render = deps.render ?? renderHtmlSections;
  assertHtmlWidth(input.width);
  const { allowedHosts } = htmlDesignConfig();
  const analysis = analyzeHtml(input.html, { allowedHosts });
  if (!analysis.ok) throw new IngestError('html_rejected', REJECTED, analysis.violations.map(violationText));
  const requests = sectionRequests(analysis, input);
  input.beforeRender?.(requests.map((r) => capLabel(r.label)));

  // Warnings from the renderer (an allowlisted resource that could not be loaded) count only
  // while the render runs; a late one would describe a pass that is already over.
  const renderWarnings: string[] = [];
  let rendering = true;
  let rendered: RenderedSection[];
  try {
    rendered = await render(analysis.html, requests, {
      allowedHosts,
      onWarning: (message) => {
        if (rendering && renderWarnings.length < HTML_MAX_WARNINGS && !renderWarnings.includes(message)) renderWarnings.push(message);
      },
    });
  } finally {
    rendering = false;
  }
  if (rendered.length !== requests.length) {
    throw new IngestError('renderer_unavailable', 'The design renderer returned an unexpected result. Try again later.', [
      `asked for ${requests.length} sections, got ${rendered.length}`,
    ]);
  }

  const warnings = [...analysis.warnings, ...renderWarnings];
  const designs: PreparedDesign[] = [];
  // One at a time: each decode holds a full-size bitmap.
  for (const [at, section] of rendered.entries()) {
    // The renderer checked the exact label; what is stored and shown is capped.
    const prepared = await prepareSection(section, requests[at]);
    designs.push(prepared);
    warnings.push(...prepared.warnings);
  }
  const sourceHash = createHash('sha256').update(input.html).digest('hex');
  return { analysis, designs, warnings, sourceHash };
}

/** The sections to render, in file order, with their exact labels (the renderer's live check
 * compares them to the page). A blank data-design label is already `Design n` (n = the section's
 * position in the file, as analyzeHtml and the renderer's live check both name it). */
function sectionRequests(analysis: OkAnalysis, input: { fileName: string | null; width: number; sectionIndexes: number[] | null }): RenderSectionRequest[] {
  const { sections } = analysis;
  let chosen = sections;
  if (input.sectionIndexes !== null) {
    const wanted = new Set(input.sectionIndexes);
    const known = new Set(sections.map((s) => s.index));
    const unknown = [...wanted].filter((index) => !known.has(index));
    if (wanted.size === 0) throw invalid('Choose at least one section to create.');
    if (unknown.length > 0) {
      throw invalid(`The file has no section ${unknown.join(', ')}; it has ${sections.length} (numbered from 0).`);
    }
    chosen = sections.filter((s) => wanted.has(s.index));
  }
  return chosen.map((s) => ({
    index: analysis.wholePage ? null : s.index,
    label: analysis.wholePage ? wholePageLabel(analysis.title, input.fileName) : analysis.renderLabels[sections.indexOf(s)],
    width: s.width ?? input.width,
  }));
}

/** <title>, else the file name without its extension, else HTML_DESIGN_FALLBACK_LABEL. */
export function wholePageLabel(title: string | null, fileName: string | null): string {
  const base = (fileName ?? '').split(/[\\/]/).pop() ?? '';
  const stem = base.replace(/\.[^.]*$/, '').trim();
  return capLabel(title?.trim() || stem || HTML_DESIGN_FALLBACK_LABEL);
}

export interface PreparedDesign {
  id: string;
  /** The stored label: sectionLabel capped. */
  label: string;
  /** The exact label the renderer checked the section by (recorded on the design's revision). */
  sectionLabel: string;
  /** Viewport width (CSS px) the section was rendered at. */
  renderWidth: number;
  png: Buffer;
  width: number;
  height: number;
  candidates: ExtractedNode[];
  /** data-spec-id values the section asked for: its html:node: candidates plus the dropped ones. */
  requestedIds: Set<string>;
  warnings: string[];
}

async function prepareSection(section: RenderedSection, request: RenderSectionRequest): Promise<PreparedDesign> {
  const label = capLabel(request.label);
  const { candidates, truncated, unknownSpecTypes, duplicateSpecIds, droppedSpecIds } = extractHtmlCandidates(section.elements, section.rect);
  const { png, width, height } = await reencode(section, label);
  const warnings: string[] = [];
  if (candidates.length === 0) warnings.push(`"${label}": no suggestions found — anchor by dragging a box on the design.`);
  if (truncated) warnings.push(`"${label}": only the first ${HTML_MAX_CANDIDATES} suggestions (in reading order) were kept.`);
  if (unknownSpecTypes.length > 0) {
    const types = unknownSpecTypes.slice(0, 10).map((t) => `"${t.slice(0, 50)}"`).join(', ');
    warnings.push(`"${label}": unknown data-spec-type ${types}; the type was inferred from the element instead.`);
  }
  const specIdText = (id: string) => `"${id.slice(0, 50)}"`;
  for (const id of duplicateSpecIds) {
    warnings.push(`Section "${label}": data-spec-id ${specIdText(id)} appears more than once after scripts ran; the first is used.`);
  }
  // A dropped id can also be kept (hidden first occurrence, visible later) and can repeat: warn
  // only for ids with no candidate, once each.
  const kept = new Set(candidates.map((c) => c.figmaNodeId));
  const warned = new Set<string>();
  for (const { specId, reason } of droppedSpecIds) {
    if (kept.has(`html:node:${specId}`) || warned.has(specId)) continue;
    warned.add(specId);
    warnings.push(`Section "${label}": data-spec-id ${specIdText(specId)} was not extracted (${reason}).`);
  }
  const requestedIds = new Set(droppedSpecIds.map((d) => d.specId));
  for (const c of candidates) if (c.figmaNodeId.startsWith('html:node:')) requestedIds.add(c.figmaNodeId.slice('html:node:'.length));
  return { id: randomUUID(), label, sectionLabel: request.label, renderWidth: request.width, png, width, height, candidates, requestedIds, warnings };
}

/** Decodes Chromium's PNG and encodes it again, so what is stored is sharp's output, and checks
 * that it is the section's box at HTML_DEVICE_SCALE. Design.width/height are its real size. */
async function reencode(section: RenderedSection, label: string): Promise<{ png: Buffer; width: number; height: number }> {
  let encoded: { data: Buffer; info: OutputInfo };
  try {
    encoded = await sharp(section.png).png().toBuffer({ resolveWithObject: true });
  } catch {
    throw new IngestError('html_rejected', REJECTED, [`the screenshot of "${label}" is not a valid image`]);
  }
  const { width, height } = encoded.info;
  const expected = { width: section.rect.w * HTML_DEVICE_SCALE, height: section.rect.h * HTML_DEVICE_SCALE };
  if (Math.abs(width - expected.width) > PNG_SIZE_TOLERANCE || Math.abs(height - expected.height) > PNG_SIZE_TOLERANCE) {
    throw new IngestError('html_rejected', REJECTED, [
      `the screenshot of "${label}" is ${width}×${height} px, its box is ${Math.round(expected.width)}×${Math.round(expected.height)} px`,
    ]);
  }
  return { png: encoded.data, width, height };
}

function violationText(v: HtmlViolation): string {
  return v.line === null ? v.detail : `line ${v.line}: ${v.detail}`;
}

function invalid(reason: string): IngestError {
  return new IngestError('html_rejected', reason, [reason]);
}
