// MCP tool create_design_from_html (2026-11-13 html-design-import, spec §6): an agent pushes HTML
// it generated into a screen as designs, through the same core the web upload uses.
//
// Order is part of the contract: editor on the screen -> approved screen refused before anything
// else -> size -> width -> static scan (so label mistakes and forbidden constructs come back as
// text the agent can act on) -> render rate limit -> core. Every refusal is logged
// (logHtmlRejection, via 'mcp'). Renderer failures get the fixed sentences the web routes use.
import 'server-only';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { ITEM_TYPES } from '@screen-spec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { IngestError } from '@/lib/design-ingest/errors';
import { logHtmlRejection } from '@/lib/design-ingest/html/audit';
import { htmlDesignConfig } from '@/lib/design-ingest/html/config';
import { createDesignsFromHtml } from '@/lib/design-ingest/html/create';
import { readDesignHtml } from '@/lib/design-ingest/html/read-source';
import { ingestErrorMessage } from '@/lib/design-ingest/html/ingest-messages';
import {
  HTML_LABEL_MAX,
  HTML_MAX_BYTES,
  HTML_MAX_SECTION_CSS_HEIGHT,
  HTML_MAX_SECTIONS,
  HTML_WIDTH_DEFAULT,
  HTML_WIDTH_MAX,
  HTML_WIDTH_MIN,
} from '@/lib/design-ingest/html/limits';
import { analyzeHtml, type HtmlViolation } from '@/lib/design-ingest/html/scan';
import { prisma } from '@/lib/prisma';
import { checkLimits } from '@/lib/rate-limit';
import { SCREEN_LOCKED_MESSAGE, ScreenLockedError } from '@/lib/screen-editable';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard, type ToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';

export interface CreateDesignFromHtmlInput {
  screenId: string;
  html: string;
  width?: number;
  sections?: string[];
}

const violationText = (v: HtmlViolation) => `${v.rule}${v.line === null ? '' : ` (line ${v.line})`}: ${v.detail}`;

/** The tool's body, separate from registration so a test can call it against the real renderer. */
export async function createDesignFromHtmlTool(actor: SessionUser, input: CreateDesignFromHtmlInput): Promise<CallToolResult> {
  const gate = await mcpAuthorize(actor, { screenId: input.screenId }, ['editor'], 'unknown screen id');
  if (!gate.ok) return gate.result;
  const { projectId } = gate.access;

  const refuse = (message: string, reasons: string[] = [message]): CallToolResult => {
    logHtmlRejection({ userId: actor.id, projectId, screenId: input.screenId, via: 'mcp', reasons });
    return businessError(message);
  };

  // Before the body is looked at and before a render is charged. The core checks again in its
  // transaction, which stays the guarantee.
  const screen = await prisma.screen.findUnique({ where: { id: input.screenId }, select: { status: true } });
  if (screen?.status === 'approved') return refuse(SCREEN_LOCKED_MESSAGE);

  const bytes = Buffer.from(input.html, 'utf8');
  if (bytes.length > HTML_MAX_BYTES) {
    return refuse(`The HTML is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; the limit is ${HTML_MAX_BYTES / 1024 / 1024} MB. Shrink inline data: images or split the designs into several calls.`);
  }

  const width = input.width ?? HTML_WIDTH_DEFAULT;
  if (!Number.isInteger(width) || width < HTML_WIDTH_MIN || width > HTML_WIDTH_MAX) {
    return refuse(`width must be a whole number of CSS px between ${HTML_WIDTH_MIN} and ${HTML_WIDTH_MAX}.`);
  }

  const analysis = analyzeHtml(bytes, { allowedHosts: htmlDesignConfig().allowedHosts });
  if (!analysis.ok) {
    const lines = analysis.violations.map(violationText);
    return refuse(`The HTML was rejected. Fix these and call again:\n${lines.map((l) => `- ${l}`).join('\n')}`, lines);
  }

  let sectionIndexes: number[] | null = null;
  if (input.sections) {
    const wanted = input.sections.map((s) => s.trim());
    const known = new Set(analysis.sections.map((s) => s.label));
    const unknown = wanted.filter((label) => !known.has(label));
    if (unknown.length > 0) {
      const available = analysis.wholePage
        ? 'The file has no data-design sections (it renders as one whole-page design)'
        : `Available labels: ${[...known].map((l) => JSON.stringify(l)).join(', ')}`;
      return refuse(`Unknown section label(s): ${unknown.map((l) => JSON.stringify(l)).join(', ')}. ${available}.`);
    }
    // A label shared by several sections selects all of them.
    sectionIndexes = analysis.sections.filter((s) => wanted.includes(s.label)).map((s) => s.index);
  }

  const decision = checkLimits(actor.id, ['html_render'], { alwaysEnforce: true });
  if (!decision.allowed) return refuse(`rate limited -- too many HTML renders, retry in ${decision.retryAfterSec}s`);

  try {
    const result = await createDesignsFromHtml({
      actor: { userId: actor.id, via: 'agent' },
      target: { kind: 'existing', screenId: input.screenId },
      html: bytes,
      fileName: null,
      width,
      sectionIndexes,
    });
    const out = { designs: result.designs, warnings: result.warnings };
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
  } catch (error) {
    if (error instanceof ScreenLockedError) return refuse(SCREEN_LOCKED_MESSAGE);
    if (error instanceof IngestError) {
      const message = ingestErrorMessage(error);
      const details = message === error.message ? (error.details ?? []) : [];
      return refuse(details.length > 0 ? `${message}\n${details.map((d) => `- ${d}`).join('\n')}` : message, [message, ...details]);
    }
    throw error;
  }
}

