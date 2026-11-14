'use client';

import type { ReactNode } from 'react';
import { realtimeUrl, resolveRealtimeOrigin } from '@/lib/realtime/client-logic';
import { RealtimeProvider } from './realtime-provider';

/** The project page's realtime room: the screen list refreshes on events and shows who is on which screen. */
export function ProjectRealtime({ projectId, selfUserId, children }: { projectId: string; selfUserId: string; children: ReactNode }) {
  const url = realtimeUrl(
    // `same-origin` needs the browser's location; during server rendering there is none, and the socket opens client-side only.
    typeof window === 'undefined' && process.env.NEXT_PUBLIC_REALTIME_URL === 'same-origin'
      ? undefined
      : resolveRealtimeOrigin(process.env.NEXT_PUBLIC_REALTIME_URL, window.location),
    process.env.NEXT_PUBLIC_BASE_PATH,
  );
  return (
    <RealtimeProvider url={url} room={`project:${projectId}`} selfUserId={selfUserId}>
      {children}
    </RealtimeProvider>
  );
}
