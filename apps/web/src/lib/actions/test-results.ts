'use server';

// QA results from the test specification workbook (テスト仕様書), imported back from the web.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { tryAuthorize } from '@/lib/project-access';
import { withUsage } from '@/lib/usage/with-usage';
import { importTestResultsCore, TestImportError } from '@/lib/ac/import-test-results';
import type { QuestionFormState } from '@/lib/actions/questions';

export const importTestResults = withUsage('importTestResults', async (projectId: string, _prev: QuestionFormState, form: FormData): Promise<QuestionFormState> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { status: 'error', message: auth.error };
  const t = await getTranslations('ProjectExportPage');
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return { status: 'error', message: t('testImportNoFile') };
  try {
    const r = await importTestResultsCore(projectId, Buffer.from(await file.arrayBuffer()));
    revalidatePath(`/[locale]/projects/${projectId}`, 'layout');
    const line = t('testImportResult', { updated: r.updated.length, unchanged: r.unchanged, ok: r.totals.ok, ng: r.totals.ng, hold: r.totals.hold, na: r.totals.na });
    return { status: 'ok', message: r.invalid.length ? `${line} ${t('testImportInvalid', { rows: r.invalid.join('; ') })}` : line };
  } catch (e) {
    if (e instanceof TestImportError) return { status: 'error', message: e.message };
    throw e;
  }
});
