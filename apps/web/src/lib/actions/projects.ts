'use server';

import { revalidatePath } from 'next/cache';
import { requireSession } from '@/lib/auth-guard';
import { createProjectCore } from '@/lib/spec-write/projects-core';
import { withUsage } from '@/lib/usage/with-usage';

// Who may create (admin, or a team lead) is decided in createProjectCore, shared with MCP.
export const createProject = withUsage('createProject', async (formData: FormData) => {
  const actor = await requireSession();
  const result = await createProjectCore(actor, {
    name: String(formData.get('name') ?? ''),
    teamId: String(formData.get('teamId') ?? '') || null,
  });
  if (!result.success) throw new Error(result.error);
  revalidatePath('/', 'layout');
});
