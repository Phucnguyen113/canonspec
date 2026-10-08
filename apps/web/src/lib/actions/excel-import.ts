'use server';

import { revalidatePath } from 'next/cache';
import { DEFAULT_IMPORT_LANGUAGE_MAP, languagesUsedBy, parseSheet, specLanguageLabel, type CellMatrix, type ImportLanguageMap } from '@screen-spec/shared';
import { authorize } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { languageConfigFor } from '@/lib/spec-write/project-language';
import { importParsedItems, type ImportReport } from '@/lib/excel/import';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

// The client already read the workbook and picked a sheet + design (see
// excel-import-form.tsx) -- this only receives that one sheet's matrix (plain JSON, small),
// not the file itself. parseSheet re-runs server-side rather than trusting a
// client-computed ParseResult, since this is the boundary that actually writes to the
// database. `designId` null means "import Unanchored" for a screen with no design yet.
export const importExcelMatrix = withUsage('importExcelMatrix', async (
  screenId: string,
  designId: string | null,
  matrix: CellMatrix,
  languages: ImportLanguageMap = DEFAULT_IMPORT_LANGUAGE_MAP,
): Promise<ActionResult<ImportReport>> => {
  try {
    const { user: actor } = await authorize({ screenId }, ['editor']);

    if (designId) {
      const design = await prisma.design.findUnique({ where: { id: designId } });
      if (!design || design.screenId !== screenId) {
        return { success: false, error: 'That design does not belong to this screen.' };
      }
    }

    // An import may only write languages the project actually writes in. Otherwise a mis-set
    // dropdown quietly files a customer's Japanese under a language nothing will ever read.
    const config = await languageConfigFor(prisma, { screenId });
    const foreign = languagesUsedBy(languages).filter((language) => !config.languages.includes(language));
    if (foreign.length > 0) {
      return {
        success: false,
        error: `This project does not write spec content in ${foreign.map(specLanguageLabel).join(', ')}.`,
      };
    }

    const parseResult = parseSheet(matrix, languages);
    const headerMissing = parseResult.warnings.find((w) => w.row === -1);
    if (headerMissing) {
      return { success: false, error: headerMissing.reason };
    }
    if (parseResult.items.length === 0) {
      return { success: false, error: 'No items found in this sheet.' };
    }

    const report = await importParsedItems(screenId, designId, parseResult, actor.id, languages);
    revalidatePath('/', 'layout');
    return { success: true, data: report };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to import Excel sheet' };
  }
});
