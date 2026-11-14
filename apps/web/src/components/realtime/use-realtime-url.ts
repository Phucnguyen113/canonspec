'use client';

import { useSyncExternalStore } from 'react';
import { clientRealtimeUrl } from '@/lib/realtime/client-logic';

const subscribe = () => () => {};
const clientUrl = () => clientRealtimeUrl(process.env.NEXT_PUBLIC_REALTIME_URL, process.env.NEXT_PUBLIC_BASE_PATH, window.location);
// No window here: a configured ws(s) origin resolves the same as on the client, only 'same-origin' stays undefined.
const serverUrl = () => clientRealtimeUrl(process.env.NEXT_PUBLIC_REALTIME_URL, process.env.NEXT_PUBLIC_BASE_PATH, undefined);

/**
 * The realtime socket URL. The server snapshot is also what hydration renders first, so the
 * first client render matches server rendering in every build; the provider's status derives from it.
 */
export function useRealtimeUrl(): string | undefined {
  return useSyncExternalStore(subscribe, clientUrl, serverUrl);
}
