import type { SpecBundle } from '@screen-spec/shared';

export const SHOW_CODES_KEY = 'sv.showCodes';

// Stored choice wins; otherwise the bundle's default (absent -> false). Blocked storage
// (private mode, sandboxed iframe) must never break the viewer.
export function initialShowCodes(bundle: SpecBundle, storage: Pick<Storage, 'getItem'> | null): boolean {
  const fallback = bundle.showCodesDefault === true;
  try {
    const v = storage?.getItem(SHOW_CODES_KEY);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch {
    // fall through to the default
  }
  return fallback;
}

export function persistShowCodes(value: boolean, storage: Pick<Storage, 'setItem'> | null): void {
  try {
    storage?.setItem(SHOW_CODES_KEY, value ? '1' : '0');
  } catch {
    // the toggle still works for this session
  }
}

export function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
