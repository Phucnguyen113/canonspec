'use server';

import { revalidatePath } from 'next/cache';
import { requireSession } from '@/lib/auth-guard';
import { generateApiKey, hashApiKey } from '@/lib/api-key';
import { prisma } from '@/lib/prisma';
import { withUsage } from '@/lib/usage/with-usage';

export type ApiKeySummary = {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

// Owner's own keys, metadata only -- `keyHash` is deliberately excluded from the
// `select` below (not just omitted from the return type), so a plaintext-adjacent value
// can never leak through this path even by future accident.
export const listApiKeys = withUsage('listApiKeys', async (): Promise<ApiKeySummary[]> => {
  const { id: userId } = await requireSession();

  const keys = await prisma.apiKey.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true, revokedAt: true },
  });

  return keys.map((key) => ({
    id: key.id,
    name: key.name,
    createdAt: key.createdAt.toISOString(),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
  }));
});

export type CreateApiKeyState =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  | { status: 'success'; id: string; plaintextKey: string };

// The plaintext key is returned here and ONLY here -- never persisted (only its SHA-256
// hash is), never logged, never re-derivable from listApiKeys() afterwards.
export const createApiKey = withUsage('createApiKey', async (
  _prevState: CreateApiKeyState,
  formData: FormData,
): Promise<CreateApiKeyState> => {
  try {
    const { id: userId } = await requireSession();

    const name = String(formData.get('name') ?? '').trim();
    if (!name) {
      return { status: 'error', message: 'A name is required.' };
    }

    const { plaintextKey } = generateApiKey();
    const created = await prisma.apiKey.create({
      data: { userId, name, keyHash: hashApiKey(plaintextKey) },
      select: { id: true },
    });

    revalidatePath('/', 'layout');
    return { status: 'success', id: created.id, plaintextKey };
  } catch (err) {
    return { status: 'error', message: err instanceof Error ? err.message : 'Failed to create API key' };
  }
});

// Owner-scoped via `updateMany`'s where clause (id AND userId), not a plain `update` by
// id -- a request naming someone else's key id matches zero rows and comes back as the
// same `not_found` result as an unknown id, rather than throwing a distinguishable
// "found but not yours" error an attacker could use to enumerate other users' key ids.
export const revokeApiKey = withUsage('revokeApiKey', async (id: string): Promise<ActionResult<{ id: string }>> => {
  try {
    const { id: userId } = await requireSession();

    const result = await prisma.apiKey.updateMany({
      where: { id, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    if (result.count === 0) {
      return { success: false, error: 'API key not found.' };
    }

    revalidatePath('/', 'layout');
    return { success: true, data: { id } };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to revoke API key' };
  }
});
