// HTTP client for /api/plugin/*. Runs in the UI iframe (the only place with fetch to the
// networkAccess allowlist).
import type {
  PluginCreateMeta,
  PluginCreateResponse,
  PluginDesignSummary,
  PluginErrorCode,
  PluginMe,
  PluginPreviewResponse,
  PluginProject,
  PluginScreen,
  PluginSyncResponse,
} from '@screen-spec/shared/plugin-api';
import type { PluginFrameNode } from '@screen-spec/shared/frame-hash';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: PluginErrorCode | 'network', message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

function uploadForm(meta: unknown, tree: PluginFrameNode, image: Uint8Array): FormData {
  const form = new FormData();
  form.set('meta', JSON.stringify(meta));
  form.set('tree', JSON.stringify(tree));
  // Copy into an ArrayBuffer-backed view: TS 5.9's BlobPart rejects Uint8Array<ArrayBufferLike>.
  form.set('image', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'frame.png');
  return form;
}

export function createApi(serverUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch) {
  const base = `${serverUrl.replace(/\/+$/, '')}/api/plugin`;

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${apiKey}`);
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, { ...init, headers });
    } catch {
      throw new ApiError(0, 'network', `Cannot reach ${serverUrl}.`);
    }
    const body = (await res.json().catch(() => null)) as { error?: { code: PluginErrorCode; message: string } } | null;
    if (!res.ok) {
      throw new ApiError(res.status, body?.error?.code ?? 'internal', body?.error?.message ?? `The server answered ${res.status}.`);
    }
    return body as T;
  }

  const q = encodeURIComponent;
  return {
    me: () => call<PluginMe>('/me'),
    projects: () => call<{ projects: PluginProject[] }>('/projects'),
    screens: (projectId: string) => call<{ screens: PluginScreen[] }>(`/projects/${q(projectId)}/screens`),
    fileDesigns: (fileKey: string, projectId: string) =>
      call<{ designs: PluginDesignSummary[] }>(`/files/${q(fileKey)}/designs?projectId=${q(projectId)}`),
    preview: (designId: string, tree: PluginFrameNode) =>
      call<PluginPreviewResponse>('/designs/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ designId, tree }),
      }),
    create: (meta: PluginCreateMeta, tree: PluginFrameNode, image: Uint8Array) =>
      call<PluginCreateResponse>('/designs', { method: 'POST', body: uploadForm(meta, tree, image) }),
    sync: (designId: string, expectedPoolVersion: string, tree: PluginFrameNode, image: Uint8Array) =>
      call<PluginSyncResponse>(`/designs/${q(designId)}/sync`, { method: 'POST', body: uploadForm({ expectedPoolVersion }, tree, image) }),
  };
}

export type PluginApi = ReturnType<typeof createApi>;
