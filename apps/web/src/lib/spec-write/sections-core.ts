// Extracted from lib/actions/sections.ts's createSection (2026-08-27-mcp-write-tools, phase 2).
// Create-only, same as the action -- sections.ts is deliberately create-only (rename/delete
// "add if a real need shows up"); `update_section` was CUT from the write-tools plan for the
// same reason (there is no existing behavior to extract an update core FROM). The one real
// addition: an in-tx duplicate-code-per-screen rejection, an idempotency guard for a caller
// (agent) that might blind-retry after a dropped response -- Section has no DB unique
// constraint on (screenId, code) to catch this at the DB level.
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { viaOf } from '@/lib/realtime/publish';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { assertScreenEditable } from '@/lib/screen-editable';
import { toSectionDTO, type SectionDTO } from '@/lib/node-dto';
import { locHasText, specLanguageLabel, type LocMap } from '@canonspec/shared';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import type { ActionResult } from './action-result';
import { BusinessError, classifySpecWriteError } from './errors';
import { runFingerprintGatedMutation } from './fingerprint-gate';
import { versionContextOf, withScreenVersions } from '@/lib/screen-versions/record';

export type CreateSectionInput = {
  code: string;
  name: LocMap;
};

export interface CreateSectionCoreData {
  section: SectionDTO;
  newFingerprint?: string;
}

/** Body of createSectionCore's transaction. The caller owns the transaction, the screen lock and
 * the fingerprint gate; `input.code` must already be trimmed and non-empty and the name checked
 * against the primary language. Throws BusinessError on a duplicate code. */
export async function createSectionInTx(
  tx: PrismaTx,
  actor: SessionUser,
  screenId: string,
  input: { code: string; name: LocMap },
  via: 'ui' | 'agent',
): Promise<SectionDTO> {
  const duplicate = await tx.section.findFirst({ where: { screenId, code: input.code } });
  if (duplicate) {
    throw new BusinessError('a section with this code already exists on this screen');
  }

  const maxOrder = await tx.section.aggregate({ where: { screenId }, _max: { order: true } });
  const section = await tx.section.create({
    data: { screenId, code: input.code, name: input.name, order: (maxOrder._max.order ?? -1) + 1 },
  });
  await publishScreenChange(tx, screenId, 'section.changed', { userId: actor.id, via });
  return toSectionDTO(section);
}

export async function createSectionCore(
  actor: SessionUser,
  screenId: string,
  input: CreateSectionInput,
  options: { expectedFingerprint?: string; via?: 'ui' | 'agent'; versionReason?: string | null } = {},
): Promise<ActionResult<CreateSectionCoreData>> {
  try {
    const code = input.code.trim();
    if (!code) {
      return { success: false, error: 'Section code is required' };
    }
    // Sections follow spec items rather than keeping their own bar: two different definitions
    // of "named enough to save" for two halves of the same screen is the split this change
    // exists to remove.
    const primaryLanguage = await primaryLanguageFor(prisma, { screenId });
    if (!locHasText(input.name, primaryLanguage)) {
      return { success: false, error: `Name is required in ${specLanguageLabel(primaryLanguage)}` };
    }

    await prisma.screen.findUniqueOrThrow({ where: { id: screenId } });

    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, screenId);

      return withScreenVersions(tx, [screenId], versionContextOf(actor.id, options), () =>
        runFingerprintGatedMutation(tx, screenId, options.expectedFingerprint, () =>
          createSectionInTx(tx, actor, screenId, { code, name: input.name }, viaOf(options)),
        ),
      );
    });

    return { success: true, data: { section: data, newFingerprint } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'createSectionCore') };
  }
}
