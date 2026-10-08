'use server';

import { revalidatePath } from 'next/cache';
import { requireSession } from '@/lib/auth-guard';
import { encryptFigmaToken } from '@/lib/figma/token';
import { prisma } from '@/lib/prisma';
import { withUsage } from '@/lib/usage/with-usage';

export type SaveTokenState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'success' };

export const saveFigmaToken = withUsage('saveFigmaToken', async (
  _prevState: SaveTokenState,
  formData: FormData,
): Promise<SaveTokenState> => {
  try {
    // Before input validation, not after: an unauthenticated caller should learn nothing
    // about this action beyond "you are not signed in", not which fields it validates.
    const { id: userId } = await requireSession();

    const token = String(formData.get('token') ?? '').trim();
    if (!token) {
      return { status: 'error', message: 'Figma access token is required' };
    }

    const encryptedToken = encryptFigmaToken(token);

    await prisma.figmaCredential.upsert({
      where: { userId },
      update: { encryptedToken },
      create: { userId, encryptedToken },
    });
  } catch (err) {
    // Never let the raw token value reach a log or the client -- only a message derived
    // from the error itself (encryption/DB failures), which never contains the token.
    return { status: 'error', message: err instanceof Error ? err.message : 'Failed to save token' };
  }

  revalidatePath('/', 'layout');
  return { status: 'success' };
});