const designOutput = z.object({ id: z.string(), label: z.string(), width: z.number(), height: z.number(), candidateCount: z.number() });

function describeTool(): string {
  const hosts = htmlDesignConfig().allowedHosts.join(', ');
  return (
    'Creates designs on a screen from an HTML file you generated: the app renders it and extracts its elements as anchor candidates, like an uploaded design. ' +
    'One file can give many designs: mark each with `data-design="Label"` (optional `data-width="1024"` for that design\'s viewport width); with none, the whole page becomes one design. ' +
    'Pass `sections` (labels, matched exactly) to create only some of them; omit it for all. ' +
    'Hints on elements: `data-spec-name="Name"` names the candidate, `data-spec-type="<type>"` sets its type (' + ITEM_TYPES.join(', ') + '), `data-spec-ignore` leaves it and its children out. ' +
    'Static HTML only: no fetch/XHR/WebSocket/iframe/form action/eval or other script APIs (inline scripts that only shape the page are fine). ' +
    "Don't call history.pushState or change location.hash: any navigation aborts the render. " +
    `External resources (scripts, styles, fonts, images) only over https from: ${hosts}; inline data: images are fine. ` +
    `Limits: HTML up to ${HTML_MAX_BYTES / 1024 / 1024}MB, ${HTML_MAX_SECTIONS} designs per file, each design at most ${HTML_MAX_SECTION_CSS_HEIGHT} CSS px tall, width ${HTML_WIDTH_MIN}-${HTML_WIDTH_MAX} (default ${HTML_WIDTH_DEFAULT}). ` +
    'All or nothing: a rejected file creates nothing, and the error lists each problem with its line so you can fix the HTML. ' +
    'Refused on an approved screen. Needs the editor role. Renders are rate limited. ' +
    'If the transport fails after this call, the designs may already exist -- re-read with get_screen_spec before retrying, never retry blindly. ' +
    'Returns the new designs (id, label, width, height, candidateCount) and warnings.'
  );
}

function registerCreateDesignFromHtml(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'create_design_from_html',
    {
      title: 'Create designs from HTML',
      description: describeTool(),
      inputSchema: z.object({
        screenId: idSchema.describe('A screen id from list_screens[].id.'),
        // Characters are at least one byte each, so this only stops absurd strings early; the byte cap is checked in the tool.
        html: z.string().min(1).max(HTML_MAX_BYTES).describe('The complete HTML document (UTF-8, at most 5MB).'),
        width: z.number().int().min(HTML_WIDTH_MIN).max(HTML_WIDTH_MAX).optional().describe(`Viewport width in CSS px for designs without data-width. Default ${HTML_WIDTH_DEFAULT}.`),
        sections: z.array(z.string().min(1).max(HTML_LABEL_MAX)).min(1).max(HTML_MAX_SECTIONS).optional().describe('Labels of the data-design sections to create (at least one). Omit for all.'),
      }),
      outputSchema: z.object({ designs: z.array(designOutput), warnings: z.array(z.string()) }),
    },
    async (input) => guard('create_design_from_html', input, () => createDesignFromHtmlTool(actor, input)),
  );
}

function registerGetDesignHtml(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'get_design_html',
    {
      title: 'Get the HTML behind a design',
      description:
        'Returns the exact HTML the design was rendered from (the file that was uploaded or pushed, byte for byte), ' +
        'plus `sourceHash` to pass as `expectedSourceHash` to `replace_design_html`. ' +
        'One file can back several designs: `designs` lists every design on the screen made from the same file (id, label), in order. ' +
        'Only for designs made from HTML; Figma and image designs have no HTML to read. Any role with access to the project may read it.',
      inputSchema: z.object({ designId: idSchema.describe('A design id from get_screen_spec designs[].id.') }),
      outputSchema: z.object({ html: z.string(), sourceHash: z.string(), designs: z.array(z.object({ id: z.string(), label: z.string() })) }),
    },
    async (input) =>
      guard('get_design_html', input, async () => {
        const gate = await mcpAuthorize(actor, { designId: input.designId }, [], 'unknown design id');
        if (!gate.ok) return gate.result;
        try {
          const out = await readDesignHtml(input.designId);
          return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
        } catch (error) {
          if (error instanceof IngestError && (error.code === 'not_html' || error.code === 'source_missing' || error.code === 'not_found')) return businessError(error.message);
          throw error;
        }
      }),
  );
}

export function registerDesignTools(server: McpServer, actor: SessionUser): void {
  registerCreateDesignFromHtml(server, actor, makeToolGuard(actor, 'write'));
  registerGetDesignHtml(server, actor, makeToolGuard(actor, 'read'));
}
