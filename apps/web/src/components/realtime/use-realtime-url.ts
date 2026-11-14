'use client';

import { useSyncExternalStore } from 'react';
import { clientRealtimeUrl } from '@/lib/realtime/client-logic';

const subscribe = () => () => {};
const clientUrl = () => clientRealtimeUrl(process.env.NEXT_PUBLIC_REALTIME_URL, process.env.NEXT_PUBLIC_BASE_PATH, window.location);
const serverUrl = () => undefined;

/**
 * The realtime socket URL. The server snapshot (no `window`) is also what hydration renders
 * first, so the first client render matches server rendering; the provider's status derives from it.
 */
export function useRealtimeUrl(): string | undefined {
  return useSyncExternalStore(subscribe, clientUrl, serverUrl);
}
