// The screen's own fields and the sections of an imported screen bundle, each decided like any
// row (decide.ts).
import 'server-only';
import type { LocMap } from '@canonspec/shared';
import type { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import type { PrismaTx } from '@/lib/prisma';
import { createSectionInTx } from '@/lib/spec-write/sections-core';
import type { ElementRef, LinkIndex } from '@/lib/source/links';
import type { Decide, ScreenImportResult, Settle } from './apply-screen';
import type { ScreenBundle } from './bundle-schema';
import { importRowHash } from './hash';

const sectionHash = (name: string) => importRowHash('section', { name });

/**
 * The screen's own imported fields that follow the sync rule (I5: edits to them are detected like
 * any row's). The version is not one: it always follows the file (its piece `meta:version` stays
 * a verbatim link), as a question's status does.
 */
interface ScreenContent {
  name: string;
  description: string | null;
  designUrl: string | null;
}
export const screenHash = (c: ScreenContent) => importRowHash('screen', c);
/** The hash before the version left it: what a screen imported before then still holds. */
const legacyScreenHash = (c: ScreenContent & { version: string | null }) => importRowHash('screen', c);
const VERSION_PIECE = 'meta:version';

/** Screen fields: decided like the rows below. A new screen is always written; a covered one is left as is. */
export async function applyScreenFields(ctx: {
  tx: PrismaTx;
  screen: Prisma.ScreenGetPayload<object>;
  screenIsNew: boolean;
  bundle: ScreenBundle;
  result: ScreenImportResult;
  decide: Decide;
  settle: Settle;
  piecesOf: (keys: string[]) => { id: string; hash: string }[];
}): Promise<void> {
  const { tx, screen, screenIsNew, bundle, result, decide, settle, piecesOf } = ctx;
  const screenDbId = screen.id;

  const wantScreen: ScreenContent = {
    name: bundle.screen.name,
    description: bundle.screen.description,
    designUrl: bundle.screen.designUrl ?? null,
  };
  const wantVersion = bundle.screen.version ?? null;
  const wantScreenHash = screenHash(wantScreen);
  const screenEl: ElementRef = { kind: 'screen', id: screenDbId };
  const current: ScreenContent = { name: screen.name, description: screen.description, designUrl: screen.designUrl };
  const rowHash = screenHash(current);
  // A row whose hash is the old definition's, matching its fields, is not edited: it counts as holding its own hash.
  const importHash = screen.importHash !== null && screen.importHash === legacyScreenHash({ ...current, version: screen.version }) ? rowHash : screen.importHash;
  // The version piece takes no part in the verdict (it is never covered and never rewritten); it is linked verbatim.
  const contentKeys = bundle.screen.pieces.filter((k) => k !== VERSION_PIECE);
  const sd = decide(screenEl, contentKeys, {
    rowHash,
    wantHash: wantScreenHash,
    importHash,
    legacyWantHash: legacyScreenHash({ ...wantScreen, version: wantVersion }),
  });
  if (screenIsNew) sd.verdict = 'write';
  const data: Prisma.ScreenUpdateInput = {};
  if (sd.verdict === 'write') Object.assign(data, wantScreen, { importHash: wantScreenHash });
  else if (sd.verdict === 'unchanged' && screen.importHash !== wantScreenHash) data.importHash = wantScreenHash;
  else if (sd.verdict === 'edited') result.newlyRewritten.push({ kind: 'screen', key: bundle.screen.screenId });
  if (screen.version !== wantVersion) data.version = wantVersion;
  if (Object.keys(data).length) await tx.screen.update({ where: { id: screenDbId }, data });
  const version = piecesOf(bundle.screen.pieces.filter((k) => k === VERSION_PIECE));
  await settle(screenEl, { ...sd, pieces: [...sd.pieces, ...version] }, new Set(version.map((p) => p.id)));
}

/**
 * Sections by code. Returns the ids of the file's sections that stay, and the ids of the covered
 * ones, which the caller deletes after the nodes.
 */
export async function applySections(ctx: {
  tx: PrismaTx;
  actor: SessionUser;
  screenDbId: string;
  bundle: ScreenBundle;
  primaryLanguage: string;
  sectionRows: Prisma.SectionGetPayload<object>[];
  links: LinkIndex;
  result: ScreenImportResult;
  decide: Decide;
  settle: Settle;
}): Promise<{ sectionIds: Map<string, string>; doomedSections: string[] }> {
  const { tx, actor, screenDbId, bundle, primaryLanguage, sectionRows, links, result, decide, settle } = ctx;
  const { counts } = result;
  const via = 'agent' as const;

  // Sections by code, edit-detected by the hash of the name. A section with neither hash nor
  // links (1a) follows the file, then gets both.
  const sectionIds = new Map<string, string>();
  const doomedSections: string[] = [];
  for (const s of bundle.sections) {
    const name: LocMap = { [primaryLanguage]: s.name };
    const wantHash = sectionHash(s.name);
    const row = sectionRows.find((r) => r.code === s.code);
    if (!row) {
      const nd = decide(null, s.pieces, { rowHash: null, wantHash, importHash: null });
      if (nd.verdict === 'covered') {
        counts.sections.deleted++;
        continue;
      }
      const created = await createSectionInTx(tx, actor, screenDbId, { code: s.code, name }, via);
      await tx.section.update({ where: { id: created.id }, data: { importHash: wantHash } });
      await settle({ kind: 'section', id: created.id }, nd);
      sectionIds.set(s.code, created.id);
      counts.sections.created++;
      continue;
    }
    const el: ElementRef = { kind: 'section', id: row.id };
    const before = (row.name as unknown as LocMap)[primaryLanguage] ?? '';
    const sd = decide(el, s.pieces, { rowHash: sectionHash(before), wantHash, importHash: row.importHash });
    if (row.importHash === null && links.of(el).length === 0) sd.verdict = 'write';
    if (sd.verdict === 'covered') {
      doomedSections.push(row.id);
      counts.sections.deleted++;
      result.deleted.push({ kind: 'section', key: s.code });
      continue;
    }
    sectionIds.set(s.code, row.id);
    if (sd.verdict === 'write' && before !== s.name) {
      await tx.section.update({ where: { id: row.id }, data: { name: { ...(row.name as object), ...name }, importHash: wantHash } });
      counts.sections.updated++;
      result.sectionsRenamed.push({ code: s.code, from: before, to: s.name });
    } else {
      if ((sd.verdict === 'write' || sd.verdict === 'unchanged') && row.importHash !== wantHash) await tx.section.update({ where: { id: row.id }, data: { importHash: wantHash } });
      if (sd.verdict === 'edited') result.newlyRewritten.push({ kind: 'section', key: s.code });
      counts.sections.unchanged++;
    }
    await settle(el, sd);
  }
  return { sectionIds, doomedSections };
}
