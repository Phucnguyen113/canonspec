// Prisma -> AgentSpecInput builder (2026-08-27-spec-mcp-agent-access, phase 3). Feeds
// packages/shared/render-agent-spec.ts's pure renderer -- this file owns the one Prisma read
// and the fingerprint, the renderer owns markdown/JSON shaping. Deliberately NOT
// `buildBundle` (lib/build-bundle.ts): that contract only ever includes anchored,
// author-confirmed nodes and throws on zero designs; agents need every `include=true` item
// regardless of anchor state, and a spec-only screen (no design imported yet) is valid input
// here, not an error.
import 'server-only';
import { createHash } from 'node:crypto';
import { recordScreenSnapshot } from './snapshots';
import { prisma, type PrismaClientExtended, type PrismaTx } from '@/lib/prisma';
import {
  canonicalizeAgentSpecInput,
  locTextOrAny,
  type AgentSpecInput,
  type AgentSpecItem,
  type AnchorState,
  type Loc,
} from '@canonspec/shared';

// Accepts either the app's default singleton or a `$transaction` callback's tx client --
// write tools (write-tools plan, phase 1) need to compute the fingerprint INSIDE the same
// locked transaction that later mutates the row, so the tx client must see its own writes.
export type PrismaClientOrTx = PrismaTx | PrismaClientExtended;

/**
 * Builds the full agent-facing spec input for one screen, or `null` if the screen id does not
 * exist (the caller's job to turn that into a clean tool-result error -- this module never
 * throws on a missing row, matching the `findUnique` + explicit-null-check house style).
 */
export async function buildAgentSpecInput(screenId: string, client: PrismaClientOrTx = prisma): Promise<AgentSpecInput | null> {
  const screen = await client.screen.findUnique({
    where: { id: screenId },
    include: {
      project: true,
      sections: { orderBy: { order: 'asc' } },
      // Only include=true nodes ever reach AgentSpecItem -- collapsed table-repeat rows and
      // curation noise persist as include=false and must never count toward an agent's view
      // of the screen (mirrors the project dashboard's query in
      // app/[locale]/projects/[projectId]/page.tsx).
      // `spec.sharedSpec` is a one-join add, not an extra round trip: agents need to know an
      // item's logic is a copy of a project-level rule BEFORE they try to edit it -- an
      // update_spec_item touching `logic` on a linked item is rejected outright
      // (spec-detail-core.ts's SharedSpecEditBlockedError), and without this the only way to
      // find out was to hit that error.
      nodes: {
        where: { include: true },
        include: { spec: { include: { sharedSpec: { select: { id: true, code: true } } } } },
        orderBy: { badgeNumber: 'asc' },
      },
      designs: { orderBy: { order: 'asc' }, include: { figmaSnapshot: true } },
    },
  });
  if (!screen) return null;

  const designs = screen.designs.map((design) => ({
    id: design.id,
    label: design.label,
    width: design.width,
    height: design.height,
    order: design.order,
    poolVersion: design.figmaSnapshot?.poolVersion.toISOString(),
  }));

  const sections = screen.sections.map((section) => ({
    id: section.id,
    code: section.code,
    name: section.name as unknown as Loc,
    order: section.order,
  }));

  // Unlike buildBundle, every anchor state passes through (not just 'confirmed') -- agents
  // need unanchored/suggested/stale items too, with the anchor state as a confidence label
  // instead of an exclusion (see render-agent-spec.ts's module comment).
  const items: AgentSpecItem[] = screen.nodes.map((node) => {
    const item: AgentSpecItem = {
      id: node.id,
      badge: node.badgeNumber,
      itemType: node.itemType,
      name: node.itemName as unknown as Loc,
      anchorStatus: node.anchorStatus as AnchorState,
      status: node.status,
    };
    // Joins the content fingerprint (canonicalizeAgentSpecInput spreads items). That is the
    // point: converting an ALREADY-unanchored item to screen scope moves nothing else hashed
    // -- bbox stays null, designId stays null, anchorStatus stays 'none' -- so without this
    // an agent's expectedFingerprint would survive a reclassification it never saw, which is
    // exactly the last-write-wins race the gate exists to close.
    if (node.specScope && node.specScope !== 'node') item.specScope = node.specScope;
    if (node.specScope === 'screen' && node.ruleNumber != null) item.ruleNumber = node.ruleNumber;
    if (node.externalKey) item.externalKey = node.externalKey;
    if (node.sectionId) item.sectionId = node.sectionId;
    if (node.designId) {
      item.designId = node.designId;
      // Gated on designId for the same reason bbox is: a Figma layer id only means something
      // as "the layer THIS anchor tracks on THAT design". An unanchored row can still carry a
      // stale figmaNodeId from an earlier anchor, and surfacing that would read as a live link.
      if (node.figmaNodeId) item.figmaNodeId = node.figmaNodeId;
      // Gated on designId: a bbox is a fraction OF a specific design frame, so emitting one
      // without its designId would ship an uninterpretable number. Stored bbox has zero
      // runtime shape validation at its write sites, so copy explicit fields with a finiteness
      // guard rather than passing the raw Json object through -- one junk-shaped stored value
      // must degrade to "bbox omitted for that item + a server log", never a whole-response
      // validation failure against the strict outputSchema. bbox is part of the fingerprint
      // hash (canonicalizeAgentSpecInput spreads items through), so this also participates in
      // contentFingerprint automatically.
      const raw = node.bbox as { x?: unknown; y?: unknown; w?: unknown; h?: unknown } | null;
      const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
      if (raw && finite(raw.x) && finite(raw.y) && finite(raw.w) && finite(raw.h)) {
        item.bbox = { x: raw.x, y: raw.y, w: raw.w, h: raw.h };
      } else if (raw) {
        console.error(`[agent-spec] malformed bbox on node ${node.id} -- omitted from agent output`);
      }
    }
    // Joins the content fingerprint along with the rest of the item (see AgentSpecItem's own
    // note on why `code` is hashed too). `link_shared_spec` also rewrites `spec.logic`, which
    // was already hashed -- so this adds provenance to the hash, not a new way for it to move.
    if (node.spec?.sharedSpec) {
      item.sharedSpecId = node.spec.sharedSpec.id;
      item.sharedSpecCode = node.spec.sharedSpec.code;
    }
    if (node.spec) {
      item.spec = {
        required: node.spec.required,
        min: node.spec.min ?? undefined,
        max: node.spec.max ?? undefined,
        default: node.spec.default ?? undefined,
        formatPlaceholder: node.spec.formatPlaceholder ?? undefined,
        logic: node.spec.logic as unknown as Loc,
      };
      // Only when written: an empty key would move every existing screen's fingerprint.
      for (const field of ['facts', 'gaps'] as const) {
        const value = node.spec[field] as unknown as Loc;
        if (locTextOrAny(value, screen.project.primaryLanguage)) item.spec[field] = value;
      }
    }
    return item;
  });

  const input: AgentSpecInput = {
    project: {
      id: screen.project.id,
      name: screen.project.name,
      languages: screen.project.languages,
      primaryLanguage: screen.project.primaryLanguage,
    },
    screen: {
      id: screen.id,
      screenCode: screen.screenId,
      name: screen.name,
      description: screen.description ?? undefined,
      status: screen.status,
    },
    designs,
    sections,
    items,
    generatedAt: new Date().toISOString(),
    // Placeholder overwritten below -- computeContentFingerprint needs the fully-assembled
    // input (minus this field and generatedAt) to hash, so it can't be known before this
    // object exists.
    contentFingerprint: '',
  };

  return { ...input, contentFingerprint: computeContentFingerprint(input) };
}

