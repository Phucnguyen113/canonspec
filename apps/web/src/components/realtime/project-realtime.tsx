'use client';

import type { ReactNode } from 'react';
import { realtimeUrl } from '@/lib/realtime/client-logic';
import { RealtimeProvider } from './realtime-provider';

/** The project page's realtime room: the screen list refreshes on events and shows who is on which screen. */
export function ProjectRealtime({ projectId, selfUserId, children }: { projectId: string; selfUserId: string; children: ReactNode }) {
  const url = realtimeUrl(process.env.NEXT_PUBLIC_REALTIME_URL, process.env.NEXT_PUBLIC_BASE_PATH);
  return (
    <RealtimeProvider url={url} room={`project:${projectId}`} selfUserId={selfUserId}>
      {children}
    </RealtimeProvider>
  );
}
