// Plugin API callers for the unit harness: a real user + real ApiKey row, so requireApiKey runs
// for real (hash lookup, revocation, deactivation) instead of being mocked away.
import { generateApiKey, hashApiKey } from '@/lib/api-key';
import { prisma } from '@/lib/prisma';
import { createTestUser } from './fixtures';

export async function createPluginActor(role: 'editor' | 'reviewer' | 'admin' = 'editor') {
  const user = await createTestUser({ name: `Plugin ${role}`, role, githubLogin: `plugin-${role}` });
  const { plaintextKey } = generateApiKey();
  const apiKey = await prisma.apiKey.create({ data: { userId: user.id, name: 'figma plugin', keyHash: hashApiKey(plaintextKey) } });
  return { user, key: plaintextKey, apiKeyId: apiKey.id };
}

export function pluginRequest(key: string | null, path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (key) headers.set('authorization', `Bearer ${key}`);
  return new Request(`http://localhost:3000/api/plugin${path}`, { ...init, headers });
}

export function routeContext<P>(params: P): { params: Promise<P> } {
  return { params: Promise.resolve(params) };
}