/**
 * Thin wrapper returning just the content fingerprint (or `null` for an unknown screen),
 * for write-tool callers that don't need the rest of `AgentSpecInput`. Same `client` contract
 * as `buildAgentSpecInput` -- write-tools plan's fingerprint gate calls this twice inside one
 * locked transaction: once against the caller's `expectedFingerprint` before mutating, once
 * again (tx client, so it sees its own writes) to return `newFingerprint`, both before commit.
 * Don't call it after a commit when the result must describe what the caller read -- the lock
 * is released by then and a concurrent writer could change the state. (createScreenCore builds
 * its own input after commit for that reason only because a brand-new screen has no other
 * writers yet, and records the snapshot itself, best-effort.)
 *
 * `opts.record` also stores a snapshot of the returned fingerprint's content, through `client`:
 * inside a transaction a recording failure rolls the transaction back. Only the gate's
 * post-mutate call passes it.
 */
export async function screenFingerprint(
  screenId: string,
  client: PrismaClientOrTx = prisma,
  opts: { record?: boolean } = {},
): Promise<string | null> {
  const input = await buildAgentSpecInput(screenId, client);
  // Every fingerprint handed to an agent gets a stored snapshot to diff from later; recorded
  // from the SAME input whose fingerprint is returned, so the two can never disagree.
  if (input && opts.record) await recordScreenSnapshot(client, input);
  return input?.contentFingerprint ?? null;
}

// `order`/`badge` carry no DB uniqueness constraint (ties are real, see schema.prisma), so the
// fingerprint hashes the CANONICALIZED input (sorted by (order, id) / (badge, id) via Phase 2's
// canonicalizeAgentSpecInput) rather than raw DB row order -- otherwise re-seeding identical
// content in a different row order would produce a different fingerprint, which would make the
// fingerprint useless as a "did the content actually change" signal for agents polling it.
// Exported for stored screen versions (mcp/history-tools.ts), whose data is hashed the same way.
export function computeContentFingerprint(input: AgentSpecInput): string {
  const canon = canonicalizeAgentSpecInput(input);
  // generatedAt is a fetch timestamp, not content; contentFingerprint can't hash itself.
  // Excluding both (by listing only the content fields, rather than destructuring them away)
  // is what makes two consecutive builds of unchanged data hash identically.
  const contentOnly = {
    // Identity only. `languages`/`primaryLanguage` ride along on `project` so the renderer knows
    // which order to fall back through, but they are configuration, not content: hashing them
    // would make an admin changing a project's languages look, to every agent polling this,
    // like every screen in that project had just been edited.
    project: { id: canon.project.id, name: canon.project.name },
    // Includes Screen.status -- hashed on purpose: a review/approve transition landing between
    // an agent's read and write must stale its held fingerprint, the same as any other writable
    // field. Without this, an approval racing an agent's write would be invisible to the gate.
    screen: canon.screen,
    designs: canon.designs,
    sections: canon.sections,
    items: canon.items,
  };
  const stable = stableStringify(contentOnly);
  return createHash('sha256').update(stable, 'utf8').digest('hex').slice(0, 16);
}

// Deterministic JSON serialization: object keys sorted recursively so two structurally-equal
// objects with differently-ordered keys (e.g. from different Prisma row orders feeding the
// same canonicalized array order) always produce byte-identical output. Arrays keep their
// (already-canonicalized) order -- only object key order is normalized here.
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries = keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}
