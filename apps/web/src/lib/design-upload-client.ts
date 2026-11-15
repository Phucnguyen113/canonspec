import { withBasePath } from '@/lib/base-path';

export type UploadLabels = {
  errorLocked: string;
  errorRetry: string; // "{seconds}"
  errorRendererUnavailable: string;
  errorRendererBusy: string;
  errorRendererDownloading: string;
  errorRendererFailed: string;
  errorRendererDisabled: string;
  errorTooLarge: string;
  errorGeneric: string;
};

export interface UploadResponse {
  status: number;
  body: Record<string, unknown> | null;
}

/** POST a multipart form to a design upload route. Network failure resolves as status 0. */
export async function postDesignForm(path: string, form: FormData): Promise<UploadResponse> {
  try {
    const res = await fetch(withBasePath(path), { method: 'POST', body: form });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** POST a JSON body to a design route. Network failure resolves as status 0. */
export async function postDesignJson(path: string, payload: Record<string, unknown>): Promise<UploadResponse> {
  try {
    const res = await fetch(withBasePath(path), { method: 'POST', body: JSON.stringify(payload), headers: { 'content-type': 'application/json' } });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** Localized text for a failed upload. Falls back to the server's own message for the 422
 * refusals (they say what to fix) and to a generic line for everything unexpected. */
export function uploadErrorText(res: UploadResponse, labels: UploadLabels, formatMessage: (t: string, v: Record<string, string | number>) => string): string {
  const code = typeof res.body?.code === 'string' ? res.body.code : null;
  if (res.status === 409 && code === 'screen_locked') return labels.errorLocked;
  if (res.status === 413) return labels.errorTooLarge;
  if (res.status === 429) {
    const seconds = typeof res.body?.retryAfterSec === 'number' ? res.body.retryAfterSec : 60;
    return formatMessage(labels.errorRetry, { seconds });
  }
  if (res.status === 503 && res.body?.rendererReason === 'downloading') return labels.errorRendererDownloading;
  if (res.status === 503 && res.body?.rendererReason === 'failed') return labels.errorRendererFailed;
  if (res.status === 503 && res.body?.rendererReason === 'disabled') return labels.errorRendererDisabled;
  if (res.status === 503) return code === 'renderer_busy' ? labels.errorRendererBusy : labels.errorRendererUnavailable;
  if (res.status === 422 && typeof res.body?.message === 'string') return res.body.message;
  if (typeof res.body?.message === 'string' && res.status !== 500 && res.status !== 0) return res.body.message;
  return labels.errorGeneric;
}
