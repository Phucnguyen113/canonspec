// Server-only Figma REST client. Never import from a client component: the token
// parameter carries the user's decrypted PAT and must never reach the browser.
import 'server-only';
import {
  ancestorsOf,
  figmaFileKeyOf,
  isScreenRootType,
  normalizeFigmaNodeId,
  pickEnclosingRoot,
  type FigmaNode,
} from '@screen-spec/shared';

// Figma's image render scale. Design.width/height must match the ACTUAL downloaded PNG's
// pixel dimensions (docs/system-architecture.md documents these as "pixel width/height of
// image", part of the frozen SpecDesign contract) -- storing the unscaled frame bbox here
// was confirmed live to be 2x off (1440x1024 stored vs. the real 2880x2048 PNG on disk).
// Single source of truth: figma-import.ts (write path) and design-drift.ts (read path) both
// import this rather than each defining their own -- a mismatch would make frameResized
// report true on every design that has never actually changed.
export const IMAGE_SCALE = 2;

export interface ResolvedFrame {
  frame: FigmaNode;
  // True when the requested node-id was not itself a usable screen root and this client
  // walked up to an enclosing FRAME (or, in frame-less layouts, an enclosing
  // INSTANCE/COMPONENT) -- a pasted URL can point at whatever layer was selected when the
  // link was copied, not the design's root itself.
  corrected: boolean;
  requested: { id: string; name: string; type: string };
}

interface FileNodesResponse {
  nodes: Record<string, { document: FigmaNode } | undefined>;
}

interface FileResponse {
  document: FigmaNode;
}

interface ImagesResponse {
  images: Record<string, string | null | undefined>;
}

/**
 * Figma answered 429. A distinct type (rather than the bare Error this used to throw) so a
 * caller importing several frames in a row can tell "this one link failed" from "the token
 * is out of quota, stop sending requests". That distinction matters here: Figma's limiter is
 * cost-based, and this project's token has already been handed a `Retry-After` of ~4.6 days
 * with `X-Figma-Rate-Limit-Type: low` -- see
 * plans/2026-08-12-figma-design-drift/reports/node-id-stability-2026-08-12.md. Hammering it
 * with the rest of a queue after the first 429 is how a whole week of drift checks is lost.
 *
 * The message is unchanged, so callers that only read `.message` behave exactly as before.
 */
export class FigmaRateLimitError extends Error {
  constructor(message = 'Figma API rate limit hit. Wait a moment and try again.') {
    super(message);
    this.name = 'FigmaRateLimitError';
  }
}

async function figmaGet<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`https://api.figma.com/v1${path}`, {
    headers: { 'X-Figma-Token': token },
  });
  if (!res.ok) {
    if (res.status === 429) {
      throw new FigmaRateLimitError();
    }
    if (res.status === 403 || res.status === 401) {
      throw new Error('Figma rejected the access token (401/403). Check the saved token has file read access.');
    }
    // Never interpolate the token here -- only status/statusText/path/body.
    throw new Error(`Figma API ${path} -> ${res.status} ${res.statusText}: ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}

/** Parse a Figma design/file URL into a file key + (optional) node id, e.g.
 * "https://www.figma.com/design/ABC123/My-File?node-id=239-3454" -> { fileKey: "ABC123", nodeId: "239:3454" }. */
export function parseFigmaUrl(url: string): { fileKey: string; nodeId: string | null } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Not a valid URL: "${url}"`);
  }

  // The reading itself lives in @screen-spec/shared so the bulk-import row list can decide in
  // the browser whether two pasted URLs address the same frame using the very same rules. Those
  // helpers return null; turning each null into the specific message a pasted URL deserves is
  // this function's job.
  const fileKey = figmaFileKeyOf(parsed.pathname);
  if (!fileKey) {
    throw new Error(`Could not find a Figma file key in URL path "${parsed.pathname}". Expected .../design/<fileKey>/... or .../file/<fileKey>/...`);
  }

  const rawNodeId = parsed.searchParams.get('node-id');
  if (!rawNodeId) {
    return { fileKey, nodeId: null };
  }

  const nodeId = normalizeFigmaNodeId(rawNodeId);
  if (!nodeId) {
    throw new Error(`Unrecognized node-id format in URL: "${rawNodeId}" (expected e.g. "239-3454")`);
  }
  return { fileKey, nodeId };
}

async function fetchNodeSubtree(fileKey: string, nodeId: string, token: string): Promise<FigmaNode> {
  // No `geometry=paths` -- extractNodes only reads absoluteBoundingBox/type/name/characters
  // (always present regardless of the geometry param); vector path data would only bloat
  // the response, working against the exact "Request too large" failure this file already
  // has to guard against elsewhere (see findEnclosingRoot's depth ladder below).
  const res = await figmaGet<FileNodesResponse>(`/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}`, token);
  const entry = res.nodes[nodeId];
  if (!entry?.document) {
    throw new Error(`Figma file ${fileKey} has no node "${nodeId}" (double-check the link is still valid and the token can access this file).`);
  }
  return entry.document as FigmaNode;
}

// Increasing depth cutoffs to try against `/files/:key?depth=N`. An unbounded fetch (no
// depth param) 400s with "Request too large" on real production-sized files (confirmed
// against a real ~15k-node file during Phase 3 verification, where depth=4 was enough and
// unbounded failed) -- so this starts shallow and only fetches deeper if the target isn't
// found yet, rather than requesting the whole document up front.
const ENCLOSING_FRAME_SEARCH_DEPTHS = [4, 6, 8];

