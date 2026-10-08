import { describe, expect, it } from 'vitest';
import { ApiError, createApi } from '../src/api';

function fakeFetch(status: number, body: unknown, seen: Request[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Request(input, init));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

describe('createApi', () => {
  it('calls <server>/api/plugin with the bearer key, tolerating a trailing slash', async () => {
    const seen: Request[] = [];
    const api = createApi('https://example.com/screen-spec/', 'xfs_key', fakeFetch(200, { id: 'u', name: 'U', role: 'editor' }, seen));

    expect(await api.me()).toEqual({ id: 'u', name: 'U', role: 'editor' });
    expect(seen[0].url).toBe('https://example.com/screen-spec/api/plugin/me');
    expect(seen[0].headers.get('authorization')).toBe('Bearer xfs_key');
  });

  it('turns an error body into an ApiError with the server code', async () => {
    const api = createApi('https://example.com', 'k', fakeFetch(409, { error: { code: 'pool_changed', message: 'again' } }));

    await expect(api.me()).rejects.toMatchObject({ status: 409, code: 'pool_changed', message: 'again' });
  });

  it('reports an unreachable server as a network ApiError', async () => {
    const api = createApi('https://example.com', 'k', (async () => { throw new TypeError('failed'); }) as typeof fetch);

    const error = await api.me().catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('network');
  });
});
