'use server';

import { revalidatePath } from 'next/cache';
import { tryAuthorize } from '@/lib/project-access';
import { createSectionCore, type CreateSectionInput } from '@/lib/spec-write/sections-core';
import type { SectionDTO } from '@/lib/node-dto';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

// Rebuilds the "create a Section" UI removed with curate-board.tsx in the spec-first pivot
// cleanup (see docs/system-architecture.md "Known Carry-forward Issues" #3) -- without
// this, SpecBundle.sections is empty for every screen. Create-only for now (rename/delete
// aren't needed by any acceptance criterion yet; add if a real need shows up). Delegates to
// spec-write/sections-core.ts (2026-08-27-mcp-write-tools, phase 2).
export const createSection = withUsage('createSection', async (screenId: string, input: CreateSectionInput): Promise<ActionResult<SectionDTO>> => {
  const auth = await tryAuthorize({ screenId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await createSectionCore(actor, screenId, input);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data.section };
});