// Enclosing screen root of `targetId` (nearest FRAME ancestor, else nearest
// INSTANCE/COMPONENT ancestor -- see pickEnclosingRoot), found by walking the file tree
// top-down: the Figma REST API has no "get ancestors" endpoint, so a node's own subtree
// fetch (fetchNodeSubtree) can never see its parents. Only called on the rare "wrong
// link" path (see resolveScreenFrame), not the common case.
async function findEnclosingRoot(fileKey: string, targetId: string, token: string): Promise<FigmaNode | null> {
  for (const depth of ENCLOSING_FRAME_SEARCH_DEPTHS) {
    let res: FileResponse;
    try {
      res = await figmaGet<FileResponse>(`/files/${fileKey}?depth=${depth}`, token);
    } catch (err) {
      // A deeper depth will only fetch more, never less -- if this one was already
      // rejected as too large, stop instead of retrying into the same failure.
      if (err instanceof Error && err.message.includes('too large')) break;
      throw err;
    }

    const ancestors = ancestorsOf(res.document, targetId);
    if (!ancestors) continue; // not reached within this depth cutoff -- try deeper

    return pickEnclosingRoot(ancestors);
  }

  return null;
}

/**
 * Resolve a (fileKey, nodeId) pair to the actual screen root to import. If the
 * requested node isn't itself a FRAME (e.g. the URL was copied while a child layer was
 * selected), walks up to the nearest enclosing FRAME -- or, in layouts with no FRAME at
 * all (a modal INSTANCE hosted directly in a SECTION), the nearest enclosing
 * INSTANCE/COMPONENT, else the requested node itself when it is frame-like.
 *
 * `trustedRoot`: skip the walk-up for any frame-like node type. For an id that was
 * already resolved by a previous call (FigmaSnapshot.frameNodeId, re-checked on every
 * drift check / resync), the walk-up can only re-derive what's already known, at the
 * cost of a whole-file depth-limited fetch -- measured at ~7.5s / 20MB on a real
 * production file vs ~0.6s / 99KB for the subtree fetch alone.
 */
export async function resolveScreenFrame(
  fileKey: string,
  nodeId: string,
  token: string,
  opts: { trustedRoot?: boolean } = {},
): Promise<ResolvedFrame> {
  const requestedDoc = await fetchNodeSubtree(fileKey, nodeId, token);
  const requested = { id: requestedDoc.id, name: requestedDoc.name, type: requestedDoc.type };

  if (requestedDoc.type === 'FRAME' || (opts.trustedRoot && isScreenRootType(requestedDoc.type))) {
    return { frame: requestedDoc, corrected: false, requested };
  }

  const enclosing = await findEnclosingRoot(fileKey, nodeId, token);
  if (enclosing) {
    const frame = await fetchNodeSubtree(fileKey, enclosing.id, token);
    return { frame, corrected: true, requested };
  }

  // No enclosing root found. When the requested node is itself frame-like (a top-level
  // INSTANCE/COMPONENT hosted on the canvas or in SECTIONs), it IS the design to import.
  // This also covers the walk-up giving up on a "Request too large" file: importing the
  // linked instance (visibly, deletably) beats a hard error there.
  if (isScreenRootType(requestedDoc.type) && requestedDoc.absoluteBoundingBox) {
    return { frame: requestedDoc, corrected: false, requested };
  }

  throw new Error(
    `"${requestedDoc.name}" (${requestedDoc.type}) is not a screen frame and no enclosing frame was found. ` +
      'Paste a link to the frame itself (right-click the frame in Figma -> "Copy link").',
  );
}

/** Download the rendered PNG for a node immediately -- Figma's image URLs are temporary
 * (signed, expire quickly), so the bytes must be fetched in the same request cycle.
 *
 * `use_absolute_bounds=true` clips the render to the node's absoluteBoundingBox. Without
 * it, Figma renders the node's render bounds instead: effects that spill past the box
 * (a modal's drop shadow) widen the PNG -- confirmed live, 1780x2089 px vs the bbox-true
 * 1760x2069 for an 880x1034.001 instance at scale 2. Design.width/height and every candidate
 * bbox% are normalized against absoluteBoundingBox, so a spilled render would misalign
 * all anchor overlays by the spill margin. (Figma ceils fractional scaled dims where
 * Design.width/height rounds -- a known, at most 1px, mismatch.) */
export async function getImage(fileKey: string, nodeId: string, token: string, scale = 2): Promise<Buffer> {
  const res = await figmaGet<ImagesResponse>(
    `/images/${fileKey}?ids=${encodeURIComponent(nodeId)}&scale=${scale}&format=png&use_absolute_bounds=true`,
    token,
  );
  const imageUrl = res.images[nodeId];
  if (!imageUrl) {
    throw new Error(`Figma returned no image render for node "${nodeId}".`);
  }

  const imgRes = await fetch(imageUrl);
  if (!imgRes.ok) {
    throw new Error(`Downloading the rendered image failed: ${imgRes.status} ${imgRes.statusText}`);
  }
  return Buffer.from(await imgRes.arrayBuffer());
}
