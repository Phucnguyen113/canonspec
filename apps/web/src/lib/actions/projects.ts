'use server';

import { revalidatePath } from 'next/cache';
import { requireSession } from '@/lib/auth-guard';
import { createProjectCore } from '@/lib/spec-write/projects-core';
import { withUsage } from '@/lib/usage/with-usage';

// The language field posts one `languages` input per chosen code, in order. A form that sends none
// (older markup, or posted before the field hydrated) leaves both undefined: the core's default.
function languageFields(formData: FormData): { languages?: string[]; primaryLanguage?: string } {
  const languages = formData.getAll('languages').map(String).filter(Boolean);
  const primaryLanguage = String(formData.get('primaryLanguage') ?? '') || undefined;
  return { languages: languages.length > 0 ? languages : undefined, primaryLanguage };
}

// Who may create (admin, or a team lead) is decided in createProjectCore, shared with MCP.
export const createProject = withUsage('createProject', async (formData: FormData) => {
  const actor = await requireSession();
  const result = await createProjectCore(actor, {
    name: String(formData.get('name') ?? ''),
    teamId: String(formData.get('teamId') ?? '') || null,
    ...languageFields(formData),
  });
  if (!result.success) throw new Error(result.error);
  revalidatePath('/', 'layout');
});
