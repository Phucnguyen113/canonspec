'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from '@/i18n/navigation';
import { publishScreenEvent } from '@/lib/realtime/publish';
import { authorize, tryAuthorize } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { SCREEN_LOCKED_MESSAGE } from '@/lib/screen-editable';
import { recordScreenVersionInTx } from '@/lib/screen-versions/record';
import {
  SCREEN_CODE_TAKEN,
  SCREEN_IDENTITY_REQUIRED,
  SCREEN_NOT_FOUND,
  updateScreenCore,
} from '@/lib/spec-write/screens-core';
import { withUsage } from '@/lib/usage/with-usage';

export const createScreen = withUsage('createScreen', async (projectId: string, locale: string, formData: FormData) => {
  const { user } = await authorize({ projectId }, ['editor']);

  const screenId = String(formData.get('screenId') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const designUrl = String(formData.get('designUrl') ?? '').trim() || null;

  if (!screenId || !name) {
    throw new Error('Screen ID and name are required');
  }

  // The UI form stays deliberately separate from createScreenCore (see that file's header), so
  // it publishes for itself.
  await prisma.$transaction(async (tx) => {
    const screen = await tx.screen.create({ data: { projectId, screenId, name, designUrl } });
    await publishScreenEvent(tx, { projectId, screenId: screen.id, kind: 'screen.changed', actor: { userId: user.id, via: 'ui' } });
    // A new screen has no "before" to baseline: the create itself is version 1.
    await recordScreenVersionInTx(tx, screen.id, { actorId: user.id, source: 'web' });
  });

  revalidatePath('/', 'layout');
  redirect({ href: `/projects/${projectId}`, locale });
});

/** What the edit form renders. `code` rather than a sentence: this form is otherwise entirely
 * in the reader's own language, and the core answers in fixed English -- same reasoning as
 * project-settings.ts's FailureCode. `unexpected` is the honest catch-all, not a silent
 * success. */
export type UpdateScreenState =
  | { status: 'idle' }
  | { status: 'error'; code: 'required' | 'duplicate' | 'locked' | 'not-found' | 'unexpected' };

function classify(error: string): Extract<UpdateScreenState, { status: 'error' }>['code'] {
  switch (error) {
    case SCREEN_IDENTITY_REQUIRED:
      return 'required';
    case SCREEN_CODE_TAKEN:
      return 'duplicate';
    case SCREEN_NOT_FOUND:
      return 'not-found';
    case SCREEN_LOCKED_MESSAGE:
      return 'locked';
    default:
      return 'unexpected';
  }
}

/**
 * Renames a screen's code and display name -- the gap that made a typo at creation permanent.
 *
 * `projectId` is checked here rather than left to the page that renders the form: a Server
 * Action is a plain HTTP endpoint, so the bound arguments are caller-supplied. `Screen.projectId`
 * is immutable, which is what makes reading it before the write sound -- there is no state to
 * race against. Everything that CAN move (the approval lock, the unique code) is decided inside
 * updateScreenCore's own transaction instead.
 */
export const updateScreen = withUsage('updateScreen', async (
  id: string,
  projectId: string,
  locale: string,
  _prevState: UpdateScreenState,
  formData: FormData,
): Promise<UpdateScreenState> => {
  const auth = await tryAuthorize({ screenId: id }, ['editor']);
  if (!auth.ok) return { status: 'error', code: 'not-found' };
  const actor = auth.user;

  const owned = await prisma.screen.findFirst({ where: { id, projectId }, select: { id: true } });
  if (!owned) return { status: 'error', code: 'not-found' };

  const result = await updateScreenCore(actor, {
    screenDbId: id,
    screenCode: String(formData.get('screenId') ?? ''),
    name: String(formData.get('name') ?? ''),
  });
  if (!result.success) return { status: 'error', code: classify(result.error) };

  revalidatePath('/', 'layout');
  // Outside any try/catch on purpose: redirect signals by throwing (see Next's redirect docs).
  redirect({ href: `/projects/${projectId}`, locale });
  return { status: 'idle' };
});
